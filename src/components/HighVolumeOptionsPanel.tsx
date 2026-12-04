import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  BarChart3,
  CheckCircle2,
  ExternalLink,
  RefreshCw,
  Settings2,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
  XCircle,
} from 'lucide-react';
import type {
  HighVolumeOptionPosition,
  HighVolumeOptionSignal,
  HighVolumeOptionsConfig,
  HighVolumeOptionsDashboardData,
} from '../types/scanner';
import { authFetch, safeJsonResponse } from '../utils/authClient';
import { PB_ICON_STROKE } from './ui/PremiumIcon';

interface HighVolumeOptionsPanelProps {
  compact?: boolean;
  isAdmin?: boolean;
  onTradeChanged?: () => void;
  onNotify?: (tone: 'success' | 'error', message: string) => void;
}

type PanelTab = 'qualified' | 'positions' | 'notrade' | 'settings';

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
  const [dashboard, setDashboard] = useState<HighVolumeOptionsDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [executingSymbol, setExecutingSymbol] = useState<string | null>(null);
  const [closingId, setClosingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<PanelTab>('qualified');

  // Admin config draft state
  const [draftConfig, setDraftConfig] = useState<Partial<HighVolumeOptionsConfig>>({});
  const [savingConfig, setSavingConfig] = useState(false);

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

  const fetchDashboard = useCallback(async (forceRefresh = false) => {
    try {
      if (forceRefresh) {
        setRefreshing(true);
      }
      setErrorMsg(null);
      const endpoint = forceRefresh
        ? '/api/high-volume-options/refresh'
        : '/api/high-volume-options/dashboard';
      const res = await authFetch(endpoint, {
        method: forceRefresh ? 'POST' : 'GET',
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Failed to load High Volume Options data.');
      }
      const next = json.dashboard as HighVolumeOptionsDashboardData;
      setDashboard(next);
      setDraftConfig(next.config);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to load High Volume Options dashboard.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void fetchDashboard(false);
    const interval = setInterval(() => {
      void fetchDashboard(false);
    }, 25_000);
    return () => clearInterval(interval);
  }, [fetchDashboard]);

  const handleExecuteSignal = async (signal: HighVolumeOptionSignal) => {
    if (!signal.confirmed || !dashboard?.liveDataAvailable) return;
    setExecutingSymbol(signal.symbol);
    setErrorMsg(null);
    setStatusBanner(null);
    try {
      const res = await authFetch('/api/high-volume-options/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: signal.symbol,
          lots: dashboard.config.defaultLots || 1,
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
        body: JSON.stringify({ tradeId: position.id }),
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
      const res = await authFetch('/api/admin/high-volume-options/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(draftConfig),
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

  if (loading && !dashboard) {
    return (
      <div className="rounded-xl bg-[#0D1322] border border-slate-800/80 p-8 text-center">
        <div className="w-6 h-6 border-2 border-orange-500 border-t-transparent rounded-full animate-spin mx-auto mb-3" />
        <p className="text-xs text-slate-400">
          Connecting to live NSE Option Chain scanner...
        </p>
      </div>
    );
  }

  const qualifiedSignals = dashboard?.qualifiedSignals || [];
  const noTradeSignals = dashboard?.noTradeSignals || [];
  const openPositions = dashboard?.openPositions || [];
  const closedToday = dashboard?.closedToday || [];
  const liveAvailable = Boolean(dashboard?.liveDataAvailable);
  const slTiers = dashboard?.trailingSlTable || [
    { label: 'Below ₹10', points: 2 },
    { label: '₹10 – ₹30', points: 5 },
    { label: 'Above ₹30 – ₹100', points: 8 },
    { label: 'Above ₹100', points: 10 },
  ];

  const displayedQualified = compact ? qualifiedSignals.slice(0, 4) : qualifiedSignals;

  return (
    <div className="space-y-4">
      {/* Header & Live NSE Source Status */}
      <div className="rounded-xl bg-[#0D1322] border border-slate-800/80 p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="font-display text-base sm:text-lg font-semibold text-white">
                High Volume Options &amp; Strike Trailing SL
              </h2>
              <span
                className={`text-[11px] font-semibold px-2 py-0.5 rounded border ${
                  dashboard?.config.executionMode === 'LIVE'
                    ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                    : 'bg-slate-800 text-slate-300 border-slate-700'
                }`}
              >
                {dashboard?.config.executionMode === 'LIVE' ? 'ANGEL ONE LIVE' : 'PAPER MODE'}
              </span>
            </div>
            <p className="text-xs text-slate-400">
              Enters only on strong strike-wise high volume, rising OI, option premium momentum, and spot confirmation. No confirmed setup = No order.
            </p>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 text-[11px] text-slate-400">
              <a
                href="https://www.nseindia.in/option-chain"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-orange-400 hover:text-orange-300 font-medium"
              >
                <span>Live Data Source: nseindia.in/option-chain</span>
                <ExternalLink size={11} strokeWidth={PB_ICON_STROKE} />
              </a>
              <span className="font-mono text-slate-500">
                IST {dashboard?.istTime || '--:--:--'}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void fetchDashboard(true)}
              disabled={refreshing}
              className="min-h-[36px] px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 border border-slate-700 text-xs font-medium text-white inline-flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <RefreshCw
                size={13}
                strokeWidth={PB_ICON_STROKE}
                className={refreshing ? 'animate-spin' : ''}
              />
              <span>{refreshing ? 'Scanning...' : 'Scan NSE Chain'}</span>
            </button>
          </div>
        </div>

        {/* Fail-closed Live Data Notice */}
        <div
          className={`mt-4 rounded-lg border px-3.5 py-2.5 flex items-start gap-2.5 text-xs ${
            liveAvailable
              ? 'bg-emerald-500/5 border-emerald-500/25 text-emerald-200'
              : 'bg-amber-500/10 border-amber-500/30 text-amber-200'
          }`}
        >
          {liveAvailable ? (
            <ShieldCheck size={16} className="text-emerald-400 shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle size={16} className="text-amber-400 shrink-0 mt-0.5" />
          )}
          <div className="leading-relaxed">
            <span className="font-semibold">
              {liveAvailable ? 'Live Option Chain Active: ' : 'Fail-Closed Protection Active: '}
            </span>
            <span>{dashboard?.liveDataStatusMessage}</span>
          </div>
        </div>

        {/* Strike Premium-Wise Trailing SL Rules Bar */}
        <div className="mt-4 pt-4 border-t border-slate-800/80">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Strike Premium-Wise Automatic Trailing Stop Loss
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
              <span>Admin Rules</span>
            </button>
          )}
        </div>
      )}

      {/* TAB 1: QUALIFIED HIGH VOLUME SETUPS */}
      {(compact || activeTab === 'qualified') && (
        <section className="rounded-xl bg-[#0D1322] border border-slate-800/80 overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-800/80 flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Strongest Qualified Option Strikes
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
                {liveAvailable
                  ? 'All scanned stocks are currently range-bound, conflicting, or below high-volume + rising OI thresholds.'
                  : 'Waiting for live NSE Option Chain data (https://www.nseindia.in/option-chain). Orders remain disabled fail-closed.'}
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-800/80 text-[11px] font-semibold uppercase tracking-wider text-slate-400 bg-[#080E1C]/60">
                    <th className="px-4 py-2.5">Stock / Strike</th>
                    <th className="px-3 py-2.5">Type</th>
                    <th className="px-3 py-2.5 text-right">Volume</th>
                    <th className="px-3 py-2.5 text-right">OI (Chg %)</th>
                    <th className="px-3 py-2.5 text-right">Spot / Mom</th>
                    <th className="px-3 py-2.5 text-right">Entry Price</th>
                    <th className="px-3 py-2.5 text-right">Active Trailing SL</th>
                    <th className="px-4 py-2.5 text-right">Order</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 text-xs">
                  {displayedQualified.map((sig) => {
                    const isCe = sig.action === 'BUY_CE';
                    const isBusy = executingSymbol === sig.symbol;
                    return (
                      <tr key={sig.signalId} className="hover:bg-slate-800/30 transition-colors">
                        <td className="px-4 py-3">
                          <div className="font-semibold text-white">
                            {sig.symbol}{' '}
                            <span className="font-mono text-orange-300">{sig.strikePrice}</span>
                          </div>
                          <div className="text-[11px] text-slate-400 font-mono">
                            {sig.tradingsymbol}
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
                            disabled={!liveAvailable || isBusy}
                            onClick={() => void handleExecuteSignal(sig)}
                            className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-40 transition-colors ${
                              isCe
                                ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'
                                : 'bg-rose-500 hover:bg-rose-400 text-white'
                            }`}
                          >
                            <span>{isBusy ? 'Placing...' : sig.action.replace('_', ' ')}</span>
                            <ArrowUpRight size={13} />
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
                      <th className="px-4 py-2.5">Stock / Strike</th>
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
                          <div className="font-semibold text-white">
                            {pos.symbol}{' '}
                            <span className="font-mono text-orange-300">{pos.strikePrice}</span>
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
                        <td className="px-4 py-2.5 text-slate-400">{pos.status.replace(/_/g, ' ')}</td>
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

      {/* TAB 4: ADMIN CONFIG */}
      {isAdmin && activeTab === 'settings' && (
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
                Orders execute via Angel One SmartAPI only when live data is verified and all volume/OI/spot conditions confirm.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
            <label className="space-y-1.5">
              <span className="text-slate-300 font-medium block">Execution Mode</span>
              <select
                value={draftConfig.executionMode || 'PAPER_TRADING'}
                onChange={(e) =>
                  setDraftConfig((prev) => ({
                    ...prev,
                    executionMode: e.target.value as 'PAPER_TRADING' | 'LIVE',
                  }))
                }
                className="w-full rounded-lg bg-[#080E1C] border border-slate-700 px-3 py-2 text-white"
              >
                <option value="PAPER_TRADING">PAPER_TRADING (Safe Verification)</option>
                <option value="LIVE">LIVE (Angel One SmartAPI)</option>
              </select>
            </label>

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
      )}
    </div>
  );
};

export default HighVolumeOptionsPanel;
