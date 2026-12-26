import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Bot,
  BriefcaseBusiness,
  CircleUser,
  CreditCard,
  History,
  Link2,
  LogOut,
  Menu,
  RefreshCw,
  ShieldAlert,
  SlidersHorizontal,
  Users,
  WifiOff,
  X,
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
import { ErrorBoundary } from '../ErrorBoundary';
import { OfflineIndicator } from '../OfflineIndicator';
// PART B & PART D: Engine-by-Engine Performance History + Auto-Pause Weak Engines + Risk Filters
import { EnginePerformanceHistoryCard } from '../EnginePerformanceHistoryCard';
import { BrokerStopLossStatusPanel } from './BrokerStopLossStatusPanel';
import { ProfitBullLogo } from '../ProfitBullLogo';
import {
  AdminConfirmDialog,
  AdminNavSection,
  ConfirmDialogState,
  InlineBanner,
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
      setFoOverview(overview);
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

  const handleOpenSettingsSubTab = (subTab: SettingsSubTab, stratTab?: StrategySubTab) => {
    setSettingsSubTab(subTab);
    if (stratTab) setStrategySubTab(stratTab);
    setActiveSection('settings');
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
  const conn = foOverview?.angelConnectivityStatus;
  const isBrokerConnected =
    conn?.apiConnectionStatus === 'CONNECTED' || Boolean(foOverview?.apiHealth?.brokerConnected);
  const ipVerified = conn?.staticIpVerificationStatus === 'VERIFIED';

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

      {/* Main Navigation Items (6 clean sections) */}
      <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-1">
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
              className={`w-full min-h-[42px] px-2.5 py-2 rounded-xl text-xs font-medium flex items-center justify-between gap-2 transition-colors cursor-pointer pb-icon-press text-left ${
                isActive
                  ? 'bg-orange-500/12 text-orange-200 border border-orange-500/35 font-semibold'
                  : 'text-slate-300 border border-transparent hover:bg-slate-800/60 hover:text-white'
              }`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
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
                <span className="min-w-0 flex flex-col">
                  <span className="truncate">{item.label}</span>
                  {item.subtitle && (
                    <span
                      className={`text-[10px] font-normal truncate mt-0.5 ${
                        isActive ? 'text-orange-300/80' : 'text-slate-500'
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
            <IconBadge
              icon={ActiveSectionIcon}
              tone="orange"
              size="sm"
              className="hidden sm:inline-flex"
            />
            <div className="min-w-0">
              <h1 className="font-display text-sm sm:text-base font-bold text-white tracking-tight truncate leading-tight">
                {activeSectionTitle}
              </h1>
              {activeSidebarItem.subtitle && (
                <p className="hidden sm:block text-[10px] text-slate-400 truncate leading-tight">
                  {activeSidebarItem.subtitle}
                </p>
              )}
            </div>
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

            {/* Live Angel One API Status -> jumps to Settings -> API Connection Status */}
            <button
              type="button"
              onClick={() => handleOpenSettingsSubTab('api-status')}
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
              <span className="hidden sm:inline">Settings</span>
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

          {/* 1. 24/7 AUTO TRADING */}
          {activeSection === 'autonomous-trading' && (
            <div className="space-y-4">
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

          {/* 2–3. SUBSCRIBER MANAGEMENT (includes merged Approvals) & PLANS */}
          {(activeSection === 'subscribers' || activeSection === 'plans') && (
            <ErrorBoundary compact sectionTitle="Subscriber Management">
              <Suspense fallback={<AdminSectionFallback />}>
                <AdminSubscribersAndPlansView
                  section={activeSection}
                  initialSubTab={subscribersSubTab}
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

          {/* 4–6. LIVE TRADING MONITOR, TRADING HISTORY & UNIFIED SETTINGS */}
          {(activeSection === 'live-trading' ||
            activeSection === 'trade-history' ||
            activeSection === 'settings') && (
            <div className="space-y-4">
              {activeSection === 'live-trading' && (
                <ErrorBoundary compact sectionTitle="Broker-Side Stop-Loss Guard">
                  <BrokerStopLossStatusPanel />
                </ErrorBoundary>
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
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-[#080E1C]/95 backdrop-blur-md border-t border-slate-800/90 pb-[env(safe-area-inset-bottom,0px)]"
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
        <ErrorBoundary compact sectionTitle="Settings · Trading Rules Control">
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
