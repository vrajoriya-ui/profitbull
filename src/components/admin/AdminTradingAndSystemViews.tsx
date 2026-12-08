import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Bell,
  BriefcaseBusiness,
  ChartCandlestick,
  ChartNoAxesCombined,
  CheckCircle2,
  CircleUser,
  Download,
  Globe,
  History,
  IndianRupee,
  Link2,
  LogOut,
  Network,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Target,
  TrendingDown,
  TrendingUp,
  Users,
  WifiOff,
} from 'lucide-react';
import { IconBadge, PB_ICON_STROKE } from '../ui/PremiumIcon';
import {
  AdminDashboardData,
  AdminFOMonitorOverview,
  AdminTradeHistoryResponse,
  AlgoTradeOrder,
  AngelBookSnapshot,
  FOSignal,
  GlobalTradingMode,
  GlobalTradingModeStatus,
  PerformanceDashboardResponse,
  ScannerState,
  TradeDirectionType,
  TradePnlFilterType,
} from '../../types/scanner';
import { TradingModeBadge, resolveGlobalTradingMode } from '../TradingModeBadge';
import { authFetch, safeJsonResponse } from '../../utils/authClient';
import {
  ConfirmDialogState,
  ToggleSwitch,
  formatDateShort,
  formatDateTimeShort,
  formatInr,
  formatInrCompact,
} from './AdminConsoleShared';
import { IntegratedTopOpportunitiesCard } from '../IntegratedTopOpportunitiesCard';
import { AdminManualTradeLimitsCard } from './AdminManualTradeLimitsCard';

interface AdminTradingAndSystemViewsProps {
  section:
    | 'live-trading'
    | 'qualified'
    | 'trade-history'
    | 'api-status'
    | 'reports'
    | 'notifications'
    | 'settings';
  scannerState: ScannerState | null;
  subData: AdminDashboardData | null;
  foOverview: AdminFOMonitorOverview | null;
  initialTradeSubscriberFilter?: { id: string; label: string } | null;
  onClearInitialTradeSubscriberFilter?: () => void;
  onRefreshAll: (manual?: boolean) => void;
  onFoOverviewUpdated: (next: AdminFOMonitorOverview) => void;
  onSubDataUpdated: (next: AdminDashboardData) => void;
  onNotify: (type: 'success' | 'error', text: string) => void;
  onConfirm: (dialog: ConfirmDialogState) => void;
  soundEnabled: boolean;
  onToggleSound: () => void;
  vibrationEnabled: boolean;
  setVibrationEnabled: (v: boolean) => void;
  notificationsEnabled: boolean;
  setNotificationsEnabled: (v: boolean) => void;
  sessionMode: 'LIVE' | 'REPLAY';
  onSetSessionMode: (mode: 'LIVE' | 'REPLAY') => void;
}

