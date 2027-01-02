import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Bot,
  BriefcaseBusiness,
  CheckCircle2,
  CircleUser,
  CreditCard,
  Globe,
  History,
  LogOut,
  Menu,
  RefreshCw,
  ShieldAlert,
  SlidersHorizontal,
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
import { subscribeGlobalAutoTradingState } from '../../services/firebaseConfigService';
import { alertSoundManager } from '../../utils/audioAlert';
import { ErrorBoundary } from '../ErrorBoundary';
import { OfflineIndicator } from '../OfflineIndicator';
// PART B & PART D: Engine-by-Engine Performance History + Auto-Pause Weak Engines + Risk Filters
import { EnginePerformanceHistoryCard } from '../EnginePerformanceHistoryCard';
import { BrokerStopLossStatusPanel } from './BrokerStopLossStatusPanel';
import { TradeInitiationMonitor } from '../TradeInitiationMonitor';
import { ProfitBullLogo } from '../ProfitBullLogo';
import {
  AdminConfirmDialog,
  AdminNavSection,
  ConfirmDialogState,
  formatInr,
  InlineBanner,
  ToggleSwitch,
} from './AdminConsoleShared';
import type { SettingsSubTab, StrategySubTab } from './AdminTradingAndSystemViews';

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
const GammaBlastTab = lazy(() =>
  import('./GammaBlastTab').then((m) => ({
    default: m.GammaBlastTab,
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
  subtitle?: string;
  icon: LucideIcon;
}> = [
  { key: 'autonomous-trading', label: '24/7 Auto Trading', icon: Bot },
  { key: 'subscribers', label: 'Subscriber Management', icon: Users },
  { key: 'plans', label: 'Subscription Plans', icon: CreditCard },
  { key: 'live-trading', label: 'Live Trading Monitor', icon: BriefcaseBusiness },
  { key: 'trade-history', label: 'Trading History', icon: History },
  {
    key: 'settings',
    label: 'Settings',
    subtitle: 'Rules, API & Configurations',
    icon: SlidersHorizontal,
  },
  {
    key: 'gamma-blast',
    label: 'Gamma Blast',
    subtitle: 'Isolated Expiry Engine',
    icon: Zap,
  },
];

const MOBILE_ADMIN_TABS: Array<{
  key: AdminNavSection;
  label: string;
  icon: LucideIcon;
}> = [
  { key: 'autonomous-trading', label: 'Auto Trade', icon: Bot },
  { key: 'subscribers', label: 'Subscribers', icon: Users },
  { key: 'live-trading', label: 'Monitor', icon: BriefcaseBusiness },
  { key: 'trade-history', label: 'History', icon: History },
  { key: 'settings', label: 'Settings', icon: SlidersHorizontal },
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
  const [activeSection, setActiveSection] = useState<AdminNavSection>('autonomous-trading');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [masterControlOpen, setMasterControlOpen] = useState(false);
  const [settingsSubTab, setSettingsSubTab] = useState<SettingsSubTab>('rules-control');
  const [strategySubTab, setStrategySubTab] = useState<StrategySubTab>('precision-engine');
  const [subscribersSubTab, setSubscribersSubTab] = useState<'directory' | 'approvals'>('directory');

  const [subData, setSubData] = useState<AdminDashboardData | null>(null);
  const [foOverview, setFoOverview] = useState<AdminFOMonitorOverview | null>(null);
  const [loadingSub, setLoadingSub] = useState(true);
  const [syncWarning, setSyncWarning] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [controlBusy, setControlBusy] = useState<string | null>(null);
  const [tradeSubFilter, setTradeSubFilter] = useState<{ id: string; label: string } | null>(null);
  const [effectiveRefreshSec, setEffectiveRefreshSec] = useState<number>(autoRefreshSec);
  const [savedToastText, setSavedToastText] = useState<string | null>(null);
  const savedToastTimerRef = useRef<number | null>(null);

  const [networkProfile, setNetworkProfile] = useState<NetworkProfile>(() => getNetworkProfile());
  const [optimisticMasterAuto, setOptimisticMasterAuto] = useState<boolean | null>(null);
  const [globalAutoTradingFlag, setGlobalAutoTradingFlag] = useState<boolean | null>(null);
  const [armedNotice, setArmedNotice] = useState<string | null>(null);
  const masterAutoLockUntilRef = useRef<number>(0);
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
    const onOpenSettingsConsole = (evt: Event) => {
      const custom = evt as CustomEvent<{
        subTab?: SettingsSubTab;
        strategyTab?: StrategySubTab;
      }>;
      if (custom.detail?.subTab) {
        setSettingsSubTab(custom.detail.subTab);
      } else {
        setSettingsSubTab('rules-control');
      }
      if (custom.detail?.strategyTab) {
        setStrategySubTab(custom.detail.strategyTab);
      }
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

  // Single source of truth: listen to app_config/global_admin_settings.auto_trading_enabled
  useEffect(() => {
    const unsubscribe = subscribeGlobalAutoTradingState((snap) => {
      if (!snap) return;
      if (!snap.autoTradingEnabled && !snap.isExplicitlyFalse) return;
      if (Date.now() < masterAutoLockUntilRef.current) return;
      setGlobalAutoTradingFlag(snap.autoTradingEnabled);
    });

    const onMasterAutoEvent = (evt: Event) => {
      const custom = evt as CustomEvent<{ enabled?: boolean }>;
      if (typeof custom.detail?.enabled !== 'boolean') return;
      const enabled = custom.detail.enabled;
      masterAutoLockUntilRef.current = Date.now() + 2500;
      setOptimisticMasterAuto(null);
      setGlobalAutoTradingFlag(enabled);
      setFoOverview((prev) =>
        prev
          ? {
              ...prev,
              config: {
                ...prev.config,
                isAutoEnabled: enabled,
              },
            }
          : prev
      );
    };
    window.addEventListener('profitbull:master-auto-updated', onMasterAutoEvent);

    return () => {
      unsubscribe();
      window.removeEventListener('profitbull:master-auto-updated', onMasterAutoEvent);
    };
  }, []);

  const showSavedToast = useCallback((text = 'Saved!') => {
    setSavedToastText(text);
    if (savedToastTimerRef.current) {
      window.clearTimeout(savedToastTimerRef.current);
    }
    savedToastTimerRef.current = window.setTimeout(() => {
      setSavedToastText(null);
      savedToastTimerRef.current = null;
    }, 2400);
  }, []);

  useEffect(() => {
    return () => {
      if (savedToastTimerRef.current) {
        window.clearTimeout(savedToastTimerRef.current);
      }
    };
  }, []);

  const notify = useCallback(
    (type: 'success' | 'error', text: string) => {
      setBanner({ type, text });
      if (type === 'success') {
        showSavedToast('Saved!');
      }
    },
    [showSavedToast]
  );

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

  const loadSubData = useCallback(
    async (silent = false) => {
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

        // Safeguard against transient empty container response wiping out loaded subscribers during polling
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
    },
    [onPendingCountChange]
  );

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
        overview &&
          typeof overview === 'object' &&
          overview.config &&
          typeof overview.config === 'object'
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
      setFoOverview((prev) => {
        if (prev && Date.now() < masterAutoLockUntilRef.current) {
          return {
            ...overview,
            config: {
              ...overview.config,
              isAutoEnabled: prev.config.isAutoEnabled,
            },
          };
        }
        return overview;
      });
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

  // Visibility- and connectivity-aware background refresh timer for Admin Console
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
    if (key === 'subscribers') {
      setSubscribersSubTab('directory');
    }
    setActiveSection(key);
    setMobileMenuOpen(false);
    setBanner(null);
  };

  const handleViewSubscriberTrades = (subscriberId: string, label: string) => {
    setTradeSubFilter({ id: subscriberId, label });
    setActiveSection('trade-history');
    setMobileMenuOpen(false);
  };

  const handleResumeAfterEmergencyStop = () => {
    openConfirm({
      title: 'Clear Emergency Stop?',
      message:
        'Clears the Emergency Stop lock and re-enables the Scanner. Auto Trading stays OFF until you explicitly start it in Settings.',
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

  const handleHeaderMasterAutoToggle = async (nextEnabled: boolean) => {
    if (controlBusy === 'master-auto') return;
    const prevGlobalFlag = globalAutoTradingFlag;
    setControlBusy('master-auto');
    setOptimisticMasterAuto(nextEnabled);
    masterAutoLockUntilRef.current = Date.now() + 4000;
    setArmedNotice(null);
    setBanner(null);
    try {
      const res = await authFetch('/api/admin/fo/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isAutoEnabled: nextEnabled }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        const msg = json?.error || json?.message || res.statusText || 'Request rejected';
        throw new Error(`HTTP ${res.status}: ${msg}`);
      }
      const nextOverview: AdminFOMonitorOverview | undefined = json.overview;
      if (nextOverview) {
        lastValidFoOverviewRef.current = nextOverview;
        setFoOverview(nextOverview);
      } else {
        setFoOverview((prev) =>
          prev
            ? {
                ...prev,
                config: {
                  ...prev.config,
                  isAutoEnabled: nextEnabled,
                },
              }
            : prev
        );
      }
      setGlobalAutoTradingFlag(nextEnabled);
      masterAutoLockUntilRef.current = Date.now() + 4000;
      setOptimisticMasterAuto(null);
      window.dispatchEvent(
        new CustomEvent('profitbull:master-auto-updated', {
          detail: { enabled: nextEnabled },
        })
      );

      const smartApiConnected =
        nextOverview?.angelConnectivityStatus?.apiConnectionStatus === 'CONNECTED' ||
        (!nextOverview &&
          (foOverview?.angelConnectivityStatus?.apiConnectionStatus === 'CONNECTED' ||
            Boolean(foOverview?.apiHealth?.brokerConnected)));

      if (nextEnabled && !smartApiConnected) {
        setArmedNotice(
          'Master Auto-Trading is ON (Armed). Orders will stay blocked until Angel One SmartAPI connects.'
        );
        showSavedToast('Saved! Auto-Trading ON (Armed)');
      } else {
        setArmedNotice(null);
        showSavedToast(nextEnabled ? 'Saved! Auto-Trading ON' : 'Saved! Auto-Trading OFF');
      }
    } catch (err: any) {
      masterAutoLockUntilRef.current = 0;
      setOptimisticMasterAuto(null);
      setGlobalAutoTradingFlag(prevGlobalFlag);
      setArmedNotice(null);
      notify('error', err?.message || 'Unable to update Master Auto-Trading.');
    } finally {
      setControlBusy(null);
    }
  };

  const handleHeaderEmergencySquareOffAll = () => {
    openConfirm({
      title: 'Emergency Square-Off All Positions?',
      message:
        'This immediately halts Master Auto-Trading and the scanner, cancels pending orders, and squares off all open intraday positions across connected accounts.',
      confirmLabel: 'EMERGENCY SQUARE-OFF ALL',
      tone: 'danger',
      onConfirm: async () => {
        setControlBusy('emergency-stop');
        try {
          const res = await authFetch('/api/admin/fo/emergency-stop', { method: 'POST' });
          const json = await safeJsonResponse(res);
          if (!res.ok || !json?.success) {
            throw new Error(json?.error || 'Emergency square-off failed.');
          }
          if (json.overview) setFoOverview(json.overview);
          setGlobalAutoTradingFlag(false);
          masterAutoLockUntilRef.current = Date.now() + 4000;
          window.dispatchEvent(
            new CustomEvent('profitbull:master-auto-updated', {
              detail: { enabled: false },
            })
          );
          notify(
            'success',
            `Emergency Square-Off complete. Closed ${Number(json?.result?.closedPositionsCount ?? 0)} position(s), cancelled ${Number(json?.result?.cancelledPendingCount ?? 0)} pending order(s).`
          );
          refreshAll(true);
        } catch (err: any) {
          notify('error', err?.message || 'Emergency square-off failed.');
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

  const pendingApprovalCount = useMemo(() => {
    if (!subData) return 0;
    return (subData.subscriptionRequests || []).filter((r) => r.status === 'PENDING').length;
  }, [subData]);

  const cfg = foOverview?.config;
  const masterAutoOn =
    optimisticMasterAuto !== null
      ? optimisticMasterAuto
      : globalAutoTradingFlag !== null
      ? globalAutoTradingFlag && !cfg?.emergencyStopActive
      : Boolean(cfg?.isAutoEnabled && !cfg?.emergencyStopActive);
  const todayTotalPnl = Number(foOverview?.aggregate?.totalNetPnl ?? 0);
  const activePositionsCount = Number(
    foOverview?.aggregate?.openPositionsTotal ?? scannerState?.algoEngine?.activePositions?.length ?? 0
  );
  const connectedSubscribersCount = Number(
    foOverview?.aggregate?.activeAccounts ??
      (foOverview?.subscribers || []).filter((s) => s.brokerConnected).length
  );

  const activeSidebarItem =
    SIDEBAR_ITEMS.find((i) => i.key === activeSection) || SIDEBAR_ITEMS[0];
  const activeSectionTitle = activeSidebarItem.label;
  const ActiveSectionIcon = activeSidebarItem.icon;
  const isMarketLive = scannerState?.marketStatus === 'OPEN';

  const renderSidebarNav = () => (
    <div className="flex flex-col h-full bg-[#131A26] border-r border-[#1E293B] text-slate-100 select-none">
      {/* Brand Header */}
      <div className="h-16 px-4 flex items-center justify-between border-b border-[#1E293B] shrink-0">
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

      {/* Main Navigation Items (Strictly 6 clean sections) */}
      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1.5">
        {SIDEBAR_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = activeSection === item.key;
          const countBadge =
            item.key === 'subscribers' && pendingApprovalCount > 0 ? pendingApprovalCount : null;

          return (
            <button
              key={item.key}
              type="button"
              onClick={() => handleNavigate(item.key)}
              className={`w-full min-h-[44px] px-3 py-2.5 rounded-xl text-xs font-medium flex items-center justify-between gap-2 transition-colors cursor-pointer pb-icon-press text-left ${
                isActive
                  ? 'bg-[#10B981]/12 text-white border border-[#10B981]/45 font-semibold'
                  : 'text-slate-300 border border-transparent hover:bg-[#1E293B]/60 hover:text-white'
              }`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <span
                  aria-hidden="true"
                  className={`w-7 h-7 rounded-lg border flex items-center justify-center shrink-0 transition-colors ${
                    isActive
                      ? 'bg-[#10B981]/20 border-[#10B981]/45 text-[#10B981] pb-nav-pop'
                      : 'bg-[#0B0F19] border-[#1E293B] text-slate-400'
                  }`}
                >
                  <Icon size={15} strokeWidth={PB_ICON_STROKE} />
                </span>
                <span className="min-w-0 flex flex-col">
                  <span className="truncate">{item.label}</span>
                  {item.subtitle && (
                    <span
                      className={`text-[10px] font-normal truncate mt-0.5 ${
                        isActive ? 'text-emerald-300/80' : 'text-slate-500'
                      }`}
                    >
                      {item.subtitle}
                    </span>
                  )}
                </span>
              </span>
              {countBadge !== null && (
                <span
                  className={`font-mono tabular-nums text-[11px] font-bold px-1.5 py-0.5 rounded-md shrink-0 ${
                    isActive
                      ? 'bg-[#10B981]/25 text-[#10B981]'
                      : 'bg-[#1E293B] text-slate-200'
                  }`}
                >
                  {countBadge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Sidebar Footer: Admin (Super User), Static Proxy, Logout */}
      <div className="p-3.5 border-t border-[#1E293B] shrink-0 space-y-2.5 bg-[#0B0F19]/40">
        <div className="px-2 space-y-1.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-white">
            <CircleUser size={15} strokeWidth={PB_ICON_STROKE} className="text-[#10B981] shrink-0" />
            <span className="truncate">Admin (Super User)</span>
          </div>
          <div className="flex items-center gap-2 text-[11px] font-mono tabular-nums text-slate-400">
            <Globe size={13} strokeWidth={PB_ICON_STROKE} className="text-[#10B981] shrink-0" />
            <span className="truncate">Static Proxy: 82.38.233.67</span>
          </div>
        </div>
        <button
          type="button"
          onClick={handleConfirmLogout}
          className="w-full min-h-[38px] px-3 py-2 rounded-xl border border-[#1E293B] bg-[#0B0F19] text-xs font-semibold text-[#EF4444] hover:bg-[#EF4444]/15 hover:border-[#EF4444]/40 flex items-center gap-2.5 cursor-pointer transition-colors pb-icon-press"
        >
          <LogOut size={15} strokeWidth={PB_ICON_STROKE} className="shrink-0" />
          <span>Logout</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#0B0F19] text-slate-100 flex">
      <OfflineIndicator />

      {/* Desktop Fixed Sidebar */}
      <aside className="hidden lg:block w-[258px] shrink-0 sticky top-0 h-screen">
        {renderSidebarNav()}
      </aside>

      {/* Mobile Slide-Over Sidebar */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div className="w-[268px] max-w-[82vw] h-full shadow-2xl shadow-black/70">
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
        {/* Top Control Center Bar (Global Header across all admin views) */}
        <header className="sticky top-0 z-20 bg-[#131A26]/95 backdrop-blur-md border-b border-[#1E293B] px-4 sm:px-6 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            {/* Left: Menu Button + Active Section Title + Market Status */}
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                aria-label="Open menu"
                className="lg:hidden p-2 -ml-2 rounded-lg text-slate-300 hover:bg-[#1E293B] hover:text-white cursor-pointer transition-colors pb-icon-press"
              >
                <Menu size={20} strokeWidth={PB_ICON_STROKE} />
              </button>
              <div className="hidden sm:flex w-8 h-8 rounded-lg bg-[#0B0F19] border border-[#1E293B] items-center justify-center text-[#10B981] shrink-0">
                <ActiveSectionIcon size={16} strokeWidth={PB_ICON_STROKE} />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h1 className="font-display text-sm sm:text-base font-bold text-white tracking-tight truncate leading-tight">
                    {activeSectionTitle}
                  </h1>
                  <span
                    className={`hidden xl:inline-flex items-center gap-1 text-[10px] font-mono tabular-nums px-1.5 py-0.5 rounded border whitespace-nowrap ${
                      isMarketLive
                        ? 'bg-[#10B981]/12 border-[#10B981]/40 text-[#10B981]'
                        : 'bg-[#0B0F19] border-[#1E293B] text-slate-400'
                    }`}
                  >
                    <Activity size={11} />
                    {isMarketLive
                      ? 'NSE LIVE'
                      : (scannerState?.marketStatus || 'NSE').replace('_', ' ')}
                  </span>
                </div>
                <p className="hidden sm:block text-[10px] font-mono tabular-nums text-slate-400 truncate leading-tight mt-0.5">
                  IST {scannerState?.istTime || foOverview?.istTime || '—'} · Auto {effectiveRefreshSec}s
                </p>
              </div>
            </div>

            {/* Center: Live Control Center Metrics (Today's P&L, Active Positions, Connected Subscribers) */}
            <div className="flex flex-wrap items-center gap-2 sm:gap-3">
              <div className="px-3 py-1.5 rounded-lg bg-[#0B0F19] border border-[#1E293B] min-w-[116px]">
                <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold leading-none">
                  Today&apos;s Total P&amp;L
                </div>
                <div
                  className={`font-mono text-sm font-bold tabular-nums mt-1 leading-none ${
                    todayTotalPnl >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'
                  }`}
                >
                  {formatInr(todayTotalPnl, true)}
                </div>
              </div>

              <div className="px-3 py-1.5 rounded-lg bg-[#0B0F19] border border-[#1E293B] min-w-[92px]">
                <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold leading-none">
                  Active Positions
                </div>
                <div className="font-mono text-sm font-bold text-white tabular-nums mt-1 leading-none">
                  {activePositionsCount}
                </div>
              </div>

              <div className="px-3 py-1.5 rounded-lg bg-[#0B0F19] border border-[#1E293B] min-w-[100px]">
                <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold leading-none">
                  Connected Subs
                </div>
                <div className="font-mono text-sm font-bold text-white tabular-nums mt-1 leading-none">
                  {connectedSubscribersCount}
                </div>
              </div>
            </div>

            {/* Right: Master Auto-Trading Toggle + Emergency Square-Off All + Refresh */}
            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              <div className="px-3 py-1.5 rounded-lg bg-[#0B0F19] border border-[#1E293B] flex items-center gap-2.5">
                <span className="text-[11px] font-semibold text-slate-200 whitespace-nowrap inline-flex items-center gap-1.5">
                  {controlBusy === 'master-auto' && (
                    <RefreshCw size={12} strokeWidth={PB_ICON_STROKE} className="animate-spin text-emerald-400" />
                  )}
                  Master Auto-Trading
                </span>
                <ToggleSwitch
                  checked={masterAutoOn}
                  disabled={controlBusy === 'master-auto'}
                  onChange={(nextVal) => void handleHeaderMasterAutoToggle(nextVal)}
                  label="Master Auto-Trading"
                />
              </div>

              <button
                type="button"
                disabled={controlBusy === 'emergency-stop'}
                onClick={handleHeaderEmergencySquareOffAll}
                className="min-h-[40px] px-3.5 py-2 rounded-lg bg-[#EF4444] hover:bg-red-500 text-white text-xs font-bold tracking-wide inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-60 transition-colors shrink-0 shadow-sm shadow-red-950/40"
              >
                <ShieldAlert size={14} strokeWidth={PB_ICON_STROKE} />
                <span>
                  {controlBusy === 'emergency-stop'
                    ? 'SQUARING OFF...'
                    : 'EMERGENCY SQUARE-OFF ALL'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => refreshAll(true)}
                disabled={isRefreshing}
                title="Refresh market data, broker feeds, and admin telemetry"
                aria-label="Refresh workspace telemetry"
                className="min-h-[40px] px-2.5 py-2 rounded-lg bg-[#0B0F19] hover:bg-[#1E293B] border border-[#1E293B] text-slate-200 inline-flex items-center justify-center whitespace-nowrap cursor-pointer disabled:opacity-60 transition-colors"
              >
                <RefreshCw
                  size={14}
                  strokeWidth={PB_ICON_STROKE}
                  className={isRefreshing ? 'animate-spin text-[#10B981]' : 'text-slate-300'}
                />
              </button>
            </div>
          </div>
        </header>

        {/* Main Viewport */}
        <main className="flex-1 w-full max-w-[1400px] mx-auto px-4 sm:px-6 pt-5 pb-24 lg:pb-8 space-y-5">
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

          {armedNotice && (
            <div
              role="status"
              className="rounded-xl px-4 py-3 bg-amber-500/12 border border-amber-500/40 text-amber-200 flex items-start justify-between gap-3 text-xs pb-fade-in"
            >
              <div className="flex items-start gap-2.5">
                <ShieldAlert size={15} strokeWidth={PB_ICON_STROKE} className="text-amber-400 shrink-0 mt-0.5" />
                <span>{armedNotice}</span>
              </div>
              <button
                type="button"
                onClick={() => setArmedNotice(null)}
                aria-label="Dismiss notice"
                className="text-amber-300 hover:text-white p-0.5 cursor-pointer shrink-0"
              >
                <X size={14} />
              </button>
            </div>
          )}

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

          {/* 1. 24/7 AUTO TRADING */}
          {activeSection === 'autonomous-trading' && (
            <div className="space-y-4">
              <ErrorBoundary compact sectionTitle="Trade Initiation Monitor">
                <TradeInitiationMonitor
                  role="ADMIN"
                  scannerState={scannerState}
                  foOverview={foOverview}
                  masterAutoOnOverride={masterAutoOn}
                />
              </ErrorBoundary>
              <ErrorBoundary compact sectionTitle="Broker-Side Stop-Loss Guard">
                <BrokerStopLossStatusPanel />
              </ErrorBoundary>
              <ErrorBoundary compact sectionTitle="Engine-by-Engine Performance History">
                <EnginePerformanceHistoryCard isAdmin onNotify={notify} />
              </ErrorBoundary>
              <ErrorBoundary compact sectionTitle="24/7 Auto Trading">
                <Suspense fallback={<AdminSectionFallback />}>
                  <AdminAutonomousTradingPanel onNotify={notify} onConfirm={openConfirm} />
                </Suspense>
              </ErrorBoundary>
            </div>
          )}

          {/* GAMMA BLAST (Isolated Expiry Momentum Engine) */}
          {activeSection === 'gamma-blast' && (
            <ErrorBoundary compact sectionTitle="Gamma Blast Engine">
              <Suspense fallback={<AdminSectionFallback />}>
                <GammaBlastTab
                  onNotify={notify}
                  onSavedToast={showSavedToast}
                  onConfirm={openConfirm}
                />
              </Suspense>
            </ErrorBoundary>
          )}

          {/* 2–3. SUBSCRIBER MANAGEMENT (includes merged Approvals) & PLANS */}
          {(activeSection === 'subscribers' || activeSection === 'plans') && (
            <ErrorBoundary compact sectionTitle="Subscriber Management">
              <Suspense fallback={<AdminSectionFallback />}>
                <AdminSubscribersAndPlansView
                  section={activeSection}
                  initialSubTab={subscribersSubTab}
                  data={subData}
                  foOverview={foOverview}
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

          {/* 4–6. LIVE TRADING MONITOR, TRADING HISTORY & UNIFIED SETTINGS */}
          {(activeSection === 'live-trading' ||
            activeSection === 'trade-history' ||
            activeSection === 'settings') && (
            <div className="space-y-4">
              {activeSection === 'live-trading' && (
                <>
                  <ErrorBoundary compact sectionTitle="Trade Initiation Monitor">
                    <TradeInitiationMonitor
                      role="ADMIN"
                      scannerState={scannerState}
                      foOverview={foOverview}
                      masterAutoOnOverride={masterAutoOn}
                    />
                  </ErrorBoundary>
                  <ErrorBoundary compact sectionTitle="Broker-Side Stop-Loss Guard">
                    <BrokerStopLossStatusPanel />
                  </ErrorBoundary>
                </>
              )}
              {activeSection === 'trade-history' && (
                <ErrorBoundary compact sectionTitle="Engine-by-Engine Performance History">
                  <EnginePerformanceHistoryCard isAdmin onNotify={notify} />
                </ErrorBoundary>
              )}
              <ErrorBoundary
                compact
                sectionTitle={
                  activeSection === 'settings' ? 'Settings · Rules, API & Configurations' : activeSectionTitle
                }
              >
                <Suspense fallback={<AdminSectionFallback />}>
                <AdminTradingAndSystemViews
                  section={activeSection}
                  initialSettingsSubTab={settingsSubTab}
                  initialStrategySubTab={strategySubTab}
                  scannerState={scannerState}
                  subData={subData}
                  foOverview={foOverview}
                  initialTradeSubscriberFilter={tradeSubFilter}
                  onClearInitialTradeSubscriberFilter={() => setTradeSubFilter(null)}
                  onRefreshAll={refreshAll}
                  onFoOverviewUpdated={(next) => setFoOverview(next)}
                  onSubDataUpdated={(next) => setSubData(next)}
                  onNotify={notify}
                  onSavedToast={showSavedToast}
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
            </div>
          )}
        </main>
      </div>

      {/* Modern Mobile Bottom Navigation for Admin (< lg viewports) */}
      <nav
        aria-label="Admin Mobile Navigation"
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-[#131A26]/95 backdrop-blur-md border-t border-[#1E293B] pb-[env(safe-area-inset-bottom,0px)]"
      >
        <div className="grid grid-cols-5 h-16 max-w-lg mx-auto px-1">
          {MOBILE_ADMIN_TABS.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeSection === tab.key;
            const badge =
              tab.key === 'subscribers' && pendingApprovalCount > 0 ? pendingApprovalCount : null;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => handleNavigate(tab.key)}
                aria-current={isActive ? 'page' : undefined}
                className={`relative flex flex-col items-center justify-center gap-1 min-h-[44px] cursor-pointer select-none transition-colors pb-icon-press ${
                  isActive ? 'text-[#10B981]' : 'text-slate-400 active:text-white'
                }`}
              >
                <span
                  className={`relative flex items-center justify-center w-10 h-7 rounded-xl border transition-colors ${
                    isActive
                      ? 'bg-[#10B981]/15 border-[#10B981]/40 text-[#10B981] pb-nav-pop'
                      : 'bg-transparent border-transparent text-slate-400'
                  }`}
                >
                  <Icon size={17} strokeWidth={PB_ICON_STROKE} />
                  {badge !== null && (
                    <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-md bg-[#10B981] text-slate-950 font-mono text-[9px] font-bold flex items-center justify-center leading-none tabular-nums">
                      {badge > 99 ? '99+' : badge}
                    </span>
                  )}
                </span>
                <span
                  className={`text-[10px] leading-none truncate max-w-[64px] ${
                    isActive ? 'font-semibold text-white' : 'font-medium text-slate-400'
                  }`}
                >
                  {tab.label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Brief Green Saved! Toast */}
      {savedToastText && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-20 lg:bottom-6 right-5 z-50 px-4 py-2.5 rounded-xl bg-[#10B981] text-slate-950 text-xs font-bold shadow-lg shadow-emerald-950/50 inline-flex items-center gap-2 pb-fade-in"
        >
          <CheckCircle2 size={15} />
          <span>{savedToastText}</span>
        </div>
      )}

      {/* Unified Settings Console Modal */}
      {masterControlOpen && (
        <ErrorBoundary compact sectionTitle="Settings · Trading Rules Control">
          <Suspense fallback={null}>
            <MasterTradingControlPanel
              isModal
              foOverview={foOverview}
              onSavedToast={showSavedToast}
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
              onFoOverviewUpdated={(next) => {
                lastValidFoOverviewRef.current = next;
                setFoOverview(next);
              }}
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
