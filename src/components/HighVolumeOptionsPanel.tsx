import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  BarChart3,
  CheckCircle2,
  Clock,
  Database,
  ExternalLink,
  RefreshCw,
  Settings2,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
  XCircle,
} from 'lucide-react';
import type {
  BrokerMarketDataProvider,
  HighVolumeOptionPosition,
  HighVolumeOptionSignal,
  HighVolumeOptionsConfig,
  HighVolumeOptionsDashboardData,
  OptionChainSegment,
} from '../types/scanner';
import { authFetch, safeJsonResponse } from '../utils/authClient';
import { TradingModeBadge } from './TradingModeBadge';
import { PB_ICON_STROKE } from './ui/PremiumIcon';

interface HighVolumeOptionsPanelProps {
  compact?: boolean;
  isAdmin?: boolean;
  onTradeChanged?: () => void;
  onNotify?: (tone: 'success' | 'error', message: string) => void;
}

type PanelTab = 'qualified' | 'positions' | 'notrade' | 'settings';

const SEGMENT_OPTIONS: Array<{
  id: OptionChainSegment;
  label: string;
  sublabel: string;
}> = [
  { id: 'NSE_INDEX', label: 'NSE Index', sublabel: 'NIFTY · BANKNIFTY · FINNIFTY' },
  { id: 'NSE_STOCK_FO', label: 'NSE Stock F&O', sublabel: 'RELIANCE · HDFCBANK · SBIN' },
  { id: 'MCX_COMMODITIES', label: 'MCX Commodities', sublabel: 'CRUDEOIL · GOLD · SILVER · NG' },
];

const PROVIDER_LABELS: Record<string, string> = {
  ANGEL_SMARTAPI_LIVE: 'Angel One SmartAPI',
  DHAN_LIVE: 'Dhan HQ API',
  KITE_CONNECT_LIVE: 'Kite Connect API',
  UPSTOX_LIVE: 'Upstox API',
  NSE_OPTION_CHAIN: 'NSE Option Chain',
  MCX_OPTION_CHAIN: 'MCX Option Chain',
  EOD_SNAPSHOT: 'Last Traded Session EOD',
  UNAVAILABLE: 'Unavailable',
};

function formatInr(val: number, signed = false): string {
  const num = Number(val || 0);
  const abs = Math.abs(num).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (signed) {
    if (num > 0) return `+₹${abs}`;
    if (num < 0) return `-₹${abs}`;
    return `₹${abs}`;
  }
  return `₹${abs}`;
}