export const AdminTradingAndSystemViews: React.FC<AdminTradingAndSystemViewsProps> = ({
  section,
  scannerState,
  subData,
  foOverview,
  initialTradeSubscriberFilter,
  onClearInitialTradeSubscriberFilter,
  onRefreshAll,
  onFoOverviewUpdated,
  onSubDataUpdated,
  onNotify,
  onConfirm,
  soundEnabled,
  onToggleSound,
  vibrationEnabled,
  setVibrationEnabled,
  notificationsEnabled,
  setNotificationsEnabled,
  sessionMode,
  onSetSessionMode,
}) => {
  // Live Trading Monitor: Angel Book state
  const [liveSubTab, setLiveSubTab] = useState<'positions' | 'accounts' | 'order-book'>('positions');
  const [angelBook, setAngelBook] = useState<AngelBookSnapshot | null>(null);
  const [loadingBook, setLoadingBook] = useState(false);
  const [reconcilingBook, setReconcilingBook] = useState(false);
  const [busyActionId, setBusyActionId] = useState<string | null>(null);

  // Trading History state
  const [histSearch, setHistSearch] = useState('');
  const [histSubscriberId, setHistSubscriberId] = useState('ALL');
  const [histDirection, setHistDirection] = useState<'ALL' | TradeDirectionType>('ALL');
  const [histPnlFilter, setHistPnlFilter] = useState<TradePnlFilterType>('ALL');
  const [histDateFrom, setHistDateFrom] = useState('');
  const [histDateTo, setHistDateTo] = useState('');
  const [histData, setHistData] = useState<AdminTradeHistoryResponse | null>(null);
  const [histLoading, setHistLoading] = useState(false);
  const [histExporting, setHistExporting] = useState(false);
  const histSeqRef = useRef(0);

  // Sync subscriber pre-filter when jumping from Subscriber Management -> View Trades
  useEffect(() => {
    if (section === 'trade-history' && initialTradeSubscriberFilter) {
      setHistSubscriberId(initialTradeSubscriberFilter.id);
      setHistSearch('');
      onClearInitialTradeSubscriberFilter?.();
    }
  }, [section, initialTradeSubscriberFilter, onClearInitialTradeSubscriberFilter]);

  // API & Server Monitoring state
  const [serverHealth, setServerHealth] = useState<{
    status: string;
    istTime: string;
    checkedAt: string;
  } | null>(null);
  const [verifyingIp, setVerifyingIp] = useState(false);
  const [clientCodeInput, setClientCodeInput] = useState('');
  const [mpinInput, setMpinInput] = useState('');
  const [totpInput, setTotpInput] = useState('');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [totpSecretInput, setTotpSecretInput] = useState('');
  const [connectingBroker, setConnectingBroker] = useState(false);
  const [showConnectForm, setShowConnectForm] = useState(false);

  // Reports & Performance state
  const [reportPeriod, setReportPeriod] = useState<'DAILY' | 'WEEKLY' | 'MONTHLY' | 'ALL'>('MONTHLY');
  const [reportDateFrom, setReportDateFrom] = useState('');
  const [reportDateTo, setReportDateTo] = useState('');
  const [reportData, setReportData] = useState<PerformanceDashboardResponse | null>(null);
  const [monthlyRefData, setMonthlyRefData] = useState<PerformanceDashboardResponse | null>(null);
  const [loadingReport, setLoadingReport] = useState(false);
  const [exportingReport, setExportingReport] = useState(false);

  // Single Centralized Trading Mode state (Settings-only control)
  const [globalModeStatus, setGlobalModeStatus] = useState<GlobalTradingModeStatus | null>(null);
  const [loadingGlobalMode, setLoadingGlobalMode] = useState(false);
  const [switchingGlobalMode, setSwitchingGlobalMode] = useState(false);
  const [globalModeError, setGlobalModeError] = useState<string | null>(null);

  // System Settings state (synced from foOverview.config)
  const cfg = foOverview?.config;
  const [cfgAutoEnabled, setCfgAutoEnabled] = useState(false);
  const [cfgScannerEnabled, setCfgScannerEnabled] = useState(true);
  const [cfgSquareOffTime, setCfgSquareOffTime] = useState('15:15');
  const [cfgTrailingSl, setCfgTrailingSl] = useState(false);
  const [cfgRiskPerTrade, setCfgRiskPerTrade] = useState(2500);
  const [cfgDailyLossLimit, setCfgDailyLossLimit] = useState(5000);
  const [cfgMaxTrades, setCfgMaxTrades] = useState(2);
  const [cfgMaxOpen, setCfgMaxOpen] = useState(2);
  const [cfgSlPct, setCfgSlPct] = useState(15);
  const [cfgRiskReward, setCfgRiskReward] = useState(2);
  const [cfgNoRecovery, setCfgNoRecovery] = useState(true);
  const [cfgNifty, setCfgNifty] = useState(true);
  const [cfgBankNifty, setCfgBankNifty] = useState(true);
  const [cfgFoStocks, setCfgFoStocks] = useState(true);
  const [cfgCommodity, setCfgCommodity] = useState(true);
  const [cfgInitialized, setCfgInitialized] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [runningChecks, setRunningChecks] = useState(false);

  const loadGlobalTradingMode = useCallback(async (forceRefresh = false) => {
    setLoadingGlobalMode(true);
    try {
      const qs = forceRefresh ? '?refresh=1' : '';
      const res = await authFetch(`/api/admin/trading-mode${qs}`, { cache: 'no-store' });
      const json = await safeJsonResponse(res);
      if (res.ok && json?.status) {
        setGlobalModeStatus(json.status as GlobalTradingModeStatus);
      }
    } catch {
      // non-fatal; falls back to scannerState/foOverview mode
    } finally {
      setLoadingGlobalMode(false);
    }
  }, []);

  useEffect(() => {
    if (section === 'settings') {
      loadGlobalTradingMode(false);
    }
  }, [section, loadGlobalTradingMode]);

  useEffect(() => {
    if (cfg && !cfgInitialized) {
      setCfgAutoEnabled(cfg.isAutoEnabled);
      setCfgScannerEnabled(cfg.scannerEnabled !== false);
      setCfgSquareOffTime(cfg.squareOffTime || '15:15');
      setCfgTrailingSl(Boolean(cfg.trailingSlEnabled));
      setCfgRiskPerTrade(cfg.riskAmountPerTradeInr || 2500);
      setCfgDailyLossLimit(cfg.dailyLossLimitInr || 5000);
      setCfgMaxTrades(cfg.maxNormalTrades || 2);
      setCfgMaxOpen(cfg.maxOpenPositions || 2);
      setCfgSlPct(cfg.stopLossPct || 15);
      setCfgRiskReward(Math.max(2, cfg.riskRewardRatio || 2));
      setCfgNoRecovery(cfg.noRecoveryAveraging !== false);
      setCfgNifty(Boolean(cfg.instruments?.NIFTY));
      setCfgBankNifty(Boolean(cfg.instruments?.BANKNIFTY));
      setCfgFoStocks(Boolean(cfg.instruments?.FO_STOCKS));
      setCfgCommodity(cfg.instruments?.COMMODITY !== false);
      setCfgInitialized(true);
    }
  }, [cfg, cfgInitialized]);

  // Load Angel Book when opening Live Trading Monitor Order Book tab
  const loadAngelBook = useCallback(async () => {
    setLoadingBook(true);
    try {
      const res = await authFetch(`/api/algo/angel/book?_ts=${Date.now()}`, { cache: 'no-store' });
      const json = await safeJsonResponse(res);
      if (res.ok && json?.book) setAngelBook(json.book);
    } catch {
      // non-fatal
    } finally {
      setLoadingBook(false);
    }
  }, []);

  useEffect(() => {
    if (section === 'live-trading' && liveSubTab === 'order-book') {
      loadAngelBook();
    }
  }, [section, liveSubTab, loadAngelBook]);

  // Load Server Health when viewing API Connection Status
  const checkServerHealth = useCallback(async () => {
    try {
      const res = await fetch(`/api/health?_ts=${Date.now()}`, { cache: 'no-store' });
      const json = await res.json();
      setServerHealth({
        status: json?.status || (res.ok ? 'OK' : 'ERROR'),
        istTime: json?.istTime || scannerState?.istTime || '—',
        checkedAt: new Date().toLocaleTimeString('en-IN', { hour12: false }),
      });
    } catch {
      setServerHealth({
        status: 'UNREACHABLE',
        istTime: '—',
        checkedAt: new Date().toLocaleTimeString('en-IN', { hour12: false }),
      });
    }
  }, [scannerState?.istTime]);

  useEffect(() => {
    if (section === 'api-status') {
      checkServerHealth();
    }
  }, [section, checkServerHealth]);

  // Load Trading History
  const buildHistQuery = useCallback(() => {
    const p = new URLSearchParams();
    if (histSearch.trim()) p.set('search', histSearch.trim());
    if (histSubscriberId && histSubscriberId !== 'ALL') p.set('subscriberId', histSubscriberId);
    if (histDirection !== 'ALL') p.set('tradeType', histDirection);
    if (histPnlFilter !== 'ALL') p.set('pnlFilter', histPnlFilter);
    if (histDateFrom) p.set('dateFrom', histDateFrom);
    if (histDateTo) p.set('dateTo', histDateTo);
    return p.toString();
  }, [histSearch, histSubscriberId, histDirection, histPnlFilter, histDateFrom, histDateTo]);

  const loadTradeHistory = useCallback(async () => {
    const seq = ++histSeqRef.current;
    setHistLoading(true);
    try {
      const qs = buildHistQuery();
      const res = await authFetch(`/api/admin/trades${qs ? `?${qs}` : ''}`);
      const json = await safeJsonResponse(res);
      if (seq !== histSeqRef.current) return;
      if (res.ok) setHistData(json as AdminTradeHistoryResponse);
    } catch {
      // non-fatal
    } finally {
      if (seq === histSeqRef.current) setHistLoading(false);
    }
  }, [buildHistQuery]);

  useEffect(() => {
    if (section !== 'trade-history') return;
    const t = window.setTimeout(() => {
      loadTradeHistory();
    }, 120);
    return () => window.clearTimeout(t);
  }, [section, loadTradeHistory]);

  // Load Reports & Performance
  const loadReport = useCallback(async () => {
    setLoadingReport(true);
    try {
      const p = new URLSearchParams();
      p.set('period', reportPeriod);
      if (reportDateFrom) p.set('dateFrom', reportDateFrom);
      if (reportDateTo) p.set('dateTo', reportDateTo);
      const [res, monthRes] = await Promise.all([
        authFetch(`/api/admin/performance/daily-report?${p.toString()}`, { cache: 'no-store' }),
        authFetch('/api/admin/performance/daily-report?period=MONTHLY', { cache: 'no-store' }),
      ]);
      const json = await safeJsonResponse(res);
      const monthJson = await safeJsonResponse(monthRes);
      if (res.ok && json) setReportData(json as PerformanceDashboardResponse);
      if (monthRes.ok && monthJson) setMonthlyRefData(monthJson as PerformanceDashboardResponse);
    } catch {
      // non-fatal
    } finally {
      setLoadingReport(false);
    }
  }, [reportPeriod, reportDateFrom, reportDateTo]);

  useEffect(() => {
    if (section === 'reports') {
      loadReport();
    }
  }, [section, loadReport]);

  // Active trades (from algoEngine)
  const activePositions: AlgoTradeOrder[] = useMemo(() => {
    return scannerState?.algoEngine?.activePositions || [];
  }, [scannerState]);

  const [qualifiedViewMode, setQualifiedViewMode] = useState<'QUALIFIED' | 'MONITORED'>('QUALIFIED');

  // All monitored ATM signals & strictly qualified BUY ATM signals
  const allMonitoredOptions: FOSignal[] = useMemo(() => {
    if (foOverview?.signals && foOverview.signals.length > 0) {
      return foOverview.signals;
    }
    return foOverview?.top2HighVolumeSignals || [];
  }, [foOverview]);

  const qualifiedOptions: FOSignal[] = useMemo(() => {
    return allMonitoredOptions.filter((s) => s.isValidSignal === true);
  }, [allMonitoredOptions]);

  const displayedOptions: FOSignal[] = useMemo(() => {
    return qualifiedViewMode === 'QUALIFIED' ? qualifiedOptions : allMonitoredOptions;
  }, [qualifiedViewMode, qualifiedOptions, allMonitoredOptions]);

  const qualifiedStocks = useMemo(() => {
    return scannerState?.finalShortlist || [];
  }, [scannerState]);

  const handleClosePosition = (pos: AlgoTradeOrder) => {
    const label = pos.optionSymbol || pos.symbol;
    onConfirm({
      title: `Exit ${label}?`,
      message: `Close active ${pos.side} position (${pos.quantity} qty @ ₹${pos.entryPrice.toFixed(2)}) at current market price?`,
      confirmLabel: 'Confirm Exit',
      tone: 'warning',
      onConfirm: async () => {
        setBusyActionId(pos.id);
        try {
          const res = await authFetch('/api/algo/close-position', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ positionId: pos.id }),
          });
          const json = await safeJsonResponse(res);
          if (!res.ok || !json?.success) throw new Error(json?.error || 'Unable to exit position.');
          onNotify('success', `Exit processed for ${label}.`);
          onRefreshAll(true);
        } catch (err: any) {
          onNotify('error', err?.message || 'Failed to exit trade.');
        } finally {
          setBusyActionId(null);
        }
      },
    });
  };

  const handleSubscriberFoAction = (
    subscriberId: string,
    subName: string,
    action: 'VERIFY_SQUAREOFF' | 'UNLOCK_DAY'
  ) => {
    const title =
      action === 'VERIFY_SQUAREOFF'
        ? `Verify Broker Square-Off for ${subName}?`
        : `Unlock Today's Session for ${subName}?`;
    const message =
      action === 'VERIFY_SQUAREOFF'
        ? `Checks Angel One live positions for ${subName} and updates verification status.`
        : `Resets the trading lock on today's session for ${subName} so eligible setups can run.`;
    onConfirm({
      title,
      message,
      confirmLabel: action === 'VERIFY_SQUAREOFF' ? 'Verify Square-Off' : 'Unlock Session',
      tone: action === 'VERIFY_SQUAREOFF' ? 'warning' : 'primary',
      onConfirm: async () => {
        setBusyActionId(`${action}-${subscriberId}`);
        try {
          const res = await authFetch('/api/admin/fo/subscriber-action', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action, subscriberId }),
          });
          const json = await safeJsonResponse(res);
          if (!res.ok || !json?.success) throw new Error(json?.error || 'Action failed.');
          if (json.overview) onFoOverviewUpdated(json.overview);
          onNotify('success', `${action === 'VERIFY_SQUAREOFF' ? 'Verified square-off' : 'Unlocked session'} for ${subName}.`);
        } catch (err: any) {
          onNotify('error', err?.message || 'Action failed.');
        } finally {
          setBusyActionId(null);
        }
      },
    });
  };

  const handleReconcileOrderBook = async () => {
    setReconcilingBook(true);
    try {
      const res = await authFetch('/api/algo/angel/reconcile-orders', { method: 'POST' });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) throw new Error(json?.error || 'Order book sync failed.');
      if (json.book) setAngelBook(json.book);
      onNotify('success', json.reconciliation?.message || 'Angel One Order Book synced.');
      onRefreshAll(false);
    } catch (err: any) {
      onNotify('error', err?.message || 'Unable to sync Order Book.');
    } finally {
      setReconcilingBook(false);
    }
  };

  const handleExecuteQualifiedOption = (sig: FOSignal) => {
    onConfirm({
      title: `Execute ${sig.actionLabel} ${sig.optionSymbol}?`,
      message: `Place ${sig.tradeSide} order for ${sig.optionSymbol} (${sig.quantity} qty, Entry ₹${sig.entryPrice.toFixed(2)}, Target ₹${sig.targetPrice.toFixed(2)}, SL ₹${sig.stopLossPrice.toFixed(2)}) in ${cfg?.executionMode === 'BROKER_LIVE' ? 'Live Trading' : 'Paper Trading'} mode?`,
      confirmLabel: 'Place Order',
      tone: cfg?.executionMode === 'BROKER_LIVE' ? 'warning' : 'primary',
      onConfirm: async () => {
        setBusyActionId(sig.signalId);
        try {
          const res = await authFetch('/api/fo/execute-signal', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              signalId: sig.signalId,
              symbol: sig.symbol,
              name: sig.name,
              optionType: sig.optionType,
              tradeSide: sig.tradeSide,
              strikePrice: sig.strikePrice,
              optionSymbol: sig.optionSymbol,
              lotSize: sig.lotSize,
              underlyingSpot: sig.underlyingSpot,
              entryPrice: sig.entryPrice,
              isValidSignal: sig.isValidSignal,
            }),
          });
          const json = await safeJsonResponse(res);
          if (!res.ok || !json?.success) throw new Error(json?.error || 'Order blocked by risk rules.');
          onNotify('success', `Order placed for ${sig.optionSymbol}.`);
          onRefreshAll(true);
        } catch (err: any) {
          onNotify('error', err?.message || 'Unable to execute signal.');
        } finally {
          setBusyActionId(null);
        }
      },
    });
  };

  const handleExportTradeHistory = async () => {
    setHistExporting(true);
    try {
      const qs = buildHistQuery();
      const res = await authFetch(`/api/admin/trades/export${qs ? `?${qs}` : ''}`);
      if (!res.ok) throw new Error('Failed to export trading history.');
      const csv = await res.text();
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `profit_bull_trading_history_${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      onNotify('success', 'Trading history CSV downloaded.');
    } catch (err: any) {
      onNotify('error', err?.message || 'Export failed.');
    } finally {
      setHistExporting(false);
    }
  };

  const handleDownloadCsv = async (endpoint: string, filename: string) => {
    setExportingReport(true);
    try {
      const res = await authFetch(endpoint);
      if (!res.ok) throw new Error('Failed to download report.');
      const csv = await res.text();
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      onNotify('success', `Downloaded ${filename}.`);
    } catch (err: any) {
      onNotify('error', err?.message || 'Report download failed.');
    } finally {
      setExportingReport(false);
    }
  };

  const handleVerifyStaticIp = async () => {
    setVerifyingIp(true);
    try {
      const res = await authFetch('/api/admin/angel/verify-static-ip', { method: 'POST' });
      const json = await safeJsonResponse(res);
      if (!res.ok) throw new Error(json?.error || 'Static IP verification failed.');
      if (json.overview) onFoOverviewUpdated(json.overview);
      onNotify(
        json.connectivity?.staticIpVerificationStatus === 'VERIFIED' ? 'success' : 'error',
        json.connectivity?.staticIpVerificationStatus === 'VERIFIED'
          ? `Static IP Verified: Outgoing IP ${json.connectivity.actualOutgoingIp} matches Registered Static IP.`
          : json.connectivity?.ipMismatchErrorDetails || 'Static IP mismatch detected.'
      );
    } catch (err: any) {
      onNotify('error', err?.message || 'Static IP check failed.');
    } finally {
      setVerifyingIp(false);
    }
  };

  const handleConnectAngelOne = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!clientCodeInput.trim() || !mpinInput.trim()) {
      onNotify('error', 'Client Code and MPIN are required.');
      return;
    }
    setConnectingBroker(true);
    try {
      const res = await authFetch('/api/algo/angel/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          apiKey: apiKeyInput.trim() || undefined,
          clientCode: clientCodeInput.trim(),
          mpin: mpinInput.trim(),
          totp: totpInput.trim(),
          totpSecret: totpSecretInput.trim(),
        }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) throw new Error(json?.error || json?.message || 'Connection failed.');
      setMpinInput('');
      setTotpInput('');
      setApiKeyInput('');
      setTotpSecretInput('');
      setShowConnectForm(false);
      onNotify('success', json.message || 'Angel One SmartAPI connected.');
      onRefreshAll(true);
    } catch (err: any) {
      onNotify('error', err?.message || 'Angel One connection failed.');
    } finally {
      setConnectingBroker(false);
    }
  };

  const handleDisconnectAngelOne = () => {
    onConfirm({
      title: 'Disconnect Angel One SmartAPI?',
      message: 'This will clear the active broker session and stop live order execution until reconnected.',
      confirmLabel: 'Disconnect Broker',
      tone: 'danger',
      onConfirm: async () => {
        setBusyActionId('disconnect-broker');
        try {
          await authFetch('/api/algo/angel/clear-credentials', { method: 'POST' });
          onNotify('success', 'Angel One SmartAPI disconnected.');
          onRefreshAll(true);
        } catch (err: any) {
          onNotify('error', err?.message || 'Failed to disconnect.');
        } finally {
          setBusyActionId(null);
        }
      },
    });
  };

  const handleResolveAlert = async (alertId: string) => {
    setBusyActionId(alertId);
    try {
      const res = await authFetch('/api/admin/fo/subscriber-action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'RESOLVE_ALERT', alertId }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) throw new Error(json?.error || 'Could not resolve alert.');
      if (json.overview) onFoOverviewUpdated(json.overview);
      onNotify('success', 'Alert marked resolved.');
    } catch (err: any) {
      onNotify('error', err?.message || 'Failed to resolve alert.');
    } finally {
      setBusyActionId(null);
    }
  };

  const activeGlobalMode: GlobalTradingMode =
    globalModeStatus?.tradingMode ||
    resolveGlobalTradingMode(scannerState?.globalTradingMode || cfg?.executionMode);

  const handleRequestGlobalTradingModeChange = (targetMode: GlobalTradingMode) => {
    if (switchingGlobalMode || targetMode === activeGlobalMode) return;
    setGlobalModeError(null);

    const isSwitchingToLive = targetMode === 'LIVE';
    const readiness = globalModeStatus?.liveReadiness;
    const readinessNote = isSwitchingToLive
      ? readiness
        ? ` Angel One API: ${readiness.angelConnected && readiness.angelAuthenticated ? 'Connected' : 'Not Connected'} · Approved Static IP: ${readiness.staticIpVerified ? 'Verified' : 'Not Verified'}.`
        : ' Angel One API connection and approved Static Outbound IP will be verified before activation.'
      : '';

    onConfirm({
      title: isSwitchingToLive
        ? 'Switch Global Trading Mode to LIVE TRADING?'
        : 'Switch Global Trading Mode to PAPER TRADING?',
      message: isSwitchingToLive
        ? `Real orders will be placed through the connected Angel One API across all trading modules (Dashboard, Sensex Movement, Nifty / Bank Nifty, Stock F&O Scanner, Options CE/PE, and Autonomous Trading) according to your configured trading rules.${readinessNote}`
        : 'All trading modules will immediately switch to Paper Trading (simulated orders only). No real orders will be sent to Angel One.',
      confirmLabel: isSwitchingToLive ? 'Confirm & Enable Live Trading' : 'Switch to Paper Trading',
      tone: isSwitchingToLive ? 'danger' : 'primary',
      onConfirm: async () => {
        setSwitchingGlobalMode(true);
        setGlobalModeError(null);
        try {
          const res = await authFetch('/api/admin/trading-mode', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              tradingMode: targetMode,
              explicitAdminConfirmation: true,
              reason: isSwitchingToLive
                ? 'Administrator switched global Trading Mode to LIVE in Settings'
                : 'Administrator switched global Trading Mode to PAPER in Settings',
            }),
          });
          const json = await safeJsonResponse(res);
          if (json?.status) {
            setGlobalModeStatus(json.status as GlobalTradingModeStatus);
          }
          if (!res.ok || !json?.success) {
            const errMsg =
              json?.error ||
              (isSwitchingToLive
                ? 'Live Trading blocked: Angel One API or approved Static Outbound IP verification failed.'
                : 'Unable to update global Trading Mode.');
            setGlobalModeError(errMsg);
            onNotify('error', errMsg);
            return;
          }
          onNotify(
            'success',
            isSwitchingToLive
              ? 'Global Trading Mode switched to LIVE TRADING across all modules.'
              : 'Global Trading Mode switched to PAPER TRADING across all modules.'
          );
          onRefreshAll(false);
        } catch (err: any) {
          const errMsg = err?.message || 'Failed to update global Trading Mode.';
          setGlobalModeError(errMsg);
          onNotify('error', errMsg);
        } finally {
          setSwitchingGlobalMode(false);
        }
      },
    });
  };

  const handleSaveSystemSettings = (e: React.FormEvent) => {
    e.preventDefault();
    const enforcedRR = Math.max(2, Number(cfgRiskReward) || 2);
    onConfirm({
      title: 'Save System Trading Settings?',
      message: `Apply Auto Trading ${cfgAutoEnabled ? 'ON' : 'OFF'}, Scanner ${cfgScannerEnabled ? 'ON' : 'OFF'}, Max ${cfgMaxTrades} trades/day, Risk ${formatInrCompact(cfgRiskPerTrade)}/trade, and Daily Loss Limit ${formatInrCompact(cfgDailyLossLimit)}.`,
      confirmLabel: 'Confirm & Save Settings',
      tone: 'primary',
      onConfirm: async () => {
        setSavingSettings(true);
        try {
          const res = await authFetch('/api/admin/fo/config', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              isAutoEnabled: cfgAutoEnabled,
              scannerEnabled: cfgScannerEnabled,
              instruments: {
                NIFTY: cfgNifty,
                BANKNIFTY: cfgBankNifty,
                FO_STOCKS: cfgFoStocks,
                COMMODITY: cfgCommodity,
              },
              riskRewardRatio: enforcedRR,
              fixedLots: cfg?.fixedLots || 1,
              riskAmountPerTradeInr: cfgRiskPerTrade,
              stopLossPct: cfgSlPct,
              targetPct: Number((cfgSlPct * enforcedRR).toFixed(2)),
              dailyLossLimitInr: cfgDailyLossLimit,
              maxNormalTrades: cfgMaxTrades,
              maxRecoveryTrades: cfgNoRecovery ? 0 : 2,
              maxOpenPositions: cfgMaxOpen,
              noRecoveryAveraging: cfgNoRecovery,
              squareOffTime: cfgSquareOffTime,
              trailingSlEnabled: cfgTrailingSl,
            }),
          });
          const json = await safeJsonResponse(res);
          if (!res.ok || !json?.success) throw new Error(json?.error || 'Failed to save settings.');
          if (json.overview) onFoOverviewUpdated(json.overview);
          onNotify('success', 'System settings updated successfully.');
        } catch (err: any) {
          onNotify('error', err?.message || 'Unable to save system settings.');
        } finally {
          setSavingSettings(false);
        }
      },
    });
  };

  const handleForceLogoutAllSubscribers = () => {
    onConfirm({
      title: 'Force Logout All Subscribers?',
      message: 'Every currently logged-in subscriber will be signed out immediately and will need to sign in again.',
      confirmLabel: 'Logout All Subscribers',
      tone: 'danger',
      onConfirm: async () => {
        setBusyActionId('logout-all');
        try {
          const res = await authFetch('/api/admin/subscribers/logout', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ all: true }),
          });
          const json = await safeJsonResponse(res);
          if (!res.ok || !json?.success) throw new Error(json?.error || 'Operation failed.');
          if (json.dashboard) onSubDataUpdated(json.dashboard);
          onNotify('success', `Terminated ${json.loggedOutCount ?? 0} active subscriber session(s).`);
        } catch (err: any) {
          onNotify('error', err?.message || 'Unable to terminate sessions.');
        } finally {
          setBusyActionId(null);
        }
      },
    });
  };

  const handleRunVerificationSuite = async () => {
    setRunningChecks(true);
    try {
      const res = await authFetch('/api/admin/fo/run-verification-suite', { method: 'POST' });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) throw new Error(json?.error || 'Verification failed.');
      if (json.overview) onFoOverviewUpdated(json.overview);
      onNotify(
        json.preLiveTesting?.allPassed ? 'success' : 'error',
        json.preLiveTesting?.allPassed
          ? 'All 6 pre-live verification checks passed.'
          : 'Some pre-live verification checks require attention.'
      );
    } catch (err: any) {
      onNotify('error', err?.message || 'Failed to run verification checks.');
    } finally {
      setRunningChecks(false);
    }
  };

  // =========================================================================
  // 5. LIVE TRADING MONITOR
  // =========================================================================
  if (section === 'live-trading') {
    const subs = foOverview?.subscribers || [];
    return (
      <div className="space-y-5 pb-fade-in">
        <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl overflow-hidden">
          <div className="px-5 py-4 bg-[#0F182B]/70 border-b border-slate-800/90 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <IconBadge icon={BriefcaseBusiness} tone="green" size="md" className="mt-0.5" />
              <div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <h2 className="font-display text-base font-bold text-white">Live Trading Monitor</h2>
                  <TradingModeBadge
                    mode={scannerState?.globalTradingMode || foOverview?.config?.executionMode}
                    compact
                  />
                </div>
                <p className="text-xs text-slate-400 mt-0.5">
                  Real-time active positions, account sessions, and Angel One order book status.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1 p-1 bg-[#070D19] border border-slate-800 rounded-lg overflow-x-auto max-w-full">
              {(
                [
                  ['positions', `Active Trades (${activePositions.length})`],
                  ['accounts', `Accounts (${subs.length})`],
                  ['order-book', 'Broker Order Book'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setLiveSubTab(key)}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap cursor-pointer transition-colors ${
                    liveSubTab === key
                      ? 'bg-orange-500/20 text-orange-300 border border-orange-500/40'
                      : 'text-slate-400 hover:text-white border border-transparent'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {liveSubTab === 'positions' && (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-[#0F182B]/50 border-b border-slate-800/90 text-slate-400 font-semibold">
                    <th className="py-2.5 px-4">Contract / Stock</th>
                    <th className="py-2.5 px-4">Side</th>
                    <th className="py-2.5 px-4 text-right">Qty</th>
                    <th className="py-2.5 px-4 text-right">Entry</th>
                    <th className="py-2.5 px-4 text-right">Current</th>
                    <th className="py-2.5 px-4 text-right">Target</th>
                    <th className="py-2.5 px-4 text-right">Stop-Loss</th>
                    <th className="py-2.5 px-4 text-right">Running P&amp;L</th>
                    <th className="py-2.5 px-4">Order Status</th>
                    <th className="py-2.5 px-4 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {activePositions.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="py-10 text-center text-slate-400">
                        No active open trades at the moment.
                      </td>
                    </tr>
                  ) : (
                    activePositions.map((pos) => {
                      const pnlVal = Number(pos.netPnl ?? pos.pnl ?? 0);
                      const isProfit = pnlVal >= 0;
                      const currentPx = Number(pos.currentOptionPremium ?? pos.currentPrice ?? pos.entryPrice);
                      return (
                        <tr key={pos.id} className="hover:bg-[#0F182B]/60 transition-colors">
                          <td className="py-3 px-4">
                            <div className="font-semibold text-white">
                              {pos.optionSymbol || pos.symbol}
                            </div>
                            <div className="text-[11px] text-slate-400 font-mono">
                              {pos.executionMode === 'BROKER_LIVE' ? 'Live Broker' : 'Paper'} · {pos.entryTime}
                            </div>
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <span
                              className={`font-semibold ${
                                pos.side === 'BUY' ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              {pos.side}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-200">
                            {pos.quantity}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-300">
                            ₹{Number(pos.entryPrice).toFixed(2)}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums font-medium text-white">
                            ₹{currentPx.toFixed(2)}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums text-emerald-400">
                            ₹{Number(pos.targetPrice).toFixed(2)}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums text-rose-400">
                            ₹{Number(pos.stopLossPrice).toFixed(2)}
                          </td>
                          <td
                            className={`py-3 px-4 text-right font-mono tabular-nums font-semibold ${
                              isProfit ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {formatInr(pnlVal, true)}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <span className="font-medium text-slate-300">
                              {pos.orderBookStatus || pos.status}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <button
                              type="button"
                              disabled={busyActionId === pos.id}
                              onClick={() => handleClosePosition(pos)}
                              className="px-2.5 py-1.5 rounded-md border border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 font-semibold cursor-pointer disabled:opacity-50 transition-colors"
                            >
                              {busyActionId === pos.id ? 'Exiting...' : 'Exit'}
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          )}

          {liveSubTab === 'accounts' && (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-[#0F182B]/50 border-b border-slate-800/90 text-slate-400 font-semibold">
                    <th className="py-2.5 px-4">Account</th>
                    <th className="py-2.5 px-4">Broker API</th>
                    <th className="py-2.5 px-4">Session Status</th>
                    <th className="py-2.5 px-4 text-right">Trades Today</th>
                    <th className="py-2.5 px-4 text-right">Open</th>
                    <th className="py-2.5 px-4 text-right">Today Net P&amp;L</th>
                    <th className="py-2.5 px-4 text-right">Controls</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {subs.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-slate-400">
                        No trading sessions recorded today.
                      </td>
                    </tr>
                  ) : (
                    subs.map((row) => (
                      <tr key={row.subscriberId} className="hover:bg-[#0F182B]/60 transition-colors">
                        <td className="py-3 px-4">
                          <div className="font-medium text-white">{row.subscriberName}</div>
                          <div className="text-[11px] font-mono text-slate-400">
                            {row.mobileNumber || row.role}
                          </div>
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <span
                            className={`font-semibold ${
                              row.brokerConnected ? 'text-emerald-400' : 'text-slate-500'
                            }`}
                          >
                            {row.brokerConnected ? 'Connected' : 'Disconnected'}
                          </span>
                        </td>
                        <td className="py-3 px-4">
                          <span
                            className={`font-semibold ${
                              row.session.status === 'DAILY LOSS LIMIT' || row.session.status === 'SQUARE-OFF'
                                ? 'text-rose-400'
                                : row.session.status === 'PROFIT LOCKED' || row.session.status === 'ACTIVE'
                                ? 'text-emerald-400'
                                : 'text-slate-200'
                            }`}
                          >
                            {row.session.status}
                          </span>
                          {row.session.profitTargetAchieved && (
                            <div className="text-[11px] font-mono text-emerald-400 font-semibold">
                              ₹{(row.session.dailyProfitTargetInr ?? cfg?.dailyProfitTargetInr ?? 2000).toLocaleString('en-IN')} Target Hit · Trailing SL {row.session.trailingSlStatus ?? 'ACTIVE'} (Max {row.session.maxTrailingSlPoints ?? 10} pts)
                              {row.session.profitTargetSquareOffTime
                                ? ` · Closed ${row.session.profitTargetSquareOffTime} IST`
                                : ''}
                            </div>
                          )}
                          {row.session.lockReason && (
                            <div className="text-[11px] text-slate-400 max-w-xs truncate">
                              {row.session.lockReason}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-200">
                          {row.session.totalTrades}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-200">
                          {row.openPositionsCount}
                        </td>
                        <td
                          className={`py-3 px-4 text-right font-mono tabular-nums font-semibold ${
                            row.session.liveNetPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {formatInr(row.session.liveNetPnl, true)}
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={busyActionId === `VERIFY_SQUAREOFF-${row.subscriberId}`}
                              onClick={() =>
                                handleSubscriberFoAction(
                                  row.subscriberId,
                                  row.subscriberName,
                                  'VERIFY_SQUAREOFF'
                                )
                              }
                              className="px-2.5 py-1 rounded border border-slate-700 bg-[#0F182B] hover:bg-slate-800 text-slate-200 font-medium cursor-pointer transition-colors"
                            >
                              Verify Square-Off
                            </button>
                            {row.session.tradingLocked && !row.session.profitTargetAchieved && (
                              <button
                                type="button"
                                disabled={busyActionId === `UNLOCK_DAY-${row.subscriberId}`}
                                onClick={() =>
                                  handleSubscriberFoAction(
                                    row.subscriberId,
                                    row.subscriberName,
                                    'UNLOCK_DAY'
                                  )
                                }
                                className="px-2.5 py-1 rounded border border-orange-500/40 bg-orange-500/15 hover:bg-orange-500/25 text-orange-300 font-medium cursor-pointer transition-colors"
                              >
                                Unlock
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}

          {liveSubTab === 'order-book' && (
            <div className="p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-slate-400">
                  {angelBook?.connected ? (
                    <span>
                      Connected to Angel One ({angelBook.clientCode || 'Verified'}) · Available Margin:{' '}
                      <strong className="font-mono text-white">
                        {formatInr(angelBook.funds?.availableCash || 0)}
                      </strong>
                    </span>
                  ) : (
                    <span>Angel One Order Book is not connected. Connect in API Connection Status.</span>
                  )}
                </div>
                <button
                  type="button"
                  disabled={reconcilingBook || loadingBook}
                  onClick={handleReconcileOrderBook}
                  className="min-h-[34px] px-3.5 py-1.5 rounded-lg bg-[#0F182B] hover:bg-slate-800 border border-slate-700 text-slate-100 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition-colors"
                >
                  <RefreshCw size={13} className={reconcilingBook || loadingBook ? 'animate-spin text-orange-400' : ''} />
                  <span>Sync Angel One Order Book</span>
                </button>
              </div>

              <div className="overflow-x-auto border border-slate-800/90 rounded-lg">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-[#0F182B]/50 border-b border-slate-800/90 text-slate-400 font-semibold">
                      <th className="py-2.5 px-3.5">Order ID</th>
                      <th className="py-2.5 px-3.5">Contract</th>
                      <th className="py-2.5 px-3.5">Side</th>
                      <th className="py-2.5 px-3.5 text-right">Qty</th>
                      <th className="py-2.5 px-3.5 text-right">Avg Price</th>
                      <th className="py-2.5 px-3.5">Status</th>
                      <th className="py-2.5 px-3.5">Message</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {!angelBook || angelBook.orders.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="py-8 text-center text-slate-400">
                          {loadingBook ? 'Loading Angel One orders...' : 'No orders in Angel One order book today.'}
                        </td>
                      </tr>
                    ) : (
                      angelBook.orders.map((ord) => (
                        <tr key={ord.orderId} className="hover:bg-[#0F182B]/60 transition-colors">
                          <td className="py-2.5 px-3.5 font-mono text-slate-300">{ord.orderId}</td>
                          <td className="py-2.5 px-3.5 font-medium text-white">{ord.tradingsymbol}</td>
                          <td className="py-2.5 px-3.5">
                            <span
                              className={`font-semibold ${
                                ord.transactiontype === 'BUY' ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              {ord.transactiontype}
                            </span>
                          </td>
                          <td className="py-2.5 px-3.5 text-right font-mono tabular-nums text-slate-200">
                            {ord.filledShares}/{ord.quantity}
                          </td>
                          <td className="py-2.5 px-3.5 text-right font-mono tabular-nums text-slate-200">
                            ₹{Number(ord.averagePrice || ord.price || 0).toFixed(2)}
                          </td>
                          <td className="py-2.5 px-3.5">
                            <span
                              className={`font-semibold ${
                                ord.status === 'COMPLETE'
                                  ? 'text-emerald-400'
                                  : ord.status === 'REJECTED' || ord.status === 'CANCELLED'
                                  ? 'text-rose-400'
                                  : 'text-amber-300'
                              }`}
                            >
                              {ord.status}
                            </span>
                          </td>
                          <td className="py-2.5 px-3.5 text-slate-400 max-w-xs truncate">
                            {ord.text || '—'}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  // =========================================================================
  // 6. QUALIFIED STOCKS / OPTIONS
  // =========================================================================
  if (section === 'qualified') {
    const formatExecStatus = (sig: FOSignal): { label: string; colorClass: string } => {
      switch (sig.orderExecutionStatus) {
        case 'OPEN':
          return { label: 'Open Position', colorClass: 'text-orange-400' };
        case 'EXECUTED':
          return { label: 'Executed', colorClass: 'text-emerald-400' };
        case 'API_DISCONNECTED':
          return { label: 'API Disconnected', colorClass: 'text-rose-400' };
        case 'BLOCKED':
          return { label: 'Blocked', colorClass: 'text-amber-300' };
        case 'READY':
          return { label: 'Ready', colorClass: 'text-emerald-400' };
        default:
          return { label: 'No Trade', colorClass: 'text-slate-500' };
      }
    };

    return (
      <div className="space-y-5 pb-fade-in">
        {/* Integrated Multi-Rule Top Qualified Stock & F&O Opportunities */}
        <IntegratedTopOpportunitiesCard onRefreshMarket={() => onRefreshAll(true)} />

        {/* Fast-Moving ATM F&O Options Momentum Scanner Table */}
        <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl overflow-hidden">
          <div className="px-5 py-4 bg-[#0F182B]/70 border-b border-slate-800/90 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <IconBadge icon={ChartCandlestick} tone="blue" size="md" className="mt-0.5" />
              <div>
                <h2 className="font-display text-base font-bold text-white">
                  Fast-Moving ATM Options Momentum Scanner ({qualifiedOptions.length} Qualified)
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Strict ATM CE/PE rule: ≥1% 1m premium move (≥2% preferred) · Volume surge vs 5-candle avg · OI &gt;5% · 1m &amp; 5m trend · 1:2 R:R
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1 bg-[#070D19] border border-slate-800 p-1 rounded-lg text-xs">
              <button
                type="button"
                onClick={() => setQualifiedViewMode('QUALIFIED')}
                className={`px-3 py-1.5 rounded-md font-semibold cursor-pointer transition-colors ${
                  qualifiedViewMode === 'QUALIFIED'
                    ? 'bg-emerald-600 text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                Qualified BUY ({qualifiedOptions.length})
              </button>
              <button
                type="button"
                onClick={() => setQualifiedViewMode('MONITORED')}
                className={`px-3 py-1.5 rounded-md font-semibold cursor-pointer transition-colors ${
                  qualifiedViewMode === 'MONITORED'
                    ? 'bg-orange-500 text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                All Monitored ATM ({allMonitoredOptions.length})
              </button>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-[#0F182B]/50 border-b border-slate-800/90 text-slate-400 font-semibold">
                  <th className="py-2.5 px-4">Option Symbol &amp; Strike</th>
                  <th className="py-2.5 px-3">ATM / CE-PE</th>
                  <th className="py-2.5 px-3 text-right">Premium</th>
                  <th className="py-2.5 px-3 text-right">1m Move %</th>
                  <th className="py-2.5 px-3 text-right">Volume Inc</th>
                  <th className="py-2.5 px-3 text-right">OI Change</th>
                  <th className="py-2.5 px-3">Momentum</th>
                  <th className="py-2.5 px-3">BUY Signal</th>
                  <th className="py-2.5 px-3 text-right">Entry / SL / Target</th>
                  <th className="py-2.5 px-3">Order Status</th>
                  <th className="py-2.5 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {displayedOptions.length === 0 ? (
                  <tr>
                    <td colSpan={11} className="py-10 px-4 text-center">
                      <div className="font-mono text-sm font-bold tracking-wide text-slate-200">
                        NO HIGH-MOMENTUM ATM TRADE AVAILABLE
                      </div>
                      <div className="text-xs text-slate-400 mt-1">
                        No ATM option currently meets all fast-moving premium, volume surge, OI confirmation, spread, and 1m/5m trend conditions.
                      </div>
                    </td>
                  </tr>
                ) : (
                  displayedOptions.map((sig) => {
                    const premMove = Number(sig.premiumMove1mPct ?? 0);
                    const volRatio = Number(sig.volumeSpikeRatio ?? 1);
                    const volInc = Number(sig.volumeIncreasePct ?? (volRatio - 1) * 100);
                    const oiChg = sig.oiChangePercent;
                    const execStatus = formatExecStatus(sig);
                    const canExecute =
                      sig.isValidSignal && sig.orderExecutionStatus !== 'API_DISCONNECTED';
                    return (
                      <tr key={sig.signalId} className="hover:bg-[#0F182B]/60 transition-colors">
                        <td className="py-3 px-4">
                          <div className="font-semibold text-white whitespace-nowrap">
                            {sig.optionSymbol}
                          </div>
                          <div className="text-[11px] text-slate-400 font-mono tabular-nums whitespace-nowrap">
                            Spot ₹{sig.underlyingSpot.toFixed(2)}
                            {sig.comparisonStrikes
                              ? ` · ITM ${sig.comparisonStrikes.itmStrike} / OTM ${sig.comparisonStrikes.otmStrike}`
                              : ''}
                          </div>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <span
                            className={`font-semibold ${
                              sig.optionType === 'CE' ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {sig.moneyness || 'ATM'} {sig.optionType} BUY
                          </span>
                        </td>
                        <td className="py-3 px-3 text-right font-mono font-semibold tabular-nums text-white whitespace-nowrap">
                          ₹{sig.entryPrice.toFixed(2)}
                        </td>
                        <td
                          className={`py-3 px-3 text-right font-mono font-bold tabular-nums whitespace-nowrap ${
                            premMove >= 2
                              ? 'text-emerald-400'
                              : premMove >= 1
                              ? 'text-orange-400'
                              : 'text-slate-400'
                          }`}
                        >
                          {premMove >= 0 ? '+' : ''}
                          {premMove.toFixed(2)}%
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                          <div className={`font-semibold ${volRatio >= 2 ? 'text-emerald-400' : 'text-slate-200'}`}>
                            {volInc >= 0 ? '+' : ''}
                            {volInc.toFixed(0)}%
                          </div>
                          <div className="text-[10px] text-slate-400">{volRatio.toFixed(2)}x avg</div>
                        </td>
                        <td
                          className={`py-3 px-3 text-right font-mono font-semibold tabular-nums whitespace-nowrap ${
                            (oiChg ?? 0) > 5 ? 'text-emerald-400' : 'text-slate-400'
                          }`}
                        >
                          {oiChg !== null && oiChg !== undefined
                            ? `${oiChg >= 0 ? '+' : ''}${oiChg.toFixed(1)}%`
                            : 'Unavailable'}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <span
                            className={
                              sig.momentumStrength === 'STRONG'
                                ? 'font-bold text-emerald-400'
                                : sig.momentumStrength === 'MODERATE'
                                ? 'font-semibold text-orange-400'
                                : 'font-medium text-slate-400'
                            }
                          >
                            {sig.momentumStrength || 'WEAK'}
                          </span>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <span
                            className={`font-semibold ${
                              sig.isValidSignal ? 'text-emerald-400' : 'text-slate-500'
                            }`}
                          >
                            {sig.buySignalStatus || (sig.isValidSignal ? 'QUALIFIED BUY' : 'NO TRADE')}
                          </span>
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                          <div className="font-semibold text-white">₹{sig.entryPrice.toFixed(1)}</div>
                          <div className="text-[11px]">
                            <span className="text-rose-400">SL ₹{sig.stopLossPrice.toFixed(1)}</span>
                            <span className="text-slate-600"> / </span>
                            <span className="text-emerald-400">Tgt ₹{sig.targetPrice.toFixed(1)}</span>
                          </div>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <span className={`font-semibold ${execStatus.colorClass}`}>
                            {execStatus.label}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <button
                            type="button"
                            disabled={!canExecute || busyActionId === sig.signalId}
                            onClick={() => handleExecuteQualifiedOption(sig)}
                            className={`px-3 py-1.5 rounded-md font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed transition-colors ${
                              canExecute
                                ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
                                : 'bg-slate-800 text-slate-500'
                            }`}
                          >
                            <Play size={11} />
                            <span>{sig.isValidSignal ? 'Execute BUY' : 'No Trade'}</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Qualified NSE Stocks Shortlist */}
        <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl overflow-hidden">
          <div className="px-5 py-4 bg-[#0F182B]/70 border-b border-slate-800/90 flex items-center gap-2.5">
            <IconBadge icon={TrendingUp} tone="green" size="sm" />
            <h3 className="font-display text-sm font-bold text-white">
              Qualified NSE Stocks ({qualifiedStocks.length})
            </h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-[#0F182B]/50 border-b border-slate-800/90 text-slate-400 font-semibold">
                  <th className="py-2.5 px-4">Stock</th>
                  <th className="py-2.5 px-4">Direction</th>
                  <th className="py-2.5 px-4 text-right">LTP</th>
                  <th className="py-2.5 px-4 text-right">Change %</th>
                  <th className="py-2.5 px-4 text-right">Volume Ratio</th>
                  <th className="py-2.5 px-4">Breakout Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {qualifiedStocks.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-slate-400">
                      No shortlisted NSE stocks right now.
                    </td>
                  </tr>
                ) : (
                  qualifiedStocks.map((st) => {
                    const isBull = st.rankCategory
                      ? st.rankCategory === 'BULLISH'
                      : st.changePercent >= 0;
                    return (
                      <tr key={st.symbol} className="hover:bg-[#0F182B]/60 transition-colors">
                        <td className="py-2.5 px-4">
                          <div className="font-semibold text-white">{st.symbol}</div>
                          <div className="text-[11px] text-slate-400">{st.name}</div>
                        </td>
                        <td className="py-2.5 px-4 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-1 font-semibold ${
                              isBull ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {isBull ? (
                              <TrendingUp size={13} strokeWidth={PB_ICON_STROKE} />
                            ) : (
                              <TrendingDown size={13} strokeWidth={PB_ICON_STROKE} />
                            )}
                            <span>{isBull ? 'BUY (Bullish)' : 'SELL (Bearish)'}</span>
                          </span>
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums text-white">
                          ₹{Number(st.ltp).toFixed(2)}
                        </td>
                        <td
                          className={`py-2.5 px-4 text-right font-mono tabular-nums font-medium ${
                            st.changePercent >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {st.changePercent >= 0 ? '+' : ''}
                          {st.changePercent.toFixed(2)}%
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-300">
                          {Number(st.oiChangePercent || 0).toFixed(1)}% OI
                        </td>
                        <td className="py-2.5 px-4 text-slate-300">
                          {st.breakoutStatus || 'Monitoring'}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // 7. TRADING HISTORY
  // =========================================================================
  if (section === 'trade-history') {
    const summary = histData?.summary || {
      totalTrades: 0,
      openTrades: 0,
      closedTrades: 0,
      winningTrades: 0,
      losingTrades: 0,
      totalPnl: 0,
    };
    const trades = histData?.trades || [];
    const subOptions = histData?.subscribers || [];

    return (
      <div className="space-y-5 pb-fade-in">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
          <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-slate-400">Total Trades</span>
              <IconBadge icon={History} tone="navy" size="xs" />
            </div>
            <div className="mt-1.5 text-xl font-bold font-mono tabular-nums text-white">
              {summary.totalTrades}
            </div>
            <div className="text-[11px] text-slate-400 font-mono tabular-nums mt-0.5">
              {summary.closedTrades} closed · {summary.openTrades} open
            </div>
          </div>
          <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-slate-400">Successful Trades</span>
              <IconBadge icon={TrendingUp} tone="green" size="xs" />
            </div>
            <div className="mt-1.5 text-xl font-bold font-mono tabular-nums text-emerald-400">
              {summary.winningTrades}
            </div>
          </div>
          <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-slate-400">Loss / Failed Trades</span>
              <IconBadge icon={TrendingDown} tone="red" size="xs" />
            </div>
            <div className="mt-1.5 text-xl font-bold font-mono tabular-nums text-rose-400">
              {summary.losingTrades}
            </div>
          </div>
          <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-slate-400">Net Profit / Loss</span>
              <IconBadge
                icon={IndianRupee}
                tone={summary.totalPnl >= 0 ? 'green' : 'red'}
                size="xs"
              />
            </div>
            <div
              className={`mt-1.5 text-xl font-bold font-mono tabular-nums ${
                summary.totalPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              {formatInr(summary.totalPnl, true)}
            </div>
          </div>
        </div>

        <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl overflow-hidden">
          <div className="px-5 py-4 bg-[#0F182B]/70 border-b border-slate-800/90 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <IconBadge icon={History} tone="navy" size="sm" />
              <h2 className="font-display text-base font-bold text-white">All Trading History</h2>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setHistSearch('');
                  setHistSubscriberId('ALL');
                  setHistDirection('ALL');
                  setHistPnlFilter('ALL');
                  setHistDateFrom('');
                  setHistDateTo('');
                }}
                className="min-h-[34px] px-3 py-1.5 rounded-lg border border-slate-700 bg-[#0F182B] hover:bg-slate-800 text-xs font-medium text-slate-200 inline-flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <RotateCcw size={13} />
                <span>Reset</span>
              </button>
              <button
                type="button"
                disabled={histExporting}
                onClick={handleExportTradeHistory}
                className="min-h-[34px] px-3.5 py-1.5 rounded-lg bg-orange-500 hover:bg-orange-400 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition-colors"
              >
                <Download size={13} />
                <span>{histExporting ? 'Exporting...' : 'Download CSV'}</span>
              </button>
            </div>
          </div>

          <div className="px-5 py-3 border-b border-slate-800/90 bg-[#0F182B]/40 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
            <div className="relative">
              <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500" />
              <input
                type="text"
                value={histSearch}
                onChange={(e) => setHistSearch(e.target.value)}
                placeholder="Symbol or mobile..."
                className="w-full h-9 pl-8 pr-2.5 rounded-lg border border-slate-700 bg-[#070D19] text-xs text-white placeholder-slate-500 focus:outline-none focus:border-orange-500"
              />
            </div>
            <select
              value={histSubscriberId}
              onChange={(e) => setHistSubscriberId(e.target.value)}
              className="h-9 px-2.5 rounded-lg border border-slate-700 bg-[#070D19] text-xs text-white focus:outline-none focus:border-orange-500"
            >
              <option value="ALL">All Subscribers</option>
              {subOptions.map((s) => (
                <option key={s.subscriberId} value={s.subscriberId}>
                  {s.subscriberName} {s.mobileNumber ? `(${s.mobileNumber})` : ''}
                </option>
              ))}
            </select>
            <select
              value={histDirection}
              onChange={(e) => setHistDirection(e.target.value as 'ALL' | TradeDirectionType)}
              className="h-9 px-2.5 rounded-lg border border-slate-700 bg-[#070D19] text-xs text-white focus:outline-none focus:border-orange-500"
            >
              <option value="ALL">BUY &amp; SELL</option>
              <option value="BUY">BUY Only</option>
              <option value="SELL">SELL Only</option>
            </select>
            <select
              value={histPnlFilter}
              onChange={(e) => setHistPnlFilter(e.target.value as TradePnlFilterType)}
              className="h-9 px-2.5 rounded-lg border border-slate-700 bg-[#070D19] text-xs text-white focus:outline-none focus:border-orange-500"
            >
              <option value="ALL">All Outcomes</option>
              <option value="PROFIT">Profit Only</option>
              <option value="LOSS">Loss Only</option>
            </select>
            <input
              type="date"
              value={histDateFrom}
              onChange={(e) => setHistDateFrom(e.target.value)}
              className="h-9 px-2.5 rounded-lg border border-slate-700 bg-[#070D19] text-xs font-mono text-white focus:outline-none focus:border-orange-500"
            />
            <input
              type="date"
              value={histDateTo}
              onChange={(e) => setHistDateTo(e.target.value)}
              className="h-9 px-2.5 rounded-lg border border-slate-700 bg-[#070D19] text-xs font-mono text-white focus:outline-none focus:border-orange-500"
            />
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-[#0F182B]/50 border-b border-slate-800/90 text-slate-400 font-semibold">
                  <th className="py-2.5 px-4">Date &amp; Time</th>
                  <th className="py-2.5 px-4">Subscriber</th>
                  <th className="py-2.5 px-4">Contract</th>
                  <th className="py-2.5 px-4">Side</th>
                  <th className="py-2.5 px-4 text-right">Qty</th>
                  <th className="py-2.5 px-4 text-right">Entry</th>
                  <th className="py-2.5 px-4 text-right">Exit</th>
                  <th className="py-2.5 px-4 text-right">P&amp;L</th>
                  <th className="py-2.5 px-4">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {histLoading && trades.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-10 text-center text-slate-400">
                      Loading trading history...
                    </td>
                  </tr>
                ) : trades.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-10 text-center text-slate-400">
                      No trades match the selected filters.
                    </td>
                  </tr>
                ) : (
                  trades.map((tr) => (
                    <tr key={tr.id} className="hover:bg-[#0F182B]/60 transition-colors">
                      <td className="py-2.5 px-4 font-mono tabular-nums text-slate-300 whitespace-nowrap">
                        <div>{tr.tradeDate}</div>
                        <div className="text-[11px] text-slate-500">{tr.tradeTime}</div>
                      </td>
                      <td className="py-2.5 px-4">
                        <div className="font-medium text-white">{tr.subscriberName}</div>
                        {tr.subscriberMobile && (
                          <div className="text-[11px] font-mono text-slate-400">
                            {tr.subscriberMobile}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-4 font-medium text-white">
                        {tr.optionSymbol || tr.symbol}
                      </td>
                      <td className="py-2.5 px-4">
                        <span
                          className={`font-semibold ${
                            tr.tradeType === 'BUY' ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {tr.tradeType}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-300">
                        {tr.quantity}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-300">
                        ₹{Number(tr.entryPrice).toFixed(2)}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-300">
                        {tr.exitPrice !== null ? `₹${Number(tr.exitPrice).toFixed(2)}` : '—'}
                      </td>
                      <td
                        className={`py-2.5 px-4 text-right font-mono tabular-nums font-semibold ${
                          tr.pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {formatInr(tr.pnl, true)}
                      </td>
                      <td className="py-2.5 px-4 whitespace-nowrap">
                        <span
                          className={`font-medium ${
                            tr.tradeStatus === 'TARGET_HIT' || tr.tradeStatus === 'TARGET HIT'
                              ? 'text-emerald-400'
                              : tr.tradeStatus === 'SL_HIT' || tr.tradeStatus === 'STOP LOSS'
                              ? 'text-rose-400'
                              : 'text-slate-300'
                          }`}
                        >
                          {tr.tradeStatus.replace(/_/g, ' ')}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // 8. API CONNECTION STATUS (NEVER DISPLAYS API SECRETS OR ACCESS TOKENS)
  // =========================================================================
  if (section === 'api-status') {
    const conn = foOverview?.angelConnectivityStatus;
    const apiHealth = foOverview?.apiHealth;
    const ipStatus = conn?.staticIpVerificationStatus || 'PENDING';
    const isConnected = conn?.apiConnectionStatus === 'CONNECTED' || Boolean(apiHealth?.brokerConnected);
    const isServerOk = !serverHealth || serverHealth.status === 'OK';
    const orderExecReady = isConnected && ipStatus === 'VERIFIED' && !conn?.liveOrdersBlocked;
    const apiAlerts = (foOverview?.unresolvedAlerts || []).filter(
      (a) => a.severity === 'CRITICAL' || a.severity === 'WARNING'
    );

    return (
      <div className="space-y-5 pb-fade-in">
        {/* Core Status Summary Row */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
          <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl p-4">
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span>Angel One SmartAPI</span>
              <IconBadge
                icon={isConnected ? Link2 : WifiOff}
                tone={isConnected ? 'green' : 'red'}
                size="xs"
              />
            </div>
            <div
              className={`mt-2 text-base font-bold flex items-center gap-1.5 ${
                isConnected ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              <span>{isConnected ? 'Connected' : 'Disconnected'}</span>
            </div>
            <div className="text-[11px] font-mono text-slate-400 mt-1">
              Client: {conn?.brokerClientCode || 'Not linked'}
            </div>
          </div>

          <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl p-4">
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span>Server Connection</span>
              <IconBadge icon={Server} tone={isServerOk ? 'green' : 'red'} size="xs" />
            </div>
            <div
              className={`mt-2 text-base font-bold ${
                isServerOk ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              {isServerOk ? 'Online (Healthy)' : 'Unreachable'}
            </div>
            <div className="text-[11px] font-mono tabular-nums text-slate-400 mt-1">
              IST {serverHealth?.istTime || scannerState?.istTime || '—'}
            </div>
          </div>

          <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl p-4">
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span>Static Outgoing IP</span>
              <IconBadge
                icon={Globe}
                tone={
                  ipStatus === 'VERIFIED' ? 'green' : ipStatus === 'MISMATCH' ? 'red' : 'orange'
                }
                size="xs"
              />
            </div>
            <div
              className={`mt-2 text-base font-bold ${
                ipStatus === 'VERIFIED'
                  ? 'text-emerald-400'
                  : ipStatus === 'MISMATCH'
                  ? 'text-rose-400'
                  : 'text-amber-300'
              }`}
            >
              {ipStatus === 'VERIFIED'
                ? 'IP Verified'
                : ipStatus === 'MISMATCH'
                ? 'IP Mismatch'
                : 'Verification Pending'}
            </div>
            <div className="text-[11px] font-mono tabular-nums text-slate-400 mt-1">
              Outgoing: {conn?.actualOutgoingIp || 'Detecting...'}
            </div>
          </div>

          <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl p-4">
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span>Order Execution Link</span>
              <IconBadge
                icon={orderExecReady ? ShieldCheck : ShieldAlert}
                tone={orderExecReady ? 'green' : 'red'}
                size="xs"
              />
            </div>
            <div
              className={`mt-2 text-base font-bold ${
                orderExecReady ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              {orderExecReady ? 'Ready for Orders' : 'Live Orders Blocked'}
            </div>
            <div className="text-[11px] text-slate-400 mt-1">
              {cfg?.executionMode === 'BROKER_LIVE' ? 'Live Trading Mode' : 'Paper Trading Mode'}
            </div>
          </div>
        </div>

        {/* Detailed API & Static IP Verification Panel */}
        <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl overflow-hidden">
          <div className="px-5 py-4 bg-[#0F182B]/70 border-b border-slate-800/90 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <IconBadge icon={Network} tone={isConnected ? 'green' : 'orange'} size="md" className="mt-0.5" />
              <div>
                <h2 className="font-display text-base font-bold text-white">
                  Angel One SmartAPI &amp; Static IP Details
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  API keys, MPIN, and access tokens are stored securely on the server and never displayed.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={verifyingIp}
                onClick={handleVerifyStaticIp}
                className="min-h-[36px] px-3.5 py-1.5 rounded-lg bg-[#0F182B] hover:bg-slate-800 border border-slate-700 text-slate-100 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition-colors"
              >
                <RefreshCw size={13} className={verifyingIp ? 'animate-spin text-orange-400' : ''} />
                <span>{verifyingIp ? 'Verifying...' : 'Verify Static IP'}</span>
              </button>
              <button
                type="button"
                onClick={() => setShowConnectForm((v) => !v)}
                className="min-h-[36px] px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer transition-colors"
              >
                {showConnectForm
                  ? 'Hide Login Form'
                  : isConnected
                  ? 'Reconnect Broker'
                  : 'Connect Angel One'}
              </button>
              {isConnected && (
                <button
                  type="button"
                  disabled={busyActionId === 'disconnect-broker'}
                  onClick={handleDisconnectAngelOne}
                  className="min-h-[36px] px-3.5 py-1.5 rounded-lg border border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 text-xs font-semibold cursor-pointer transition-colors"
                >
                  Disconnect
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-slate-800/90 text-xs">
            <div className="p-5 space-y-2.5">
              <div className="flex justify-between gap-4">
                <span className="text-slate-400">Registered Static IP (Primary)</span>
                <span className="font-mono font-semibold text-white">
                  {conn?.registeredStaticIp || '—'}
                </span>
              </div>
              {conn?.registeredSecondaryIp && (
                <div className="flex justify-between gap-4">
                  <span className="text-slate-400">Registered Static IP (Secondary)</span>
                  <span className="font-mono font-medium text-slate-300">
                    {conn.registeredSecondaryIp}
                  </span>
                </div>
              )}
              <div className="flex justify-between gap-4">
                <span className="text-slate-400">Actual Server Outgoing IP</span>
                <span
                  className={`font-mono font-semibold ${
                    ipStatus === 'VERIFIED' ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {conn?.actualOutgoingIp || 'Checking...'}
                </span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-slate-400">Last IP Verification Time</span>
                <span className="font-mono tabular-nums text-slate-300">
                  {formatDateTimeShort(conn?.lastIpVerificationAt)}
                </span>
              </div>
            </div>

            <div className="p-5 space-y-2.5">
              <div className="flex justify-between gap-4">
                <span className="text-slate-400">Last Successful Market Feed</span>
                <span className="font-mono tabular-nums text-slate-300">
                  {formatDateTimeShort(apiHealth?.lastSuccessAt)}
                </span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-slate-400">Last Order API Response</span>
                <span className="font-mono text-slate-200 truncate max-w-[220px]">
                  {conn?.lastOrderApiResponse?.message || 'No live orders sent yet'}
                </span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-slate-400">Last Order Timestamp</span>
                <span className="font-mono tabular-nums text-slate-300">
                  {formatDateTimeShort(conn?.lastOrderApiResponse?.timestamp)}
                </span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-slate-400">Routing Status</span>
                <span className="text-slate-300 text-right">{conn?.natGatewayDetail || '—'}</span>
              </div>
            </div>
          </div>

          {conn?.ipMismatchErrorDetails && (
            <div className="px-5 py-3.5 bg-rose-500/10 border-t border-rose-500/30 text-xs text-rose-200 flex items-start gap-2">
              <ShieldAlert size={15} strokeWidth={PB_ICON_STROKE} className="text-rose-400 shrink-0 mt-0.5" />
              <span>{conn.ipMismatchErrorDetails}</span>
            </div>
          )}

          {showConnectForm && (
            <form
              onSubmit={handleConnectAngelOne}
              className="px-5 py-4 bg-[#0F182B]/40 border-t border-slate-800/90 space-y-3"
            >
              <div className="text-xs font-semibold text-white">
                Authenticate Angel One SmartAPI Session
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                <input
                  type="text"
                  value={clientCodeInput}
                  onChange={(e) => setClientCodeInput(e.target.value)}
                  placeholder="Client Code *"
                  required
                  className="h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-xs font-mono text-white placeholder-slate-500 focus:outline-none focus:border-orange-500"
                />
                <input
                  type="password"
                  value={mpinInput}
                  onChange={(e) => setMpinInput(e.target.value)}
                  placeholder="MPIN *"
                  required
                  autoComplete="off"
                  className="h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-xs font-mono text-white placeholder-slate-500 focus:outline-none focus:border-orange-500"
                />
                <input
                  type="password"
                  value={totpInput}
                  onChange={(e) => setTotpInput(e.target.value)}
                  placeholder="6-digit TOTP"
                  autoComplete="off"
                  className="h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-xs font-mono text-white placeholder-slate-500 focus:outline-none focus:border-orange-500"
                />
                <input
                  type="password"
                  value={apiKeyInput}
                  onChange={(e) => setApiKeyInput(e.target.value)}
                  placeholder="API Key (optional)"
                  autoComplete="off"
                  className="h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-xs font-mono text-white placeholder-slate-500 focus:outline-none focus:border-orange-500"
                />
                <button
                  type="submit"
                  disabled={connectingBroker}
                  className="h-9 px-4 rounded-lg bg-orange-500 hover:bg-orange-400 text-white text-xs font-semibold cursor-pointer disabled:opacity-50 transition-colors"
                >
                  {connectingBroker ? 'Connecting...' : 'Connect Session'}
                </button>
              </div>
              <input
                type="password"
                value={totpSecretInput}
                onChange={(e) => setTotpSecretInput(e.target.value)}
                placeholder="Optional TOTP Secret (for automatic session refresh)"
                autoComplete="off"
                className="w-full sm:w-96 h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-xs font-mono text-white placeholder-slate-500 focus:outline-none focus:border-orange-500"
              />
            </form>
          )}
        </div>

        {/* Active API & Risk Alerts */}
        <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 bg-[#0F182B]/70 border-b border-slate-800/90">
            <h3 className="font-display text-sm font-bold text-white">
              API &amp; Risk Alerts ({apiAlerts.length})
            </h3>
          </div>
          {apiAlerts.length === 0 ? (
            <div className="px-5 py-6 text-xs text-slate-400 flex items-center gap-2">
              <CheckCircle2 size={15} className="text-emerald-400" />
              <span>No active API or position alerts.</span>
            </div>
          ) : (
            <div className="divide-y divide-slate-800/70">
              {apiAlerts.map((al) => (
                <div
                  key={al.id}
                  className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                >
                  <div>
                    <div className="font-semibold text-rose-400">{al.symbol}</div>
                    <div className="text-slate-300 mt-0.5">{al.message}</div>
                    <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                      {formatDateTimeShort(al.createdAt)}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={busyActionId === al.id}
                    onClick={() => handleResolveAlert(al.id)}
                    className="px-3 py-1.5 rounded-md border border-slate-700 bg-[#0F182B] hover:bg-slate-800 text-slate-200 font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                  >
                    Mark Resolved
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  // =========================================================================
  // 9. REPORTS & PERFORMANCE
  // =========================================================================
  if (section === 'reports') {
    const subSum = subData?.summary;
    const periodSum = reportData?.periodSummary;
    const todaySum = reportData?.todaySummary;
    const monthSum = monthlyRefData?.periodSummary;
    const breakdown = reportData?.dailyBreakdown || [];

    const perfExportParams = new URLSearchParams();
    perfExportParams.set('period', reportPeriod);
    if (reportDateFrom) perfExportParams.set('dateFrom', reportDateFrom);
    if (reportDateTo) perfExportParams.set('dateTo', reportDateTo);

    return (
      <div className="space-y-5 pb-fade-in">
        {/* KPI Summary Cards */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
          <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-slate-400">Total Subscribers</span>
              <IconBadge icon={Users} tone="blue" size="xs" />
            </div>
            <div className="mt-1.5 text-xl font-bold font-mono tabular-nums text-white">
              {subSum?.totalApprovedEmails ?? 0}
            </div>
            <div className="text-[11px] text-emerald-400 font-medium mt-0.5">
              {subSum?.activeSubscriptionsCount ?? 0} active plans
            </div>
          </div>
          <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-slate-400">Total Trades ({reportPeriod})</span>
              <IconBadge icon={Activity} tone="navy" size="xs" />
            </div>
            <div className="mt-1.5 text-xl font-bold font-mono tabular-nums text-white">
              {periodSum?.totalTrades ?? 0}
            </div>
            <div className="text-[11px] font-mono tabular-nums mt-0.5">
              <span className="text-emerald-400">{periodSum?.winningTrades ?? 0} won</span>
              <span className="text-slate-600 mx-1">·</span>
              <span className="text-rose-400">{periodSum?.losingTrades ?? 0} failed/loss</span>
            </div>
          </div>
          <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-slate-400">Daily Profit / Loss</span>
              <IconBadge
                icon={IndianRupee}
                tone={(todaySum?.netPnl ?? 0) >= 0 ? 'green' : 'red'}
                size="xs"
              />
            </div>
            <div
              className={`mt-1.5 text-xl font-bold font-mono tabular-nums ${
                (todaySum?.netPnl ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              {formatInr(todaySum?.netPnl ?? 0, true)}
            </div>
            <div className="text-[11px] text-slate-400 font-mono tabular-nums mt-0.5">
              {todaySum?.totalTrades ?? 0} trade(s) today
            </div>
          </div>
          <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-slate-400">Monthly Performance</span>
              <IconBadge
                icon={ChartNoAxesCombined}
                tone={(monthSum?.netPnl ?? 0) >= 0 ? 'green' : 'red'}
                size="xs"
              />
            </div>
            <div
              className={`mt-1.5 text-xl font-bold font-mono tabular-nums ${
                (monthSum?.netPnl ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              {formatInr(monthSum?.netPnl ?? 0, true)}
            </div>
            <div className="text-[11px] text-slate-400 font-mono tabular-nums mt-0.5">
              Win rate {(monthSum?.winRatePct ?? 0).toFixed(1)}% · {monthSum?.totalTrades ?? 0} trades
            </div>
          </div>
        </div>

        {/* Filters & Downloads */}
        <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl overflow-hidden">
          <div className="px-5 py-4 bg-[#0F182B]/70 border-b border-slate-800/90 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1 p-1 bg-[#070D19] border border-slate-800 rounded-lg">
                {(['DAILY', 'WEEKLY', 'MONTHLY', 'ALL'] as const).map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setReportPeriod(p)}
                    className={`px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                      reportPeriod === p
                        ? 'bg-orange-500/20 text-orange-300 border border-orange-500/40'
                        : 'text-slate-400 hover:text-white border border-transparent'
                    }`}
                  >
                    {p === 'DAILY'
                      ? 'Today'
                      : p === 'WEEKLY'
                      ? '7 Days'
                      : p === 'MONTHLY'
                      ? '30 Days'
                      : 'All Time'}
                  </button>
                ))}
              </div>
              <input
                type="date"
                value={reportDateFrom}
                onChange={(e) => setReportDateFrom(e.target.value)}
                aria-label="Report start date"
                className="h-9 px-2.5 rounded-lg border border-slate-700 bg-[#070D19] text-xs font-mono text-white focus:outline-none focus:border-orange-500"
              />
              <span className="text-xs text-slate-500">to</span>
              <input
                type="date"
                value={reportDateTo}
                onChange={(e) => setReportDateTo(e.target.value)}
                aria-label="Report end date"
                className="h-9 px-2.5 rounded-lg border border-slate-700 bg-[#070D19] text-xs font-mono text-white focus:outline-none focus:border-orange-500"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={exportingReport}
                onClick={() =>
                  handleDownloadCsv(
                    `/api/admin/performance/export?${perfExportParams.toString()}`,
                    `profit_bull_performance_${reportPeriod.toLowerCase()}.csv`
                  )
                }
                className="min-h-[36px] px-3.5 py-1.5 rounded-lg bg-orange-500 hover:bg-orange-400 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition-colors"
              >
                <Download size={13} />
                <span>Performance CSV</span>
              </button>
              <button
                type="button"
                disabled={exportingReport}
                onClick={() =>
                  handleDownloadCsv(
                    '/api/admin/subscriptions/export',
                    `profit_bull_subscribers_${new Date().toISOString().slice(0, 10)}.csv`
                  )
                }
                className="min-h-[36px] px-3.5 py-1.5 rounded-lg border border-slate-700 bg-[#0F182B] hover:bg-slate-800 text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition-colors"
              >
                <Download size={13} />
                <span>Subscribers CSV</span>
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-[#0F182B]/50 border-b border-slate-800/90 text-slate-400 font-semibold">
                  <th className="py-2.5 px-4">Date</th>
                  <th className="py-2.5 px-4 text-right">Total Trades</th>
                  <th className="py-2.5 px-4 text-right">Successful</th>
                  <th className="py-2.5 px-4 text-right">Failed / Loss</th>
                  <th className="py-2.5 px-4 text-right">Win Rate</th>
                  <th className="py-2.5 px-4 text-right">Net P&amp;L</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {loadingReport && breakdown.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-slate-400">
                      Loading performance report...
                    </td>
                  </tr>
                ) : breakdown.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-slate-400">
                      No trades recorded in this date range.
                    </td>
                  </tr>
                ) : (
                  breakdown.map((day) => (
                    <tr key={day.date} className="hover:bg-[#0F182B]/60 transition-colors">
                      <td className="py-2.5 px-4 font-mono tabular-nums font-medium text-white">
                        {day.date}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-200">
                        {day.totalTrades}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-emerald-400">
                        {day.winningTrades}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-rose-400">
                        {day.losingTrades}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-300">
                        {day.winRatePct.toFixed(1)}%
                      </td>
                      <td
                        className={`py-2.5 px-4 text-right font-mono tabular-nums font-semibold ${
                          day.netPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {formatInr(day.netPnl, true)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // 10. NOTIFICATIONS
  // =========================================================================
  if (section === 'notifications') {
    const alerts = foOverview?.unresolvedAlerts || [];
    const notifications = subData?.notifications || [];
    const auditLogs = subData?.auditLogs || [];

    return (
      <div className="space-y-5 pb-fade-in">
        <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl overflow-hidden">
          <div className="px-5 py-4 bg-[#0F182B]/70 border-b border-slate-800/90 flex items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <IconBadge icon={Bell} tone={alerts.length > 0 ? 'orange' : 'navy'} size="md" className="mt-0.5" />
              <div>
                <h2 className="font-display text-base font-bold text-white">
                  Active System &amp; Risk Alerts ({alerts.length})
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Broker connectivity notices, static IP warnings, and open position alerts.
                </p>
              </div>
            </div>
            <ToggleSwitch
              checked={soundEnabled}
              onChange={() => onToggleSound()}
              label="Toggle audio alerts"
            />
          </div>
          {alerts.length === 0 ? (
            <div className="px-5 py-6 text-xs text-slate-400 flex items-center gap-2">
              <CheckCircle2 size={15} className="text-emerald-400" />
              <span>All clear — no unresolved alerts.</span>
            </div>
          ) : (
            <div className="divide-y divide-slate-800/70">
              {alerts.map((al) => (
                <div
                  key={al.id}
                  className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                >
                  <div>
                    <div className="font-semibold text-rose-400">
                      {al.symbol} · {al.severity}
                    </div>
                    <div className="text-slate-300 mt-0.5">{al.message}</div>
                    <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                      {formatDateTimeShort(al.createdAt)}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={busyActionId === al.id}
                    onClick={() => handleResolveAlert(al.id)}
                    className="px-3 py-1.5 rounded-md border border-slate-700 bg-[#0F182B] hover:bg-slate-800 text-slate-200 font-medium whitespace-nowrap cursor-pointer transition-colors"
                  >
                    Resolve
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 bg-[#0F182B]/70 border-b border-slate-800/90">
              <h3 className="font-display text-sm font-bold text-white">
                Subscriber Notifications ({notifications.length})
              </h3>
            </div>
            <div className="divide-y divide-slate-800/70 max-h-80 overflow-y-auto">
              {notifications.length === 0 ? (
                <div className="p-5 text-xs text-slate-400">No subscriber notifications sent yet.</div>
              ) : (
                notifications.slice(0, 20).map((n) => (
                  <div key={n.id} className="px-5 py-3 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-white">{n.subject}</span>
                      <span className="font-mono text-[11px] text-slate-500">
                        {formatDateTimeShort(n.sentAt)}
                      </span>
                    </div>
                    <div className="text-slate-400 mt-0.5 line-clamp-2">{n.body}</div>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 bg-[#0F182B]/70 border-b border-slate-800/90">
              <h3 className="font-display text-sm font-bold text-white">
                Recent Admin Activity ({auditLogs.length})
              </h3>
            </div>
            <div className="divide-y divide-slate-800/70 max-h-80 overflow-y-auto">
              {auditLogs.length === 0 ? (
                <div className="p-5 text-xs text-slate-400">No recent admin audit events.</div>
              ) : (
                auditLogs.slice(0, 20).map((log) => (
                  <div key={log.id} className="px-5 py-3 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-white">
                        {log.action.replace(/_/g, ' ')}
                      </span>
                      <span className="font-mono text-[11px] text-slate-500">
                        {formatDateTimeShort(log.createdAt)}
                      </span>
                    </div>
                    <div className="text-slate-400 mt-0.5">
                      {log.actorEmail}
                      {log.targetEmail ? ` → ${log.targetEmail}` : ''}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // 11. SYSTEM SETTINGS
  // =========================================================================
  const activeDailyTargetInr = cfg?.dailyProfitTargetInr ?? 2000;
  const liveReadiness = globalModeStatus?.liveReadiness;
  const angelReady = Boolean(liveReadiness?.angelConnected && liveReadiness?.angelAuthenticated);
  const ipReady = Boolean(liveReadiness?.staticIpVerified);

  return (
    <div className="space-y-5 pb-fade-in">
      {/* Single Centralized Trading Mode Control */}
      <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <IconBadge
              icon={activeGlobalMode === 'LIVE' ? ShieldCheck : Settings}
              tone={activeGlobalMode === 'LIVE' ? 'green' : 'orange'}
              size="md"
              className="mt-0.5"
            />
            <div>
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 className="font-display text-base font-bold text-white">
                  Auto Trading Settings — Master Trading Mode
                </h2>
                <TradingModeBadge mode={activeGlobalMode} compact />
              </div>
              <p className="text-xs text-slate-400 mt-0.5">
                Single master trading mode switch for the entire Profit Bull platform. Automatically synchronizes NIFTY CE/PE, BANK NIFTY CE/PE, SENSEX CE/PE, Stock F&amp;O Options, Directional Momentum, High Volume + OI, Single Best Qualified Trade, all subscribers, and 24/7 autonomous trading services.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => loadGlobalTradingMode(true)}
            disabled={loadingGlobalMode || switchingGlobalMode}
            className="min-h-[34px] px-3 py-1.5 rounded-lg border border-slate-700 bg-[#0F182B] hover:bg-slate-800 text-xs font-medium text-slate-200 inline-flex items-center gap-1.5 self-start whitespace-nowrap cursor-pointer disabled:opacity-50 transition-colors"
          >
            <RefreshCw size={12} className={loadingGlobalMode ? 'animate-spin text-orange-400' : 'text-slate-300'} />
            <span>Verify API &amp; IP</span>
          </button>
        </div>

        {/* Two Mutually Exclusive Master Options */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5" role="radiogroup" aria-label="Master Auto Trading Mode">
          <button
            type="button"
            role="radio"
            aria-checked={activeGlobalMode === 'PAPER'}
            disabled={switchingGlobalMode}
            onClick={() => handleRequestGlobalTradingModeChange('PAPER')}
            className={`text-left rounded-xl p-4 border transition-all cursor-pointer disabled:opacity-60 ${
              activeGlobalMode === 'PAPER'
                ? 'border-amber-400/70 bg-amber-500/10 ring-1 ring-amber-400/30'
                : 'border-slate-800 bg-[#070D19] hover:border-slate-700'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <span
                  className={`w-4 h-4 rounded-full border-2 flex items-center justify-center ${
                    activeGlobalMode === 'PAPER' ? 'border-amber-400' : 'border-slate-600'
                  }`}
                >
                  {activeGlobalMode === 'PAPER' && (
                    <span className="w-2 h-2 rounded-full bg-amber-400" />
                  )}
                </span>
                <span className="text-sm font-bold text-white">
                  {activeGlobalMode === 'PAPER' ? 'PAPER TRADING – ON' : 'PAPER TRADING'}
                </span>
              </div>
              <span
                className={`text-[10px] font-bold uppercase tracking-wider ${
                  activeGlobalMode === 'PAPER' ? 'text-amber-300' : 'text-slate-500'
                }`}
              >
                {activeGlobalMode === 'PAPER' ? 'ON' : 'OFF'}
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-2 pl-6 leading-relaxed">
              Executes simulated orders only using live market data for entry, exit, SL, target, trailing SL, and P&amp;L. Real orders are never sent to Angel One.
            </p>
          </button>

          <button
            type="button"
            role="radio"
            aria-checked={activeGlobalMode === 'LIVE'}
            disabled={switchingGlobalMode}
            onClick={() => handleRequestGlobalTradingModeChange('LIVE')}
            className={`text-left rounded-xl p-4 border transition-all cursor-pointer disabled:opacity-60 ${
              activeGlobalMode === 'LIVE'
                ? 'border-emerald-400/70 bg-emerald-500/10 ring-1 ring-emerald-400/30'
                : 'border-slate-800 bg-[#070D19] hover:border-slate-700'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <span
                  className={`w-4 h-4 rounded-full border-2 flex items-center justify-center ${
                    activeGlobalMode === 'LIVE' ? 'border-emerald-400' : 'border-slate-600'
                  }`}
                >
                  {activeGlobalMode === 'LIVE' && (
                    <span className="w-2 h-2 rounded-full bg-emerald-400" />
                  )}
                </span>
                <span className="text-sm font-bold text-white">
                  {activeGlobalMode === 'LIVE' ? 'LIVE TRADING – ON' : 'LIVE TRADING'}
                </span>
              </div>
              <span
                className={`text-[10px] font-bold uppercase tracking-wider ${
                  activeGlobalMode === 'LIVE' ? 'text-emerald-300' : 'text-slate-500'
                }`}
              >
                {activeGlobalMode === 'LIVE' ? 'ON' : 'OFF'}
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-2 pl-6 leading-relaxed">
              Executes real orders through Angel One SmartAPI following all configured rules. Requires Admin confirmation, authenticated Angel One API, and verified permanent Static Outbound IP.
            </p>
          </button>
        </div>

        {/* Live Trading Verification Checklist */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
          <div className="rounded-lg border border-slate-800/90 bg-[#070D19] px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 text-slate-300">
              <Link2 size={14} className={angelReady ? 'text-emerald-400' : 'text-rose-400'} />
              <span>Angel One SmartAPI</span>
            </div>
            <span className={`font-semibold ${angelReady ? 'text-emerald-400' : 'text-rose-400'}`}>
              {liveReadiness ? (angelReady ? 'Connected' : 'Not Connected') : 'Checking...'}
            </span>
          </div>

          <div className="rounded-lg border border-slate-800/90 bg-[#070D19] px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 text-slate-300">
              <Network size={14} className={ipReady ? 'text-emerald-400' : 'text-rose-400'} />
              <span>Approved Static Outbound IP</span>
            </div>
            <span className={`font-semibold ${ipReady ? 'text-emerald-400' : 'text-rose-400'}`}>
              {liveReadiness
                ? ipReady
                  ? `Verified (${liveReadiness.actualOutgoingIp || 'OK'})`
                  : 'Verification Required'
                : 'Checking...'}
            </span>
          </div>
        </div>

        {/* Blocking Verification Error */}
        {globalModeError && (
          <div
            role="alert"
            className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200 flex items-start gap-2.5"
          >
            <ShieldAlert size={16} className="text-rose-400 shrink-0 mt-0.5" />
            <div className="leading-relaxed">
              <div className="font-semibold text-rose-100">Live Trading Blocked</div>
              <div className="mt-0.5">{globalModeError}</div>
            </div>
          </div>
        )}

        {globalModeStatus?.updatedAt && (
          <div className="text-[11px] text-slate-500 flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-800/70">
            <span>
              Last updated by <strong className="text-slate-300">{globalModeStatus.updatedBy}</strong> ·{' '}
              {formatDateTimeShort(globalModeStatus.updatedAt)}
            </span>
            <span>Synced across all modules</span>
          </div>
        )}
      </div>

      {/* Manual Daily Trade Limit & Trade Quantity Control (Synced Across All Rules & Auto-Trading) */}
      <AdminManualTradeLimitsCard
        onNotify={onNotify}
        onUpdated={(next) => {
          setCfgMaxTrades(next.dailyTradeLimit);
          onRefreshAll(false);
        }}
      />

      <form onSubmit={handleSaveSystemSettings} className="space-y-5">
      {/* Section A: Trading Execution & Schedule */}
      <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl p-5 space-y-4">
        <div className="flex items-start gap-3">
          <IconBadge icon={Settings} tone="navy" size="md" className="mt-0.5" />
          <div>
            <h2 className="font-display text-base font-bold text-white">Trading Schedule &amp; Automation</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Configure automatic intraday square-off time, market data feed, and scanner automation.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">
              Auto Square-Off Time (IST)
            </label>
            <input
              type="time"
              value={cfgSquareOffTime}
              onChange={(e) => setCfgSquareOffTime(e.target.value)}
              className="w-full h-10 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono text-white focus:outline-none focus:border-orange-500"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">
              Market Data Mode
            </label>
            <select
              value={sessionMode}
              onChange={(e) => onSetSessionMode(e.target.value as 'LIVE' | 'REPLAY')}
              className="w-full h-10 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm text-white focus:outline-none focus:border-orange-500"
            >
              <option value="LIVE">Live NSE Market Feed</option>
              <option value="REPLAY">Simulation Replay Mode</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-3 border-t border-slate-800/90">
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-semibold text-slate-100">Auto Trading</div>
              <div className="text-[11px] text-slate-400">Automatic signal execution</div>
            </div>
            <ToggleSwitch
              checked={cfgAutoEnabled}
              onChange={setCfgAutoEnabled}
              label="Auto Trading"
            />
          </div>
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-semibold text-slate-100">Options Scanner</div>
              <div className="text-[11px] text-slate-400">Scan NSE F&amp;O contracts</div>
            </div>
            <ToggleSwitch
              checked={cfgScannerEnabled}
              onChange={setCfgScannerEnabled}
              label="Options Scanner"
            />
          </div>
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-semibold text-slate-100">Trailing Stop-Loss</div>
              <div className="text-[11px] text-slate-400">Lock gains on trend moves</div>
            </div>
            <ToggleSwitch
              checked={cfgTrailingSl}
              onChange={setCfgTrailingSl}
              label="Trailing Stop-Loss"
            />
          </div>
        </div>
      </div>

      {/* Section B: Risk & Position Limits */}
      <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl p-5 space-y-4">
        <div className="flex items-start gap-3">
          <IconBadge icon={ShieldAlert} tone="red" size="md" className="mt-0.5" />
          <div>
            <h3 className="font-display text-sm font-bold text-white">Risk &amp; Trade Management Rules</h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Set strict daily trade caps, risk per trade, and protective stop-loss limits.
            </p>
          </div>
        </div>

        {/* Active Daily Profit Target Banner */}
        <div className="rounded-lg bg-emerald-500/10 border border-emerald-500/30 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-start gap-2.5">
            <IconBadge icon={Target} tone="green" size="sm" className="mt-0.5" />
            <div>
              <div className="font-semibold text-emerald-300">
                Active Daily Net Profit Target: ₹{activeDailyTargetInr.toLocaleString('en-IN')} · Daily Profit Protection Mode (10-Pt Max Trailing SL)
              </div>
              <div className="text-[11px] text-emerald-200/80 mt-0.5">
                At ≥ ₹{activeDailyTargetInr.toLocaleString('en-IN')} net daily profit (after brokerage &amp; taxes), Daily Profit Protection Mode activates a 10-point max trailing Stop-Loss (never moving backward, protecting ≥ ₹{activeDailyTargetInr.toLocaleString('en-IN')}) across all open positions and blocks new entries. When trailing SL triggers, all remaining open positions square off and trading stops until next trading day.
              </div>
            </div>
          </div>
          <span className="font-mono font-bold text-emerald-300 whitespace-nowrap">
            ₹{activeDailyTargetInr.toLocaleString('en-IN')} · MAX 10 PTS
          </span>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">
              Risk Per Trade (₹)
            </label>
            <input
              type="number"
              min={500}
              step={250}
              value={cfgRiskPerTrade}
              onChange={(e) => setCfgRiskPerTrade(Number(e.target.value) || 0)}
              className="w-full h-10 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-orange-500"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">
              Maximum Daily Loss (₹)
            </label>
            <input
              type="number"
              min={500}
              step={500}
              value={cfgDailyLossLimit}
              onChange={(e) => setCfgDailyLossLimit(Number(e.target.value) || 0)}
              className="w-full h-10 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-orange-500"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">
              Max Trades Per Day
            </label>
            <select
              value={cfgMaxTrades}
              onChange={(e) => setCfgMaxTrades(Number(e.target.value))}
              className="w-full h-10 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono text-white focus:outline-none focus:border-orange-500"
            >
              {[1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  {n} trade{n === 1 ? '' : 's'} / day
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">
              Max Open Positions
            </label>
            <select
              value={cfgMaxOpen}
              onChange={(e) => setCfgMaxOpen(Number(e.target.value))}
              className="w-full h-10 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono text-white focus:outline-none focus:border-orange-500"
            >
              {[1, 2, 3, 4].map((n) => (
                <option key={n} value={n}>
                  {n} open position{n === 1 ? '' : 's'}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">
              Stop-Loss (%)
            </label>
            <input
              type="number"
              min={5}
              max={50}
              value={cfgSlPct}
              onChange={(e) => setCfgSlPct(Number(e.target.value) || 15)}
              className="w-full h-10 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-orange-500"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">
              Risk-Reward Ratio
            </label>
            <select
              value={cfgRiskReward}
              onChange={(e) => setCfgRiskReward(Number(e.target.value))}
              className="w-full h-10 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono text-white focus:outline-none focus:border-orange-500"
            >
              <option value={2}>1:2 (Target {(cfgSlPct * 2).toFixed(0)}%)</option>
              <option value={2.5}>1:2.5 (Target {(cfgSlPct * 2.5).toFixed(0)}%)</option>
              <option value={3}>1:3 (Target {(cfgSlPct * 3).toFixed(0)}%)</option>
            </select>
          </div>
        </div>

        <div className="pt-3 border-t border-slate-800/90 flex items-center justify-between gap-4">
          <div>
            <div className="text-xs font-semibold text-slate-100">
              No Averaging or Loss Recovery Trades
            </div>
            <div className="text-[11px] text-slate-400">
              Strictly enforces daily trade cap without automatic recovery entries.
            </div>
          </div>
          <ToggleSwitch
            checked={cfgNoRecovery}
            onChange={setCfgNoRecovery}
            label="No recovery averaging"
          />
        </div>
      </div>

      {/* Section C: Active Market Segments & Alerts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl p-5 space-y-3">
          <div className="flex items-center gap-2.5">
            <IconBadge icon={ChartCandlestick} tone="blue" size="sm" />
            <h3 className="font-display text-sm font-bold text-white">Enabled Market Segments</h3>
          </div>
          <div className="space-y-3 pt-1">
            {[
              ['NIFTY 50 Options', cfgNifty, setCfgNifty],
              ['BANK NIFTY Options', cfgBankNifty, setCfgBankNifty],
              ['NSE F&O Stock Options', cfgFoStocks, setCfgFoStocks],
              ['MCX Commodity F&O', cfgCommodity, setCfgCommodity],
            ].map(([label, val, setter]) => (
              <div key={String(label)} className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-200">{String(label)}</span>
                <ToggleSwitch
                  checked={Boolean(val)}
                  onChange={setter as (v: boolean) => void}
                  label={String(label)}
                />
              </div>
            ))}
          </div>
        </div>

        <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl p-5 space-y-3">
          <div className="flex items-center gap-2.5">
            <IconBadge icon={Bell} tone="orange" size="sm" />
            <h3 className="font-display text-sm font-bold text-white">Admin Alert Preferences</h3>
          </div>
          <div className="space-y-3 pt-1">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-slate-200">Audio Alerts</span>
              <ToggleSwitch
                checked={soundEnabled}
                onChange={() => onToggleSound()}
                label="Audio Alerts"
              />
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-slate-200">Vibration on Mobile</span>
              <ToggleSwitch
                checked={vibrationEnabled}
                onChange={setVibrationEnabled}
                label="Vibration Alerts"
              />
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-slate-200">Browser Notifications</span>
              <ToggleSwitch
                checked={notificationsEnabled}
                onChange={setNotificationsEnabled}
                label="Browser Notifications"
              />
            </div>
          </div>
        </div>
      </div>

      {/* Save Settings + Maintenance Actions */}
      <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={runningChecks}
            onClick={handleRunVerificationSuite}
            className="min-h-[38px] px-3.5 py-2 rounded-lg border border-slate-700 bg-[#0F182B] hover:bg-slate-800 text-xs font-semibold text-slate-100 cursor-pointer disabled:opacity-50 transition-colors"
          >
            {runningChecks ? 'Running Checks...' : 'Run Pre-Live Checks'}
          </button>
          <button
            type="button"
            disabled={busyActionId === 'logout-all'}
            onClick={handleForceLogoutAllSubscribers}
            className="min-h-[38px] px-3.5 py-2 rounded-lg border border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/20 text-xs font-semibold text-rose-300 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition-colors"
          >
            <LogOut size={13} />
            <span>Force Logout All Subscribers</span>
          </button>
        </div>

        <button
          type="submit"
          disabled={savingSettings}
          className="min-h-[40px] px-5 py-2 rounded-lg bg-orange-500 hover:bg-orange-400 text-white text-xs font-semibold cursor-pointer disabled:opacity-50 whitespace-nowrap transition-colors"
        >
          {savingSettings ? 'Saving...' : 'Save System Settings'}
        </button>
      </div>
      </form>
    </div>
  );
};
