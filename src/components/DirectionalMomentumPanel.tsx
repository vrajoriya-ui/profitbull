import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Compass,
  Play,
  RefreshCw,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
  XCircle,
} from 'lucide-react';
import type {
  DirectionalMomentumConfig,
  DirectionalMomentumDashboardData,
  DirectionalMomentumSignal,
} from '../types/scanner';
import { authFetch, safeJsonResponse } from '../utils/authClient';

interface DirectionalMomentumPanelProps {
  isAdmin?: boolean;
  onNotify?: (type: 'success' | 'error', text: string) => void;
}

function fmtInr(n: number, signed = false): string {
  const num = Number(n || 0);
  const abs = Math.abs(num).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (signed) {
    if (num > 0) return `+₹${abs}`;
    if (num < 0) return `-₹${abs}`;
  }
  return `₹${abs}`;
}

export const DirectionalMomentumPanel: React.FC<DirectionalMomentumPanelProps> = ({
  isAdmin = false,
  onNotify,
}) => {
  const [dashboard, setDashboard] = useState<DirectionalMomentumDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [executingSymbol, setExecutingSymbol] = useState<string | null>(null);
  const [closingId, setClosingId] = useState<string | null>(null);
  const [savingConfig, setSavingConfig] = useState(false);
  const [filterTab, setFilterTab] = useState<'ALL' | 'INDEX' | 'FO_STOCK' | 'NO_TRADE'>('ALL');
  const [expandedSymbol, setExpandedSymbol] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadDashboard = useCallback(async (force = false, silent = false) => {
    if (!silent) {
      if (force) setRefreshing(true);
      else setLoading(true);
    }
    setErrorMsg(null);
    try {
      const url = force
        ? '/api/directional-momentum/refresh'
        : '/api/directional-momentum/dashboard';
      const res = await authFetch(url, force ? { method: 'POST' } : undefined);
      const data = await safeJsonResponse(res);
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || 'Failed to load Strict Directional Momentum scanner.');
      }
      setDashboard(data.dashboard as DirectionalMomentumDashboardData);
    } catch (err: any) {
      const msg = err?.message || 'Unable to load Directional Momentum data.';
      setErrorMsg(msg);
      if (!silent) onNotify?.('error', msg);
    } finally {
      if (!silent) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [onNotify]);

  useEffect(() => {
    void loadDashboard(false, false);
    const timer = setInterval(() => {
      void loadDashboard(false, true);
    }, 15_000);
    return () => clearInterval(timer);
  }, [loadDashboard]);

  const handleExecute = async (sig: DirectionalMomentumSignal) => {
    if (!sig.qualified || sig.action === 'NO_TRADE') return;
    setExecutingSymbol(sig.symbol);
    try {
      const res = await authFetch('/api/directional-momentum/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol: sig.symbol }),
      });
      const data = await safeJsonResponse(res);
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || 'Order blocked by strategy rules.');
      }
      setDashboard(data.dashboard as DirectionalMomentumDashboardData);
      onNotify?.(
        'success',
        `${sig.action} executed for ${sig.selectedStrike?.tradingsymbol || sig.symbol} (${data.position?.executionMode}).`
      );
    } catch (err: any) {
      onNotify?.('error', err?.message || 'Unable to execute order.');
    } finally {
      setExecutingSymbol(null);
    }
  };

  const handleClosePosition = async (tradeId: string, tradingsymbol: string) => {
    setClosingId(tradeId);
    try {
      const res = await authFetch('/api/directional-momentum/close', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tradeId }),
      });
      const data = await safeJsonResponse(res);
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || 'Failed to exit position.');
      }
      setDashboard(data.dashboard as DirectionalMomentumDashboardData);
      onNotify?.('success', `Closed ${tradingsymbol}.`);
    } catch (err: any) {
      onNotify?.('error', err?.message || 'Failed to exit position.');
    } finally {
      setClosingId(null);
    }
  };

  const handleUpdateConfig = async (
    patch: Partial<DirectionalMomentumConfig> & { markPaperVerified?: boolean },
    successText: string
  ) => {
    setSavingConfig(true);
    try {
      const res = await authFetch('/api/admin/directional-momentum/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await safeJsonResponse(res);
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || 'Failed to update strategy settings.');
      }
      setDashboard(data.dashboard as DirectionalMomentumDashboardData);
      onNotify?.('success', successText);
    } catch (err: any) {
      onNotify?.('error', err?.message || 'Unable to update settings.');
    } finally {
      setSavingConfig(false);
    }
  };

  const filteredWatchlist = useMemo(() => {
    if (!dashboard) return [];
    const combined = [...dashboard.qualifiedSignals, ...dashboard.noTradeSignals];
    if (filterTab === 'INDEX') return combined.filter((s) => s.instrumentGroup === 'INDEX');
    if (filterTab === 'FO_STOCK') return combined.filter((s) => s.instrumentGroup === 'FO_STOCK');
    if (filterTab === 'NO_TRADE') return dashboard.noTradeSignals;
    return combined;
  }, [dashboard, filterTab]);

  if (loading && !dashboard) {
    return (
      <div className="flex items-center justify-center gap-2 py-14 text-xs text-slate-400">
        <RefreshCw size={15} className="animate-spin text-emerald-400" />
        <span>Scanning 1m &amp; 5m candles, VWAP, EMA 9/21, RSI &amp; option chains...</span>
      </div>
    );
  }

  if (!dashboard) {
    return (
      <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-5 text-xs text-rose-200 flex items-center justify-between gap-3">
        <span>{errorMsg || 'Directional Momentum Scanner unavailable.'}</span>
        <button
          type="button"
          onClick={() => void loadDashboard(true, false)}
          className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-white font-semibold cursor-pointer whitespace-nowrap"
        >
          Retry Scan
        </button>
      </div>
    );
  }

  const { config, paperMetrics, summary } = dashboard;

  return (
    <div className="space-y-5 pb-fade-in">
      {/* Header Row */}
      <div className="rounded-xl border border-slate-800/90 bg-[#0B1221] p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <Compass size={18} className="text-emerald-400 shrink-0" />
            <h2 className="text-base font-bold text-white tracking-tight">
              Strict Directional Momentum Strategy
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
            <span>NIFTY · BANKNIFTY · SENSEX · F&amp;O Stocks</span>
            <span aria-hidden="true">·</span>
            <span>1m &amp; 5m VWAP + EMA 9/21 + HH/HL &amp; LH/LL + RSI(14)</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono text-slate-300">
              Mode: {config.executionMode === 'LIVE' ? 'LIVE' : 'PAPER TRADING'}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono">{dashboard.istTime}</span>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void loadDashboard(true, false)}
            className="min-h-[38px] px-4 py-2 rounded-lg border border-slate-700 bg-[#0F182B] hover:bg-slate-800 text-xs font-semibold text-white inline-flex items-center gap-2 whitespace-nowrap cursor-pointer disabled:opacity-50 transition-colors"
          >
            <RefreshCw size={14} className={refreshing ? 'animate-spin text-emerald-400' : ''} />
            <span>{refreshing ? 'Scanning...' : 'Scan Now'}</span>
          </button>
        </div>
      </div>

      {/* 4 Summary Metrics */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
        <div className="rounded-xl border border-slate-800/90 bg-[#0B1221] p-4">
          <p className="text-xs text-slate-400">Qualified Setups</p>
          <div className="mt-1.5 flex items-baseline justify-between">
            <span className="text-2xl font-bold font-mono tabular-nums text-emerald-400">
              {summary.qualifiedCount}
            </span>
            <span className="text-xs font-mono text-slate-300">
              CE {summary.buyCeCount} · PE {summary.buyPeCount}
            </span>
          </div>
          <p className="mt-1 text-[11px] text-slate-500">
            Only confirmed breakouts/breakdowns qualify.
          </p>
        </div>

        <div className="rounded-xl border border-slate-800/90 bg-[#0B1221] p-4">
          <p className="text-xs text-slate-400">Filtered as No Trade</p>
          <div className="mt-1.5 flex items-baseline justify-between">
            <span className="text-2xl font-bold font-mono tabular-nums text-white">
              {summary.noTradeCount}
            </span>
            <span className="text-xs font-mono text-slate-400">
              of {summary.totalScanned} scanned
            </span>
          </div>
          <p className="mt-1 text-[11px] text-slate-500">
            Sideways, conflicting, or unconfirmed moves blocked.
          </p>
        </div>

        <div className="rounded-xl border border-slate-800/90 bg-[#0B1221] p-4">
          <p className="text-xs text-slate-400">Open Positions &amp; Day P&amp;L</p>
          <div className="mt-1.5 flex items-baseline justify-between">
            <span className="text-2xl font-bold font-mono tabular-nums text-white">
              {summary.openPositionsCount}
            </span>
            <span
              className={`text-sm font-bold font-mono tabular-nums ${
                summary.liveNetPnl > 0
                  ? 'text-emerald-400'
                  : summary.liveNetPnl < 0
                  ? 'text-rose-400'
                  : 'text-slate-300'
              }`}
            >
              {fmtInr(summary.liveNetPnl, true)}
            </span>
          </div>
          <p className="mt-1 text-[11px] text-slate-500 font-mono">
            Today trades: {summary.todayTradesCount} / {config.maxDailyTrades}
          </p>
        </div>

        <div className="rounded-xl border border-slate-800/90 bg-[#0B1221] p-4">
          <p className="text-xs text-slate-400">Paper Trading Verification</p>
          <div className="mt-1.5 flex items-baseline justify-between">
            <span
              className={`text-lg font-bold font-mono ${
                paperMetrics.paperVerified ? 'text-emerald-400' : 'text-amber-400'
              }`}
            >
              {paperMetrics.paperVerified ? 'Verified' : 'Paper First'}
            </span>
            <span className="text-xs font-mono tabular-nums text-slate-300">
              {paperMetrics.totalPaperTrades} trades · {paperMetrics.winRatePct}% win
            </span>
          </div>
          <p className="mt-1 text-[11px] text-slate-500 font-mono">
            Paper Net P&amp;L: {fmtInr(paperMetrics.netPaperPnl, true)}
          </p>
        </div>
      </div>

      {/* Admin Controls Strip */}
      {isAdmin && (
        <div className="rounded-xl border border-slate-800/90 bg-[#0B1221] p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <button
              type="button"
              disabled={savingConfig}
              onClick={() =>
                void handleUpdateConfig(
                  { autoExecuteEnabled: !config.autoExecuteEnabled },
                  `Auto-execution ${!config.autoExecuteEnabled ? 'enabled' : 'disabled'}.`
                )
              }
              className={`min-h-[36px] px-3.5 py-1.5 rounded-lg border font-semibold whitespace-nowrap cursor-pointer transition-colors ${
                config.autoExecuteEnabled
                  ? 'bg-emerald-600/20 border-emerald-500/40 text-emerald-300'
                  : 'bg-[#0F182B] border-slate-700 text-slate-300 hover:text-white'
              }`}
            >
              Auto-Execute: {config.autoExecuteEnabled ? 'ON' : 'OFF'}
            </button>

            <button
              type="button"
              disabled={savingConfig}
              onClick={() =>
                void handleUpdateConfig(
                  { preferItmOneStrike: !config.preferItmOneStrike },
                  `Strike preference set to ${!config.preferItmOneStrike ? '1-Strike ITM' : 'ATM'}.`
                )
              }
              className="min-h-[36px] px-3.5 py-1.5 rounded-lg border border-slate-700 bg-[#0F182B] hover:bg-slate-800 text-slate-200 font-semibold whitespace-nowrap cursor-pointer transition-colors"
            >
              Strike Priority: {config.preferItmOneStrike ? '1-Strike ITM' : 'ATM'}
            </button>

            {!config.paperVerified && (
              <button
                type="button"
                disabled={savingConfig}
                onClick={() =>
                  void handleUpdateConfig(
                    { markPaperVerified: true },
                    'Paper Trading performance marked verified. Live mode can now be enabled when Static IP & SmartAPI are connected.'
                  )
                }
                className="min-h-[36px] px-3.5 py-1.5 rounded-lg border border-sky-500/40 bg-sky-500/15 hover:bg-sky-500/25 text-sky-200 font-semibold whitespace-nowrap cursor-pointer transition-colors"
              >
                Mark Paper Performance Verified
              </button>
            )}
          </div>

          <div className="inline-flex items-center p-1 rounded-lg bg-[#080E1C] border border-slate-800 gap-1 shrink-0">
            <button
              type="button"
              disabled={savingConfig}
              onClick={() =>
                void handleUpdateConfig(
                  { executionMode: 'PAPER_TRADING' },
                  'Directional Momentum switched to PAPER TRADING mode.'
                )
              }
              className={`px-3 py-1.5 rounded-md text-xs font-semibold whitespace-nowrap cursor-pointer transition-colors ${
                config.executionMode === 'PAPER_TRADING'
                  ? 'bg-sky-600 text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Paper Trading
            </button>
            <button
              type="button"
              disabled={savingConfig}
              onClick={() =>
                void handleUpdateConfig(
                  { executionMode: 'LIVE' },
                  'Directional Momentum switched to LIVE execution mode.'
                )
              }
              className={`px-3 py-1.5 rounded-md text-xs font-semibold whitespace-nowrap cursor-pointer transition-colors ${
                config.executionMode === 'LIVE'
                  ? 'bg-emerald-600 text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Live Orders
            </button>
          </div>
        </div>
      )}

      {/* Qualified Setups Section */}
      <section className="rounded-xl border border-slate-800/90 bg-[#0B1221] overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-800/80 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-bold text-white">Qualified Momentum Signals</h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Only setups passing all VWAP, EMA 9/21, HH/HL or LH/LL, RSI, volume, option OI, and
              false-breakout rules appear here.
            </p>
          </div>
          <span className="text-xs font-mono text-slate-400">
            {dashboard.qualifiedSignals.length} ready
          </span>
        </div>

        {dashboard.qualifiedSignals.length === 0 ? (
          <div className="px-5 py-8 text-center space-y-1.5">
            <p className="text-sm font-semibold text-white">
              NO TRADE — No Qualified Setup Detected
            </p>
            <p className="text-xs text-slate-400 max-w-xl mx-auto">
              Market direction is either sideways, unconfirmed by candle close/retest, or lacking
              aligned CE/PE option volume and OI. Never force a trade.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-800/80">
            {dashboard.qualifiedSignals.map((sig) => {
              const strike = sig.selectedStrike!;
              const isCe = sig.action === 'BUY_CE';
              return (
                <div
                  key={sig.signalId}
                  className="p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4"
                >
                  <div className="space-y-2 min-w-0">
                    <div className="flex flex-wrap items-center gap-2.5">
                      {isCe ? (
                        <TrendingUp size={16} className="text-emerald-400 shrink-0" />
                      ) : (
                        <TrendingDown size={16} className="text-rose-400 shrink-0" />
                      )}
                      <span className="text-sm font-bold text-white">{sig.symbol}</span>
                      <span
                        className={`text-xs font-bold font-mono ${
                          isCe ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {sig.action.replace('_', ' ')} · {strike.tradingsymbol} ({strike.moneyness})
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-mono tabular-nums text-slate-300">
                      <span>Spot ₹{sig.indicators.spotPrice.toFixed(2)}</span>
                      <span>VWAP ₹{sig.indicators.vwap.toFixed(2)}</span>
                      <span>RSI {sig.indicators.rsi14.toFixed(1)}</span>
                      <span>Vol {sig.indicators.volumeSurgeRatio.toFixed(2)}x</span>
                      <span>Entry ₹{strike.ltp.toFixed(2)}</span>
                      <span className="text-emerald-400">Target ₹{strike.targetPrice.toFixed(2)}</span>
                      <span className="text-amber-300">
                        SL ₹{strike.initialStopLoss.toFixed(2)} ({strike.trailingSlPoints} pts trail)
                      </span>
                      <span>Spread {strike.spreadPercent.toFixed(2)}%</span>
                    </div>

                    <p className="text-[11px] text-slate-400">
                      Structure {sig.indicators.marketStructure.replace('_', '/')} · 1m/5m EMA 9/21{' '}
                      {sig.indicators.emaAlignment} · Option OI +{strike.oiChangePercent.toFixed(1)}%
                      · Vol {strike.volume.toLocaleString('en-IN')}
                    </p>
                  </div>

                  <button
                    type="button"
                    disabled={executingSymbol !== null}
                    onClick={() => void handleExecute(sig)}
                    className={`min-h-[40px] px-4 py-2 rounded-lg text-xs font-bold whitespace-nowrap inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 transition-colors shrink-0 ${
                      isCe
                        ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
                        : 'bg-rose-600 hover:bg-rose-500 text-white'
                    }`}
                  >
                    <Play size={13} />
                    <span>
                      {executingSymbol === sig.symbol
                        ? 'Placing...'
                        : `Execute ${config.executionMode === 'LIVE' ? 'Live' : 'Paper'} ${strike.optionType}`}
                    </span>
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Open Positions */}
      {dashboard.openPositions.length > 0 && (
        <section className="rounded-xl border border-slate-800/90 bg-[#0B1221] overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-800/80 flex items-center justify-between">
            <h3 className="text-sm font-bold text-white">Active Directional Positions</h3>
            <span className="text-xs font-mono text-slate-400">
              {dashboard.openPositions.length} open
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#0F182B] text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="py-2.5 px-4 font-semibold">Contract</th>
                  <th className="py-2.5 px-4 font-semibold">Mode</th>
                  <th className="py-2.5 px-4 font-semibold text-right">Qty</th>
                  <th className="py-2.5 px-4 font-semibold text-right">Entry</th>
                  <th className="py-2.5 px-4 font-semibold text-right">LTP</th>
                  <th className="py-2.5 px-4 font-semibold text-right">Active Trail SL</th>
                  <th className="py-2.5 px-4 font-semibold text-right">Target</th>
                  <th className="py-2.5 px-4 font-semibold text-right">Net P&amp;L</th>
                  <th className="py-2.5 px-4 font-semibold text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 font-mono tabular-nums">
                {dashboard.openPositions.map((pos) => (
                  <tr key={pos.id} className="hover:bg-slate-900/40">
                    <td className="py-2.5 px-4 font-sans">
                      <div className="font-semibold text-white">{pos.tradingsymbol}</div>
                      <div className="text-[11px] text-slate-400">
                        {pos.symbol} · {pos.moneyness} · {pos.optionType}
                      </div>
                    </td>
                    <td className="py-2.5 px-4 text-slate-300">{pos.executionMode}</td>
                    <td className="py-2.5 px-4 text-right text-slate-200">{pos.quantity}</td>
                    <td className="py-2.5 px-4 text-right text-slate-200">
                      ₹{pos.entryPrice.toFixed(2)}
                    </td>
                    <td className="py-2.5 px-4 text-right text-white">
                      ₹{pos.currentPremium.toFixed(2)}
                    </td>
                    <td className="py-2.5 px-4 text-right text-amber-300">
                      ₹{pos.activeTrailingSl.toFixed(2)}
                    </td>
                    <td className="py-2.5 px-4 text-right text-emerald-400">
                      ₹{pos.targetPrice.toFixed(2)}
                    </td>
                    <td
                      className={`py-2.5 px-4 text-right font-semibold ${
                        pos.netPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {fmtInr(pos.netPnl, true)}
                    </td>
                    <td className="py-2.5 px-4 text-right font-sans">
                      <button
                        type="button"
                        disabled={closingId === pos.id}
                        onClick={() => void handleClosePosition(pos.id, pos.tradingsymbol)}
                        className="px-3 py-1.5 rounded-md border border-slate-700 hover:bg-slate-800 text-xs font-semibold text-slate-200 cursor-pointer disabled:opacity-50"
                      >
                        {closingId === pos.id ? 'Exiting...' : 'Exit'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Full Scanner & False-Breakout Audit Matrix */}
      <section className="rounded-xl border border-slate-800/90 bg-[#0B1221] overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-800/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <ShieldCheck size={15} className="text-emerald-400" />
              Live Direction &amp; False-Breakout Audit Matrix
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Click any symbol row to inspect all 7 directional criteria and 6 false-breakout guards.
            </p>
          </div>
          <div className="inline-flex items-center p-1 rounded-lg bg-[#080E1C] border border-slate-800 text-xs overflow-x-auto max-w-full">
            {(
              [
                ['ALL', 'All'],
                ['INDEX', 'Indices'],
                ['FO_STOCK', 'F&O Stocks'],
                ['NO_TRADE', 'No Trade'],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setFilterTab(k)}
                className={`px-3 py-1 rounded-md font-medium whitespace-nowrap cursor-pointer transition-colors ${
                  filterTab === k
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#0F182B] text-slate-400 border-b border-slate-800">
              <tr>
                <th className="py-2.5 px-4 font-semibold">Symbol</th>
                <th className="py-2.5 px-4 font-semibold text-right">Spot</th>
                <th className="py-2.5 px-4 font-semibold">VWAP</th>
                <th className="py-2.5 px-4 font-semibold">EMA 9/21</th>
                <th className="py-2.5 px-4 font-semibold">Structure</th>
                <th className="py-2.5 px-4 font-semibold text-right">RSI(14)</th>
                <th className="py-2.5 px-4 font-semibold text-right">Vol Surge</th>
                <th className="py-2.5 px-4 font-semibold">Decision</th>
                <th className="py-2.5 px-4 font-semibold text-right">Audit</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {filteredWatchlist.map((sig) => {
                const isOpen = expandedSymbol === sig.symbol;
                const ind = sig.indicators;
                return (
                  <React.Fragment key={sig.symbol}>
                    <tr
                      onClick={() => setExpandedSymbol(isOpen ? null : sig.symbol)}
                      className="hover:bg-slate-900/50 cursor-pointer"
                    >
                      <td className="py-2.5 px-4">
                        <div className="font-semibold text-white">{sig.symbol}</div>
                        <div className="text-[11px] text-slate-500">
                          {sig.exchange} · {sig.instrumentGroup === 'INDEX' ? 'Index' : 'F&O'}
                        </div>
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                        <div className="text-white">
                          {ind.spotPrice > 0 ? `₹${ind.spotPrice.toFixed(2)}` : '—'}
                        </div>
                        <div
                          className={`text-[11px] ${
                            ind.spotChangePercent >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {ind.spotChangePercent >= 0 ? '+' : ''}
                          {ind.spotChangePercent.toFixed(2)}%
                        </div>
                      </td>
                      <td className="py-2.5 px-4 font-mono tabular-nums text-slate-300">
                        <div>{ind.spotVsVwap}</div>
                        <div className="text-[11px] text-slate-500">{ind.vwapTrend}</div>
                      </td>
                      <td
                        className={`py-2.5 px-4 font-mono ${
                          ind.emaAlignment === 'BULLISH'
                            ? 'text-emerald-400'
                            : ind.emaAlignment === 'BEARISH'
                            ? 'text-rose-400'
                            : 'text-slate-400'
                        }`}
                      >
                        {ind.emaAlignment}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-slate-300">
                        {ind.marketStructure.replace('_', '/')}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-200">
                        {ind.rsi14.toFixed(1)}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-200">
                        {ind.volumeSurgeRatio.toFixed(2)}x
                      </td>
                      <td className="py-2.5 px-4 font-mono font-semibold">
                        {sig.qualified ? (
                          <span
                            className={
                              sig.action === 'BUY_CE' ? 'text-emerald-400' : 'text-rose-400'
                            }
                          >
                            QUALIFIED · {sig.action.replace('_', ' ')}
                          </span>
                        ) : (
                          <span className="text-slate-400">NO TRADE</span>
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-right text-slate-400">
                        {isOpen ? <ChevronUp size={15} className="inline" /> : <ChevronDown size={15} className="inline" />}
                      </td>
                    </tr>

                    {isOpen && (
                      <tr className="bg-[#080E1C]">
                        <td colSpan={9} className="p-4">
                          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                            <div className="space-y-2">
                              <p className="text-xs font-semibold text-white">
                                Market Direction &amp; Option Flow Checks
                              </p>
                              <div className="space-y-1.5">
                                {sig.confirmationChecks.map((chk) => (
                                  <div
                                    key={chk.key}
                                    className="flex items-start gap-2 text-xs text-slate-300"
                                  >
                                    {chk.passed ? (
                                      <CheckCircle2
                                        size={14}
                                        className="text-emerald-400 shrink-0 mt-0.5"
                                      />
                                    ) : (
                                      <XCircle
                                        size={14}
                                        className="text-rose-400 shrink-0 mt-0.5"
                                      />
                                    )}
                                    <div>
                                      <span className="font-semibold text-white">{chk.label}: </span>
                                      <span className="text-slate-400">{chk.detail}</span>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            </div>

                            <div className="space-y-2">
                              <p className="text-xs font-semibold text-white">
                                False Breakout Protection Guards
                              </p>
                              <div className="space-y-1.5">
                                {sig.falseBreakoutGuards.length === 0 ? (
                                  <p className="text-xs text-slate-400">
                                    Awaiting sufficient live 1m &amp; 5m candle history.
                                  </p>
                                ) : (
                                  sig.falseBreakoutGuards.map((guard) => (
                                    <div
                                      key={guard.key}
                                      className="flex items-start gap-2 text-xs text-slate-300"
                                    >
                                      {guard.passed ? (
                                        <CheckCircle2
                                          size={14}
                                          className="text-emerald-400 shrink-0 mt-0.5"
                                        />
                                      ) : (
                                        <XCircle
                                          size={14}
                                          className="text-amber-400 shrink-0 mt-0.5"
                                        />
                                      )}
                                      <div>
                                        <span className="font-semibold text-white">
                                          {guard.label}:{' '}
                                        </span>
                                        <span className="text-slate-400">{guard.detail}</span>
                                      </div>
                                    </div>
                                  ))
                                )}
                              </div>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