export const HighVolumeOptionsPanel: React.FC<HighVolumeOptionsPanelProps> = ({
  compact = false,
  isAdmin = false,
  onTradeChanged,
  onNotify,
}) => {
  const [selectedSegment, setSelectedSegment] = useState<OptionChainSegment>('NSE_INDEX');
  const [dashboard, setDashboard] = useState<HighVolumeOptionsDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [executingSymbol, setExecutingSymbol] = useState<string | null>(null);
  const [closingId, setClosingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<PanelTab>('qualified');

  // Admin strategy rules draft state
  const [draftConfig, setDraftConfig] = useState<Partial<HighVolumeOptionsConfig>>({});
  const [savingConfig, setSavingConfig] = useState(false);

  // Admin Broker Market Data API priority draft state
  const [brokerProvider, setBrokerProvider] = useState<BrokerMarketDataProvider>('ANGEL_ONE');
  const [brokerEnabled, setBrokerEnabled] = useState<boolean>(true);
  const [brokerClientId, setBrokerClientId] = useState<string>('');
  const [brokerApiKey, setBrokerApiKey] = useState<string>('');
  const [brokerAccessToken, setBrokerAccessToken] = useState<string>('');
  const [savingBrokerData, setSavingBrokerData] = useState(false);

  const notify = useCallback(
    (tone: 'success' | 'error' | 'info', msg: string) => {
      if (onNotify) {
        onNotify(tone === 'error' ? 'error' : 'success', msg);
      } else if (tone === 'error') {
        setErrorMsg(msg);
      } else {
        setStatusBanner(msg);
      }
    },
    [onNotify]
  );

  const fetchDashboard = useCallback(
    async (forceRefresh = false, segmentOverride?: OptionChainSegment) => {
      const targetSegment = segmentOverride || selectedSegment;
      try {
        if (forceRefresh) {
          setRefreshing(true);
        }
        setErrorMsg(null);
        const endpoint = forceRefresh
          ? '/api/high-volume-options/refresh'
          : `/api/high-volume-options/dashboard?segment=${encodeURIComponent(targetSegment)}`;
        const res = await authFetch(endpoint, {
          method: forceRefresh ? 'POST' : 'GET',
          ...(forceRefresh
            ? {
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ segment: targetSegment }),
              }
            : {}),
        });
        const json = await safeJsonResponse(res);
        if (!res.ok || !json?.success) {
          throw new Error(json?.error || 'Failed to load High Volume Options data.');
        }
        const next = json.dashboard as HighVolumeOptionsDashboardData;
        setDashboard(next);
        setDraftConfig(next.config);
        if (next.brokerMarketData) {
          setBrokerProvider(next.brokerMarketData.provider);
          setBrokerEnabled(next.brokerMarketData.enabled);
        }
      } catch (err: any) {
        setErrorMsg(err?.message || 'Unable to load High Volume Options dashboard.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [selectedSegment]
  );

  useEffect(() => {
    void fetchDashboard(false, selectedSegment);
    const interval = setInterval(() => {
      void fetchDashboard(false, selectedSegment);
    }, 25_000);
    return () => clearInterval(interval);
  }, [fetchDashboard, selectedSegment]);

  const handleSegmentChange = (nextSegment: OptionChainSegment) => {
    if (nextSegment === selectedSegment) return;
    setSelectedSegment(nextSegment);
    setRefreshing(true);
    void fetchDashboard(false, nextSegment);
  };

  const handleExecuteSignal = async (signal: HighVolumeOptionSignal) => {
    const canPlaceOrder =
      signal.confirmed &&
      Boolean(dashboard?.liveDataAvailable) &&
      !dashboard?.isEodFallbackMode &&
      !signal.isEodSnapshot &&
      Boolean(dashboard?.marketSession?.isOpen);
    if (!canPlaceOrder) return;

    setExecutingSymbol(signal.symbol);
    setErrorMsg(null);
    setStatusBanner(null);
    try {
      const res = await authFetch('/api/high-volume-options/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: signal.symbol,
          segment: selectedSegment,
          lots: dashboard?.config.defaultLots || 1,
        }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Order execution blocked.');
      }
      setDashboard(json.dashboard);
      setActiveTab('positions');
      const pos = json.position as HighVolumeOptionPosition;
      notify(
        'success',
        `${signal.action.replace('_', ' ')} placed: ${pos.symbol} ${pos.strikePrice} ${pos.optionType} @ ₹${pos.entryPrice.toFixed(2)} (Active Trailing SL ₹${pos.activeTrailingSl.toFixed(2)})`
      );
      onTradeChanged?.();
    } catch (err: any) {
      notify('error', err?.message || 'Unable to place option order.');
    } finally {
      setExecutingSymbol(null);
    }
  };

  const handleClosePosition = async (position: HighVolumeOptionPosition) => {
    setClosingId(position.id);
    setErrorMsg(null);
    try {
      const res = await authFetch('/api/high-volume-options/close', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tradeId: position.id, segment: selectedSegment }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Failed to exit position.');
      }
      setDashboard(json.dashboard);
      notify('info', `Exited ${position.symbol} ${position.strikePrice} ${position.optionType}.`);
      onTradeChanged?.();
    } catch (err: any) {
      notify('error', err?.message || 'Unable to exit position.');
    } finally {
      setClosingId(null);
    }
  };

  const handleSaveAdminConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) return;
    setSavingConfig(true);
    setErrorMsg(null);
    try {
      const { executionMode: _ignoredMode, ...safeDraftConfig } = draftConfig;
      const res = await authFetch('/api/admin/high-volume-options/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...safeDraftConfig, segment: selectedSegment }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Failed to save configuration.');
      }
      setDashboard(json.dashboard);
      setDraftConfig(json.config);
      notify('success', 'High Volume Options settings updated.');
    } catch (err: any) {
      notify('error', err?.message || 'Unable to update settings.');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleSaveBrokerDataConfig = async (clearCredentials = false) => {
    if (!isAdmin) return;
    setSavingBrokerData(true);
    setErrorMsg(null);
    try {
      const res = await authFetch('/api/admin/market-data-provider', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: brokerProvider,
          enabled: brokerEnabled,
          ...(clearCredentials
            ? { clearCredentials: true }
            : {
                ...(brokerClientId.trim() ? { clientId: brokerClientId.trim() } : {}),
                ...(brokerApiKey.trim() ? { apiKey: brokerApiKey.trim() } : {}),
                ...(brokerAccessToken.trim() ? { accessToken: brokerAccessToken.trim() } : {}),
              }),
          segment: selectedSegment,
        }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Failed to save Broker Market Data API settings.');
      }
      setDashboard(json.dashboard);
      setBrokerClientId('');
      setBrokerApiKey('');
      setBrokerAccessToken('');
      notify(
        'success',
        clearCredentials
          ? 'Stored Broker Market Data credentials cleared.'
          : 'Broker Market Data API priority saved and option chain refreshed.'
      );
    } catch (err: any) {
      notify('error', err?.message || 'Unable to update Broker Market Data settings.');
    } finally {
      setSavingBrokerData(false);
    }
  };

  if (loading && !dashboard) {
    return (
      <div className="rounded-xl bg-[#0D1322] border border-slate-800/80 p-8 text-center">
        <div className="w-6 h-6 border-2 border-orange-500 border-t-transparent rounded-full animate-spin mx-auto mb-3" />
        <p className="text-xs text-slate-400">
          Connecting to Option Chain scanner...
        </p>
      </div>
    );
  }

  const qualifiedSignals = dashboard?.qualifiedSignals || [];
  const noTradeSignals = dashboard?.noTradeSignals || [];
  const openPositions = dashboard?.openPositions || [];
  const closedToday = dashboard?.closedToday || [];
  const liveAvailable = Boolean(dashboard?.liveDataAvailable);
  const isEodFallbackMode = Boolean(dashboard?.isEodFallbackMode);
  const marketSession = dashboard?.marketSession;
  const isMcxSegment = selectedSegment === 'MCX_COMMODITIES';
  const brokerMarketData = dashboard?.brokerMarketData;
  const activeProviderLabel =
    PROVIDER_LABELS[dashboard?.activeDataProvider || 'UNAVAILABLE'] || 'Unavailable';

  const slTiers = dashboard?.trailingSlTable || [
    { label: 'Below ₹10', points: 2 },
    { label: '₹10 – ₹30', points: 5 },
    { label: 'Above ₹30 – ₹100', points: 8 },
    { label: 'Above ₹100', points: 10 },
  ];

  const displayedQualified = compact ? qualifiedSignals.slice(0, 4) : qualifiedSignals;
  const scanButtonLabel = refreshing
    ? isMcxSegment
      ? 'Scanning MCX...'
      : 'Scanning NSE...'
    : isMcxSegment
    ? 'Scan MCX Chain'
    : 'Scan NSE Chain';

  return (
    <div className="space-y-4">
      {/* Header, Segment Selector & Live/EOD Status */}
      <div className="rounded-xl bg-[#0D1322] border border-slate-800/80 p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="font-display text-base sm:text-lg font-semibold text-white">
                High Volume Options &amp; Strike Trailing SL
              </h2>
              <TradingModeBadge mode={dashboard?.config.executionMode} compact />
            </div>
            <p className="text-xs text-slate-400">
              Enters only on strong strike-wise high volume, rising OI, option premium momentum, and underlying confirmation across NSE Indices, NSE Stock F&amp;O, and MCX Commodities.
            </p>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 text-[11px] text-slate-400">
              <a
                href={dashboard?.liveDataSourceUrl || 'https://www.nseindia.com/option-chain'}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-orange-400 hover:text-orange-300 font-medium"
              >
                <span>
                  Feed: {activeProviderLabel}
                </span>
                <ExternalLink size={11} strokeWidth={PB_ICON_STROKE} />
              </a>
              {marketSession && (
                <span className="text-slate-400">
                  {marketSession.sessionLabel} ({marketSession.marketHoursLabel})
                </span>
              )}
              <span className="font-mono text-slate-500">
                IST {dashboard?.istTime || '--:--:--'}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void fetchDashboard(true, selectedSegment)}
              disabled={refreshing}
              className="min-h-[36px] px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 border border-slate-700 text-xs font-medium text-white inline-flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <RefreshCw
                size={13}
                strokeWidth={PB_ICON_STROKE}
                className={refreshing ? 'animate-spin' : ''}
              />
              <span>{scanButtonLabel}</span>
            </button>
          </div>
        </div>

        {/* Segment Selector: NSE Index | NSE Stock F&O | MCX Commodities */}
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {SEGMENT_OPTIONS.map((seg) => {
            const active = selectedSegment === seg.id;
            return (
              <button
                key={seg.id}
                type="button"
                onClick={() => handleSegmentChange(seg.id)}
                className={`px-3.5 py-2 rounded-lg border text-left transition-colors cursor-pointer ${
                  active
                    ? 'bg-orange-500/15 border-orange-500/60 text-white'
                    : 'bg-[#080E1C] border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                }`}
              >
                <div className="text-xs font-semibold leading-tight">{seg.label}</div>
                <div className="text-[10px] text-slate-400 mt-0.5">{seg.sublabel}</div>
              </button>
            );
          })}
        </div>

        {/* 3-State Live / Market Closed (EOD) / Fail-Closed Notice */}
        <div
          className={`mt-4 rounded-lg border px-3.5 py-2.5 flex items-start gap-2.5 text-xs ${
            liveAvailable
              ? 'bg-emerald-500/5 border-emerald-500/25 text-emerald-200'
              : isEodFallbackMode
              ? 'bg-sky-500/10 border-sky-500/30 text-sky-200'
              : 'bg-amber-500/10 border-amber-500/30 text-amber-200'
          }`}
        >
          {liveAvailable ? (
            <ShieldCheck size={16} className="text-emerald-400 shrink-0 mt-0.5" />
          ) : isEodFallbackMode ? (
            <Clock size={16} className="text-sky-400 shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle size={16} className="text-amber-400 shrink-0 mt-0.5" />
          )}
          <div className="leading-relaxed">
            <span className="font-semibold">
              {liveAvailable
                ? 'Live Option Chain Active: '
                : isEodFallbackMode
                ? 'Market Closed (Showing Last Traded Session Data): '
                : 'Fail-Closed Protection Active: '}
            </span>
            <span>{dashboard?.liveDataStatusMessage}</span>
          </div>
        </div>

        {/* Strike Premium-Wise Trailing SL Rules Bar */}
        <div className="mt-4 pt-4 border-t border-slate-800/80">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Strike Premium-Wise Automatic Trailing Stop Loss (NSE &amp; MCX)
            </span>
            <span className="text-[11px] text-slate-400">
              Initial SL = Entry − Trail Pts · Trails from Highest Premium · Never Decreases · Auto-Exit on SL Touch
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {slTiers.map((tier) => (
              <div
                key={tier.label}
                className="rounded-lg bg-[#080E1C] border border-slate-800/90 px-3 py-2 flex items-center justify-between"
              >
                <span className="text-xs text-slate-300">{tier.label}</span>
                <span className="font-mono text-xs font-semibold text-orange-400 tabular-nums">
                  {tier.points} Pts
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* KPI Row */}
        {!compact && (
          <div className="mt-4 grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-lg bg-[#080E1C] border border-slate-800/90 px-3.5 py-2.5">
              <div className="text-[11px] text-slate-400">Confirmed Setups</div>
              <div className="mt-0.5 font-mono text-lg font-semibold text-white tabular-nums">
                {dashboard?.summary.qualifiedCount ?? 0}
                <span className="ml-2 text-[11px] font-normal text-slate-400">
                  {dashboard?.summary.buyCeCount ?? 0} CE · {dashboard?.summary.buyPeCount ?? 0} PE
                </span>
              </div>
            </div>
            <div className="rounded-lg bg-[#080E1C] border border-slate-800/90 px-3.5 py-2.5">
              <div className="text-[11px] text-slate-400">Active Positions</div>
              <div className="mt-0.5 font-mono text-lg font-semibold text-white tabular-nums">
                {dashboard?.summary.openPositionsCount ?? 0}
                <span className="ml-2 text-[11px] font-normal text-slate-400">
                  / {dashboard?.config.maxOpenPositions ?? 3} max
                </span>
              </div>
            </div>
            <div className="rounded-lg bg-[#080E1C] border border-slate-800/90 px-3.5 py-2.5">
              <div className="text-[11px] text-slate-400">No-Trade Filtered</div>
              <div className="mt-0.5 font-mono text-lg font-semibold text-slate-300 tabular-nums">
                {dashboard?.summary.noTradeCount ?? 0}
              </div>
            </div>
            <div className="rounded-lg bg-[#080E1C] border border-slate-800/90 px-3.5 py-2.5">
              <div className="text-[11px] text-slate-400">Today Net P&amp;L</div>
              <div
                className={`mt-0.5 font-mono text-lg font-semibold tabular-nums ${
                  (dashboard?.summary.liveNetPnl ?? 0) > 0
                    ? 'text-emerald-400'
                    : (dashboard?.summary.liveNetPnl ?? 0) < 0
                    ? 'text-rose-400'
                    : 'text-white'
                }`}
              >
                {formatInr(dashboard?.summary.liveNetPnl ?? 0, true)}
              </div>
            </div>
          </div>
        )}
      </div>

      {errorMsg && (
        <div className="rounded-lg bg-rose-500/10 border border-rose-500/30 px-3.5 py-2.5 text-xs text-rose-200 flex items-center gap-2">
          <XCircle size={15} className="text-rose-400 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {statusBanner && (
        <div className="rounded-lg bg-emerald-500/10 border border-emerald-500/30 px-3.5 py-2.5 text-xs text-emerald-200 flex items-center gap-2">
          <CheckCircle2 size={15} className="text-emerald-400 shrink-0" />
          <span>{statusBanner}</span>
        </div>
      )}

      {/* Navigation Tabs */}
      {!compact && (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-800/80 pb-2">
          <button
            type="button"
            onClick={() => setActiveTab('qualified')}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
              activeTab === 'qualified'
                ? 'bg-orange-500 text-slate-950 font-semibold'
                : 'text-slate-400 hover:text-white hover:bg-slate-800/70'
            }`}
          >
            <BarChart3 size={14} strokeWidth={PB_ICON_STROKE} />
            <span>Confirmed Setups ({qualifiedSignals.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('positions')}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
              activeTab === 'positions'
                ? 'bg-slate-800 text-white'
                : 'text-slate-400 hover:text-white hover:bg-slate-800/70'
            }`}
          >
            <Activity size={14} strokeWidth={PB_ICON_STROKE} />
            <span>Active Trailing SL ({openPositions.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('notrade')}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
              activeTab === 'notrade'
                ? 'bg-slate-800 text-white'
                : 'text-slate-400 hover:text-white hover:bg-slate-800/70'
            }`}
          >
            <AlertTriangle size={14} strokeWidth={PB_ICON_STROKE} />
            <span>No-Trade Filter ({noTradeSignals.length})</span>
          </button>
          {isAdmin && (
            <button
              type="button"
              onClick={() => setActiveTab('settings')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                activeTab === 'settings'
                  ? 'bg-slate-800 text-white'
                  : 'text-slate-400 hover:text-white hover:bg-slate-800/70'
              }`}
            >
              <Settings2 size={14} strokeWidth={PB_ICON_STROKE} />
              <span>Settings &amp; Rules</span>
            </button>
          )}
        </div>
      )}

      {/* TAB 1: QUALIFIED HIGH VOLUME SETUPS */}
      {(compact || activeTab === 'qualified') && (
        <section className="rounded-xl bg-[#0D1322] border border-slate-800/80 overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Strongest Qualified {isMcxSegment ? 'MCX Commodity' : 'NSE'} Option Strikes
              {isEodFallbackMode ? ' (EOD Test View)' : ''}
            </h3>
            <span className="text-[11px] text-slate-400">
              Auto-selected by Volume, OI &amp; Liquidity
            </span>
          </div>

          {displayedQualified.length === 0 ? (
            <div className="px-5 py-8 text-center">
              <p className="text-sm font-medium text-slate-200">
                No confirmed high-volume setup — No order placed.
              </p>
              <p className="mt-1 text-xs text-slate-400 max-w-lg mx-auto">
                {liveAvailable || isEodFallbackMode
                  ? `All scanned ${isMcxSegment ? 'MCX commodities' : 'NSE symbols'} are currently range-bound, conflicting, or below high-volume + rising OI thresholds.`
                  : `Waiting for live ${isMcxSegment ? 'MCX' : 'NSE'} Option Chain data. Orders remain disabled fail-closed.`}
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-800/80 text-[11px] font-semibold uppercase tracking-wider text-slate-400 bg-[#080E1C]/60">
                    <th className="px-4 py-2.5">Instrument / Strike</th>
                    <th className="px-3 py-2.5">Type</th>
                    <th className="px-3 py-2.5 text-right">Volume</th>
                    <th className="px-3 py-2.5 text-right">OI (Chg %)</th>
                    <th className="px-3 py-2.5 text-right">Underlying / Mom</th>
                    <th className="px-3 py-2.5 text-right">Entry Price</th>
                    <th className="px-3 py-2.5 text-right">Active Trailing SL</th>
                    <th className="px-4 py-2.5 text-right">Order</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 text-xs">
                  {displayedQualified.map((sig) => {
                    const isCe = sig.action === 'BUY_CE';
                    const isBusy = executingSymbol === sig.symbol;
                    const orderBlocked =
                      !liveAvailable ||
                      isEodFallbackMode ||
                      Boolean(sig.isEodSnapshot) ||
                      !marketSession?.isOpen;
                    return (
                      <tr key={sig.signalId} className="hover:bg-slate-800/30 transition-colors">
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-1.5 font-semibold text-white">
                            <span>{sig.symbol}</span>
                            <span className="font-mono text-orange-300">{sig.strikePrice}</span>
                            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700">
                              {sig.exchange || (isMcxSegment ? 'MCX' : 'NFO')}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-400 font-mono">
                            {sig.tradingsymbol} · Lot {sig.lotSize}
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          <span
                            className={`inline-flex items-center gap-1 font-semibold px-2 py-0.5 rounded border ${
                              isCe
                                ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                                : 'bg-rose-500/10 text-rose-300 border-rose-500/30'
                            }`}
                          >
                            {isCe ? <TrendingUp size={12} /> : <TrendingDown size={12} />}
                            {sig.optionType}
                          </span>
                        </td>
                        <td className="px-3 py-3 text-right font-mono tabular-nums">
                          <div className="text-white font-medium">
                            {sig.volume.toLocaleString('en-IN')}
                          </div>
                          <div className="text-[11px] text-emerald-400">
                            {sig.volumeSurgeRatio.toFixed(1)}x avg
                          </div>
                        </td>
                        <td className="px-3 py-3 text-right font-mono tabular-nums">
                          <div className="text-slate-200">
                            {sig.openInterest.toLocaleString('en-IN')}
                          </div>
                          <div className="text-[11px] text-emerald-400">
                            +{sig.oiChangePercent.toFixed(1)}% OI
                          </div>
                        </td>
                        <td className="px-3 py-3 text-right font-mono tabular-nums">
                          <div className={isCe ? 'text-emerald-300' : 'text-rose-300'}>
                            {sig.spotChangePercent > 0 ? '+' : ''}
                            {sig.spotChangePercent.toFixed(2)}% spot
                          </div>
                          <div className="text-[11px] text-slate-400">
                            +{sig.premiumChangePercent.toFixed(1)}% prem
                          </div>
                        </td>
                        <td className="px-3 py-3 text-right font-mono font-semibold text-white tabular-nums">
                          ₹{sig.entryPrice.toFixed(2)}
                        </td>
                        <td className="px-3 py-3 text-right font-mono tabular-nums">
                          <div className="font-semibold text-amber-300">
                            ₹{sig.initialStopLoss.toFixed(2)}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            Trail {sig.trailingSlPoints} pts ({sig.trailingSlTierLabel})
                          </div>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <button
                            type="button"
                            disabled={orderBlocked || isBusy}
                            title={
                              orderBlocked
                                ? 'Live order placement is disabled while market is closed or live data is unavailable'
                                : `Execute ${sig.action.replace('_', ' ')}`
                            }
                            onClick={() => void handleExecuteSignal(sig)}
                            className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1 transition-colors ${
                              orderBlocked
                                ? 'bg-slate-800 text-slate-400 border border-slate-700 cursor-not-allowed'
                                : isCe
                                ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 cursor-pointer disabled:opacity-40'
                                : 'bg-rose-500 hover:bg-rose-400 text-white cursor-pointer disabled:opacity-40'
                            }`}
                          >
                            <span>
                              {isBusy
                                ? 'Placing...'
                                : orderBlocked
                                ? isEodFallbackMode
                                  ? 'Market Closed'
                                  : 'Blocked'
                                : sig.action.replace('_', ' ')}
                            </span>
                            {!orderBlocked && <ArrowUpRight size={13} />}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* TAB 2: ACTIVE POSITIONS & AUTOMATIC TRAILING SL MONITOR */}
      {!compact && activeTab === 'positions' && (
        <div className="space-y-4">
          <section className="rounded-xl bg-[#0D1322] border border-slate-800/80 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-800/80 flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Open Positions — Automatic Upward-Only Trailing SL
              </h3>
              <span className="text-[11px] text-slate-400">
                SL never decreases · Exits automatically on SL touch
              </span>
            </div>

            {openPositions.length === 0 ? (
              <div className="px-5 py-8 text-center text-xs text-slate-400">
                No active High Volume Options positions right now.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-800/80 text-[11px] font-semibold uppercase tracking-wider text-slate-400 bg-[#080E1C]/60">
                      <th className="px-4 py-2.5">Instrument / Strike</th>
                      <th className="px-3 py-2.5">CE / PE</th>
                      <th className="px-3 py-2.5 text-right">Volume / OI</th>
                      <th className="px-3 py-2.5 text-right">Entry</th>
                      <th className="px-3 py-2.5 text-right">LTP / High</th>
                      <th className="px-3 py-2.5 text-right">Active Trailing SL</th>
                      <th className="px-3 py-2.5 text-right">Net P&amp;L</th>
                      <th className="px-4 py-2.5 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70 text-xs">
                    {openPositions.map((pos) => (
                      <tr key={pos.id} className="hover:bg-slate-800/30">
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-1.5 font-semibold text-white">
                            <span>{pos.symbol}</span>
                            <span className="font-mono text-orange-300">{pos.strikePrice}</span>
                            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700">
                              {pos.exchange}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-400 font-mono">
                            Qty {pos.quantity} ({pos.lots} lot) · {pos.executionMode}
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          <span
                            className={`font-semibold px-2 py-0.5 rounded border ${
                              pos.optionType === 'CE'
                                ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                                : 'bg-rose-500/10 text-rose-300 border-rose-500/30'
                            }`}
                          >
                            {pos.optionType}
                          </span>
                        </td>
                        <td className="px-3 py-3 text-right font-mono tabular-nums">
                          <div className="text-slate-200">
                            {pos.volumeAtEntry.toLocaleString('en-IN')}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            OI {pos.oiAtEntry.toLocaleString('en-IN')}
                          </div>
                        </td>
                        <td className="px-3 py-3 text-right font-mono text-white tabular-nums">
                          ₹{pos.entryPrice.toFixed(2)}
                        </td>
                        <td className="px-3 py-3 text-right font-mono tabular-nums">
                          <div className="text-white font-semibold">
                            ₹{pos.currentPremium.toFixed(2)}
                          </div>
                          <div className="text-[11px] text-emerald-400">
                            High ₹{pos.highestPremium.toFixed(2)}
                          </div>
                        </td>
                        <td className="px-3 py-3 text-right font-mono tabular-nums">
                          <div className="font-semibold text-amber-300">
                            ₹{pos.activeTrailingSl.toFixed(2)}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            −{pos.trailingSlPoints} pts · Raised {pos.slRaisedCount}x
                          </div>
                        </td>
                        <td
                          className={`px-3 py-3 text-right font-mono font-semibold tabular-nums ${
                            pos.netPnl > 0
                              ? 'text-emerald-400'
                              : pos.netPnl < 0
                              ? 'text-rose-400'
                              : 'text-slate-200'
                          }`}
                        >
                          {formatInr(pos.netPnl, true)}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <button
                            type="button"
                            disabled={closingId === pos.id}
                            onClick={() => void handleClosePosition(pos)}
                            className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-rose-600 text-slate-200 hover:text-white border border-slate-700 text-xs font-medium cursor-pointer transition-colors disabled:opacity-40"
                          >
                            {closingId === pos.id ? 'Exiting...' : 'Exit'}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {closedToday.length > 0 && (
            <section className="rounded-xl bg-[#0D1322] border border-slate-800/80 overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-800/80">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                  Closed Today ({closedToday.length})
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-800/80 text-[11px] uppercase tracking-wider text-slate-400 bg-[#080E1C]/60">
                      <th className="px-4 py-2">Contract</th>
                      <th className="px-3 py-2 text-right">Entry</th>
                      <th className="px-3 py-2 text-right">High</th>
                      <th className="px-3 py-2 text-right">Exit / Final SL</th>
                      <th className="px-3 py-2 text-right">Net P&amp;L</th>
                      <th className="px-4 py-2">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {closedToday.map((pos) => (
                      <tr key={pos.id}>
                        <td className="px-4 py-2.5 font-medium text-white">
                          {pos.symbol} {pos.strikePrice} {pos.optionType}
                          <span className="ml-1.5 text-[10px] font-mono text-slate-400">
                            ({pos.exchange})
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-300">
                          ₹{pos.entryPrice.toFixed(2)}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-300">
                          ₹{pos.highestPremium.toFixed(2)}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-200">
                          ₹{(pos.exitPrice ?? pos.currentPremium).toFixed(2)} / SL ₹
                          {pos.activeTrailingSl.toFixed(2)}
                        </td>
                        <td
                          className={`px-3 py-2.5 text-right font-mono font-semibold tabular-nums ${
                            pos.netPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {formatInr(pos.netPnl, true)}
                        </td>
                        <td className="px-4 py-2.5 text-slate-400">
                          {pos.status.replace(/_/g, ' ')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      )}

      {/* TAB 3: UNCONFIRMED / NO TRADE REJECTIONS */}
      {!compact && activeTab === 'notrade' && (
        <section className="rounded-xl bg-[#0D1322] border border-slate-800/80 overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-800/80 flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Filtered Out — No Signal = No Trade
            </h3>
            <span className="text-[11px] text-slate-400">
              Range-bound, conflicting, or unconfirmed symbols
            </span>
          </div>
          <div className="divide-y divide-slate-800/70">
            {noTradeSignals.map((sig) => (
              <div
                key={sig.signalId}
                className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
              >
                <div>
                  <span className="font-semibold text-white">{sig.symbol}</span>
                  <span className="ml-1.5 text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-slate-400">
                    {sig.exchange || (isMcxSegment ? 'MCX' : 'NFO')}
                  </span>
                  {sig.strikePrice && sig.optionType && (
                    <span className="ml-2 font-mono text-slate-400">
                      {sig.strikePrice} {sig.optionType}
                    </span>
                  )}
                  <span className="ml-2 text-[11px] text-slate-500">
                    Spot: {sig.spotDirection.replace('_', ' ')} ({sig.spotChangePercent > 0 ? '+' : ''}
                    {sig.spotChangePercent.toFixed(2)}%)
                  </span>
                </div>
                <div className="text-slate-400 sm:text-right max-w-xl">
                  {sig.rejectionReasons[0] || 'Conditions not confirmed — No order.'}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* TAB 4: SETTINGS & ADMIN RULES */}
      {isAdmin && activeTab === 'settings' && (
        <div className="space-y-4">
          {/* Broker Market Data API Priority Card */}
          <div className="rounded-xl bg-[#0D1322] border border-slate-800/80 p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-800/80 pb-3">
              <div className="flex items-start gap-2.5">
                <Database size={16} className="text-orange-400 mt-0.5 shrink-0" />
                <div>
                  <h3 className="text-sm font-semibold text-white">
                    Broker Market Data API Priority (NSE NFO &amp; MCX)
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Route live option chain requests through your configured Broker API first to avoid exchange firewall blocks. Falls back to official NSE / MCX cookie sessions only when broker credentials are inactive.
                  </p>
                </div>
              </div>
              <span
                className={`text-[11px] font-semibold px-2.5 py-1 rounded border ${
                  brokerMarketData?.angelSessionActive || brokerMarketData?.hasAccessToken
                    ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                    : 'bg-slate-800 text-slate-300 border-slate-700'
                }`}
              >
                {brokerMarketData?.angelSessionActive
                  ? 'Angel One Session Connected'
                  : brokerMarketData?.hasAccessToken
                  ? 'Broker Token Saved'
                  : 'Public Fallback Mode'}
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <label className="space-y-1.5">
                <span className="text-slate-300 font-medium block">Primary Market Data Provider</span>
                <select
                  value={brokerProvider}
                  onChange={(e) => setBrokerProvider(e.target.value as BrokerMarketDataProvider)}
                  className="w-full rounded-lg bg-[#080E1C] border border-slate-700 px-3 py-2 text-white"
                >
                  <option value="ANGEL_ONE">Angel One SmartAPI (NFO + MCX Primary)</option>
                  <option value="DHAN">Dhan HQ Market Data API</option>
                  <option value="KITE_CONNECT">Kite Connect (Zerodha) API</option>
                  <option value="UPSTOX">Upstox Market Data API</option>
                  <option value="PUBLIC_ONLY">Public Exchange Feeds Only (NSE / MCX)</option>
                </select>
              </label>

              <div className="flex items-end pb-1">
                <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={brokerEnabled}
                    onChange={(e) => setBrokerEnabled(e.target.checked)}
                    className="rounded border-slate-700 bg-[#080E1C]"
                  />
                  <span>Prioritize Broker Market Data API before public NSE / MCX endpoints</span>
                </label>
              </div>
            </div>

            {brokerProvider === 'ANGEL_ONE' && (
              <div className="rounded-lg bg-[#080E1C] border border-slate-800 px-3.5 py-2.5 text-xs text-slate-300">
                Uses your active Angel One SmartAPI broker connection automatically for both{' '}
                <span className="font-semibold text-white">NFO</span> (NSE Index &amp; Stock F&amp;O) and{' '}
                <span className="font-semibold text-white">MCX</span> (Commodities) live quotes. No duplicate credentials needed.
              </div>
            )}

            {(brokerProvider === 'DHAN' ||
              brokerProvider === 'KITE_CONNECT' ||
              brokerProvider === 'UPSTOX') && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                {brokerProvider === 'DHAN' && (
                  <label className="space-y-1.5">
                    <span className="text-slate-300 font-medium block">
                      Dhan Client ID{' '}
                      {brokerMarketData?.clientIdMasked && (
                        <span className="text-emerald-400 font-mono text-[10px]">
                          (Saved: {brokerMarketData.clientIdMasked})
                        </span>
                      )}
                    </span>
                    <input
                      type="text"
                      value={brokerClientId}
                      onChange={(e) => setBrokerClientId(e.target.value)}
                      placeholder="Enter Client ID to update"
                      className="w-full rounded-lg bg-[#080E1C] border border-slate-700 px-3 py-2 font-mono text-white"
                    />
                  </label>
                )}

                {brokerProvider === 'KITE_CONNECT' && (
                  <label className="space-y-1.5">
                    <span className="text-slate-300 font-medium block">
                      Kite API Key{' '}
                      {brokerMarketData?.apiKeyMasked && (
                        <span className="text-emerald-400 font-mono text-[10px]">
                          (Saved: {brokerMarketData.apiKeyMasked})
                        </span>
                      )}
                    </span>
                    <input
                      type="password"
                      value={brokerApiKey}
                      onChange={(e) => setBrokerApiKey(e.target.value)}
                      placeholder="Enter API Key to update"
                      className="w-full rounded-lg bg-[#080E1C] border border-slate-700 px-3 py-2 font-mono text-white"
                    />
                  </label>
                )}

                <label className="space-y-1.5 sm:col-span-2">
                  <span className="text-slate-300 font-medium block">
                    Access Token{' '}
                    {brokerMarketData?.hasAccessToken && (
                      <span className="text-emerald-400 font-mono text-[10px]">
                        (Encrypted token stored)
                      </span>
                    )}
                  </span>
                  <input
                    type="password"
                    value={brokerAccessToken}
                    onChange={(e) => setBrokerAccessToken(e.target.value)}
                    placeholder="Enter fresh session access token (stored encrypted)"
                    className="w-full rounded-lg bg-[#080E1C] border border-slate-700 px-3 py-2 font-mono text-white"
                  />
                </label>
              </div>
            )}

            {brokerMarketData?.priorityOrder && brokerMarketData.priorityOrder.length > 0 && (
              <div className="rounded-lg bg-[#080E1C] border border-slate-800/90 px-3.5 py-2.5 text-[11px] text-slate-400">
                <span className="font-semibold text-slate-300">Active Data Routing Order: </span>
                <span>{brokerMarketData.priorityOrder.join(' → ')}</span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-800/80">
              {brokerMarketData?.hasAccessToken && (
                <button
                  type="button"
                  disabled={savingBrokerData}
                  onClick={() => void handleSaveBrokerDataConfig(true)}
                  className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-rose-600/80 text-slate-200 hover:text-white border border-slate-700 text-xs font-medium cursor-pointer transition-colors disabled:opacity-50"
                >
                  Clear Stored Credentials
                </button>
              )}
              <button
                type="button"
                disabled={savingBrokerData}
                onClick={() => void handleSaveBrokerDataConfig(false)}
                className="px-4 py-2 rounded-lg bg-orange-500 hover:bg-orange-400 disabled:opacity-50 text-slate-950 text-xs font-semibold cursor-pointer transition-colors"
              >
                {savingBrokerData ? 'Saving...' : 'Save Market Data Priority'}
              </button>
            </div>
          </div>

          {/* Existing High Volume Options Filter & Execution Rules Form */}
          <form
            onSubmit={handleSaveAdminConfig}
            className="rounded-xl bg-[#0D1322] border border-slate-800/80 p-5 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-800/80 pb-3">
              <div>
                <h3 className="text-sm font-semibold text-white">
                  High Volume Options Filter &amp; Execution Rules
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Orders execute via Angel One SmartAPI only during live market hours when live data is verified and all volume/OI/spot conditions confirm.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
              <label className="space-y-1.5">
                <span className="text-slate-300 font-medium block">Min Volume Surge Ratio (x)</span>
                <input
                  type="number"
                  step="0.1"
                  min="1.1"
                  max="20"
                  value={draftConfig.minVolumeSurgeRatio ?? 1.8}
                  onChange={(e) =>
                    setDraftConfig((prev) => ({
                      ...prev,
                      minVolumeSurgeRatio: Number(e.target.value),
                    }))
                  }
                  className="w-full rounded-lg bg-[#080E1C] border border-slate-700 px-3 py-2 font-mono text-white"
                />
              </label>

              <label className="space-y-1.5">
                <span className="text-slate-300 font-medium block">Min Strike Volume Contracts</span>
                <input
                  type="number"
                  min="100"
                  max="1000000"
                  step="100"
                  value={draftConfig.minVolumeContracts ?? 2000}
                  onChange={(e) =>
                    setDraftConfig((prev) => ({
                      ...prev,
                      minVolumeContracts: Number(e.target.value),
                    }))
                  }
                  className="w-full rounded-lg bg-[#080E1C] border border-slate-700 px-3 py-2 font-mono text-white"
                />
              </label>

              <label className="space-y-1.5">
                <span className="text-slate-300 font-medium block">Min OI Change (%)</span>
                <input
                  type="number"
                  step="0.5"
                  min="0.5"
                  max="100"
                  value={draftConfig.minOiChangePercent ?? 3.0}
                  onChange={(e) =>
                    setDraftConfig((prev) => ({
                      ...prev,
                      minOiChangePercent: Number(e.target.value),
                    }))
                  }
                  className="w-full rounded-lg bg-[#080E1C] border border-slate-700 px-3 py-2 font-mono text-white"
                />
              </label>

              <label className="space-y-1.5">
                <span className="text-slate-300 font-medium block">Min Spot Move (%)</span>
                <input
                  type="number"
                  step="0.05"
                  min="0.05"
                  max="5"
                  value={draftConfig.minSpotMovePercent ?? 0.15}
                  onChange={(e) =>
                    setDraftConfig((prev) => ({
                      ...prev,
                      minSpotMovePercent: Number(e.target.value),
                    }))
                  }
                  className="w-full rounded-lg bg-[#080E1C] border border-slate-700 px-3 py-2 font-mono text-white"
                />
              </label>

              <label className="space-y-1.5">
                <span className="text-slate-300 font-medium block">Default Lots Per Trade</span>
                <input
                  type="number"
                  min="1"
                  max="25"
                  value={draftConfig.defaultLots ?? 1}
                  onChange={(e) =>
                    setDraftConfig((prev) => ({
                      ...prev,
                      defaultLots: Number(e.target.value),
                    }))
                  }
                  className="w-full rounded-lg bg-[#080E1C] border border-slate-700 px-3 py-2 font-mono text-white"
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-800/80">
              <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(draftConfig.enabled)}
                  onChange={(e) =>
                    setDraftConfig((prev) => ({ ...prev, enabled: e.target.checked }))
                  }
                  className="rounded border-slate-700 bg-[#080E1C]"
                />
                <span>Enable High Volume Options Module</span>
              </label>

              <button
                type="submit"
                disabled={savingConfig}
                className="px-4 py-2 rounded-lg bg-orange-500 hover:bg-orange-400 disabled:opacity-50 text-slate-950 text-xs font-semibold cursor-pointer transition-colors"
              >
                {savingConfig ? 'Saving...' : 'Save High Volume Rules'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

export default HighVolumeOptionsPanel;
