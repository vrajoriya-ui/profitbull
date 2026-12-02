import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  FOSignal,
  PaperTradingDashboardResponse,
} from '../types/scanner';
import {
  authFetch,
  getNetworkProfile,
  safeJsonResponse,
  subscribeNetworkProfile,
} from '../utils/authClient';
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  CheckCircle2,
  FlaskConical,
  Layers,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
  Wallet,
  X,
  XCircle,
} from 'lucide-react';

interface PaperTradingDashboardProps {
  isAdminSession?: boolean;
  onRefreshMarket?: () => void;
}

const formatInr = (val: number, signed = false, digits = 2): string => {
  const num = Number(val || 0);
  const sign = signed ? (num > 0 ? '+' : num < 0 ? '-' : '') : num < 0 ? '-' : '';
  return `${sign}₹${Math.abs(num).toLocaleString('en-IN', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
};

export const PaperTradingDashboard: React.FC<PaperTradingDashboardProps> = ({
  onRefreshMarket,
}) => {
  const [dashboard, setDashboard] = useState<PaperTradingDashboardResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | 'NIFTY' | 'BANKNIFTY' | 'FO_STOCK' | 'COMMODITY'>('ALL');
  const [signalSideMode, setSignalSideMode] = useState<'BUY' | 'SELL'>('BUY');
  const [lotsCount, setLotsCount] = useState<number>(1);
  const [activeSubView, setActiveSubView] = useState<'signals' | 'positions' | 'history'>('signals');
  const [executingId, setExecutingId] = useState<string | null>(null);
  const [closingId, setClosingId] = useState<string | null>(null);
  const [squaringOff, setSquaringOff] = useState<boolean>(false);
  const [resetting, setResetting] = useState<boolean>(false);
  const [confirmReset, setConfirmReset] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const loadDashboard = useCallback(async (showSpinner = false) => {
    if (showSpinner) setRefreshing(true);
    try {
      const res = await authFetch('/api/paper/dashboard', { method: 'GET' });
      const data = await safeJsonResponse(res);
      if (res.ok && data?.success && data?.dashboard) {
        setDashboard(data.dashboard);
      } else {
        setFeedback({
          type: 'error',
          message: data?.error || 'Unable to load Paper Trading Option Dashboard.',
        });
      }
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Network error loading Paper Trading dashboard.',
      });
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadDashboard(false);
    let pollMs = getNetworkProfile().recommendedPaperPollMs;
    let interval = window.setInterval(() => {
      if (document.visibilityState === 'visible' && navigator.onLine !== false) {
        loadDashboard(false);
      }
    }, pollMs);

    const unsubscribe = subscribeNetworkProfile((next) => {
      if (next.recommendedPaperPollMs !== pollMs) {
        pollMs = next.recommendedPaperPollMs;
        window.clearInterval(interval);
        interval = window.setInterval(() => {
          if (document.visibilityState === 'visible' && navigator.onLine !== false) {
            loadDashboard(false);
          }
        }, pollMs);
      }
    });

    return () => {
      unsubscribe();
      window.clearInterval(interval);
    };
  }, [loadDashboard]);

  const handleExecutePaper = async (sig: FOSignal) => {
    setExecutingId(sig.signalId);
    setFeedback(null);
    try {
      const res = await authFetch('/api/paper/execute-signal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          signalId: sig.signalId,
          symbol: sig.symbol,
          name: sig.name,
          optionType: sig.optionType,
          tradeSide: signalSideMode,
          strikePrice: sig.strikePrice,
          optionSymbol: sig.optionSymbol,
          lotSize: sig.lotSize,
          underlyingSpot: sig.underlyingSpot,
          entryPrice: sig.entryPrice,
          lots: lotsCount,
        }),
      });
      const data = await safeJsonResponse(res);
      if (data?.dashboard) setDashboard(data.dashboard);
      if (res.ok && data?.success) {
        setFeedback({
          type: 'success',
          message: `Paper ${signalSideMode} order executed: ${sig.optionSymbol} (${lotsCount} lot · ${sig.lotSize * lotsCount} qty @ ₹${sig.entryPrice.toFixed(2)}). Zero orders sent to Angel One.`,
        });
        setActiveSubView('positions');
        onRefreshMarket?.();
      } else {
        setFeedback({
          type: 'error',
          message: data?.error || 'Paper order could not be placed.',
        });
      }
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Network error placing paper option trade.',
      });
    } finally {
      setExecutingId(null);
    }
  };

  const handleClosePosition = async (tradeId: string, exitPrice?: number) => {
    setClosingId(tradeId);
    setFeedback(null);
    try {
      const res = await authFetch('/api/paper/close-position', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tradeId, exitPrice }),
      });
      const data = await safeJsonResponse(res);
      if (data?.dashboard) setDashboard(data.dashboard);
      if (res.ok && data?.success) {
        setFeedback({
          type: 'success',
          message: 'Paper option position closed and booked to Paper Trade History.',
        });
      } else {
        setFeedback({
          type: 'error',
          message: data?.error || 'Unable to close paper position.',
        });
      }
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Network error closing paper position.',
      });
    } finally {
      setClosingId(null);
    }
  };

  const handleSquareOffAll = async () => {
    setSquaringOff(true);
    setFeedback(null);
    try {
      const res = await authFetch('/api/paper/square-off', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await safeJsonResponse(res);
      if (data?.dashboard) setDashboard(data.dashboard);
      if (res.ok && data?.success) {
        setFeedback({
          type: 'success',
          message: `Squared off ${data.closedCount || 0} open paper option position(s).`,
        });
      } else {
        setFeedback({
          type: 'error',
          message: data?.error || 'Square-off failed.',
        });
      }
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Network error during paper square-off.',
      });
    } finally {
      setSquaringOff(false);
    }
  };

  const handleResetPaper = async () => {
    if (!confirmReset) {
      setConfirmReset(true);
      window.setTimeout(() => setConfirmReset(false), 5000);
      return;
    }
    setConfirmReset(false);
    setResetting(true);
    setFeedback(null);
    try {
      const res = await authFetch('/api/paper/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await safeJsonResponse(res);
      if (data?.dashboard) setDashboard(data.dashboard);
      if (res.ok && data?.success) {
        setFeedback({
          type: 'success',
          message:
            data.message ||
            'Paper trading ledger reset. Live Angel One API trade records remain untouched.',
        });
      } else {
        setFeedback({
          type: 'error',
          message: data?.error || 'Failed to reset paper trading session.',
        });
      }
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Network error resetting paper trading session.',
      });
    } finally {
      setResetting(false);
    }
  };

  const filteredSignals = useMemo(() => {
    const list = dashboard?.signals || [];
    if (categoryFilter === 'ALL') return list;
    return list.filter((s) => s.category === categoryFilter);
  }, [dashboard?.signals, categoryFilter]);

  const activePositions = dashboard?.activePositions || [];
  const tradeHistory = dashboard?.tradeHistory || [];
  const netPnl = dashboard?.netPnl ?? 0;

  return (
    <div className="space-y-4">
      {/* Top Header Strip */}
      <section className="rounded-2xl bg-[#0c1426] border border-slate-800/90 overflow-hidden">
        <div className="p-4 sm:p-5 border-b border-slate-800/80 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="p-2.5 rounded-xl bg-sky-500/10 border border-sky-500/30 text-sky-400 shrink-0">
              <FlaskConical size={20} />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="font-display text-lg sm:text-xl font-bold text-white tracking-tight">
                  Paper Trading Option Dashboard
                </h1>
                <span className="text-xs font-mono font-semibold text-sky-400">
                  · Simulated F&amp;O Sandbox
                </span>
              </div>
              <p className="text-xs text-slate-400 mt-0.5">
                Practice live NIFTY, BANK NIFTY, Stock F&amp;O &amp; MCX Commodity F&amp;O (CRUDEOIL, GOLD, SILVER, NATURALGAS · 5:00 PM–9:15 PM IST) with virtual capital. Completely isolated from Angel One SmartAPI live orders.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {activePositions.length > 0 && (
              <button
                type="button"
                onClick={handleSquareOffAll}
                disabled={squaringOff}
                className="min-h-[36px] px-3 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-300 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50 transition-colors"
              >
                <XCircle size={13} />
                <span>{squaringOff ? 'Squaring Off...' : `Square Off All (${activePositions.length})`}</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleResetPaper}
              disabled={resetting}
              className={`min-h-[36px] px-3 py-1.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50 transition-colors ${
                confirmReset
                  ? 'bg-rose-600 hover:bg-rose-500 border-rose-500 text-white'
                  : 'bg-[#080f1f] hover:bg-slate-800 border-slate-700 text-slate-300 hover:text-white'
              }`}
            >
              <RotateCcw size={13} className={resetting ? 'animate-spin' : ''} />
              <span>
                {resetting
                  ? 'Resetting...'
                  : confirmReset
                  ? 'Click Again to Confirm Reset'
                  : 'Reset Paper Ledger'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => loadDashboard(true)}
              disabled={refreshing}
              className="min-h-[36px] px-3.5 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50 transition-colors"
            >
              <RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} />
              <span>{refreshing ? 'Refreshing...' : 'Refresh'}</span>
            </button>
          </div>
        </div>

        {/* Inline Feedback Banner */}
        {feedback && (
          <div
            className={`px-4 py-2.5 border-b text-xs font-medium flex items-center justify-between gap-2 ${
              feedback.type === 'success'
                ? 'bg-emerald-950/40 border-emerald-500/30 text-emerald-300'
                : 'bg-rose-950/40 border-rose-500/30 text-rose-300'
            }`}
          >
            <div className="flex items-center gap-2">
              {feedback.type === 'success' ? (
                <CheckCircle2 size={14} className="shrink-0" />
              ) : (
                <XCircle size={14} className="shrink-0" />
              )}
              <span>{feedback.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setFeedback(null)}
              className="text-slate-400 hover:text-white cursor-pointer"
              aria-label="Dismiss message"
            >
              <X size={14} />
            </button>
          </div>
        )}

        {/* Virtual Capital & P&L KPI Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 divide-y sm:divide-y-0 sm:divide-x divide-slate-800/80 bg-[#080f1f]/65 font-mono">
          <div className="p-3.5">
            <span className="text-[11px] text-slate-400 font-sans flex items-center gap-1">
              <Wallet size={11} className="text-sky-400" />
              Virtual Capital
            </span>
            <span className="text-base font-bold text-white tabular-nums mt-0.5 block">
              {formatInr(dashboard?.startingCapital ?? 200000, false, 0)}
            </span>
            <span className="text-[11px] text-slate-500 block">
              Free {formatInr(dashboard?.availableCapital ?? 200000, false, 0)}
            </span>
          </div>

          <div className="p-3.5">
            <span className="text-[11px] text-slate-400 font-sans block">Net Paper P&amp;L</span>
            <span
              className={`text-base font-bold tabular-nums mt-0.5 block ${
                netPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              {formatInr(netPnl, true)}
            </span>
            <span className="text-[11px] text-slate-500 block">
              Unrealized {formatInr(dashboard?.totalUnrealizedPnl ?? 0, true, 0)}
            </span>
          </div>

          <div className="p-3.5">
            <span className="text-[11px] text-slate-400 font-sans block">Realized P&amp;L</span>
            <span
              className={`text-base font-bold tabular-nums mt-0.5 block ${
                (dashboard?.totalRealizedPnl ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              {formatInr(dashboard?.totalRealizedPnl ?? 0, true)}
            </span>
            <span className="text-[11px] text-slate-500 block">
              {dashboard?.closedCount ?? 0} closed trades
            </span>
          </div>

          <div className="p-3.5">
            <span className="text-[11px] text-slate-400 font-sans block">Margin Used</span>
            <span className="text-base font-bold text-amber-300 tabular-nums mt-0.5 block">
              {formatInr(dashboard?.usedMargin ?? 0, false, 0)}
            </span>
            <span className="text-[11px] text-slate-500 block">
              {dashboard?.openCount ?? 0} open option(s)
            </span>
          </div>

          <div className="p-3.5">
            <span className="text-[11px] text-slate-400 font-sans block">Paper Win Rate</span>
            <span className="text-base font-bold text-white tabular-nums mt-0.5 block">
              {(dashboard?.winRatePct ?? 0).toFixed(1)}%
            </span>
            <span className="text-[11px] text-slate-500 block">
              {dashboard?.winningTrades ?? 0}W / {dashboard?.losingTrades ?? 0}L
            </span>
          </div>

          <div className="p-3.5">
            <span className="text-[11px] text-slate-400 font-sans block">Risk Profile</span>
            <span className="text-base font-bold text-cyan-300 tabular-nums mt-0.5 block">
              1:{dashboard?.riskRewardRatio ?? 2} R:R
            </span>
            <span className="text-[11px] text-slate-500 block">
              SL -{dashboard?.stopLossPct ?? 15}% · Tgt +{dashboard?.targetPct ?? 30}%
            </span>
          </div>
        </div>
      </section>

      {/* Workspace Sub-Tabs */}
      <section className="rounded-2xl bg-[#0c1426] border border-slate-800/90 overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-800/80 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setActiveSubView('signals')}
              className={`min-h-[34px] px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                activeSubView === 'signals'
                  ? 'bg-slate-800 text-white border border-sky-500/40'
                  : 'text-slate-400 hover:text-white border border-transparent'
              }`}
            >
              <TrendingUp size={13} className={activeSubView === 'signals' ? 'text-sky-400' : ''} />
              <span>Option Chain Signals ({filteredSignals.length})</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveSubView('positions')}
              className={`min-h-[34px] px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                activeSubView === 'positions'
                  ? 'bg-slate-800 text-white border border-sky-500/40'
                  : 'text-slate-400 hover:text-white border border-transparent'
              }`}
            >
              <Activity size={13} className={activeSubView === 'positions' ? 'text-emerald-400' : ''} />
              <span>Active Paper Positions ({activePositions.length})</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveSubView('history')}
              className={`min-h-[34px] px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                activeSubView === 'history'
                  ? 'bg-slate-800 text-white border border-sky-500/40'
                  : 'text-slate-400 hover:text-white border border-transparent'
              }`}
            >
              <Layers size={13} className={activeSubView === 'history' ? 'text-amber-400' : ''} />
              <span>Paper Trade History ({tradeHistory.length})</span>
            </button>
          </div>

          {activeSubView === 'signals' && (
            <div className="flex flex-wrap items-center gap-2">
              {/* Practice Lot Size Selector */}
              <div className="flex items-center gap-1.5 bg-[#080f1f] px-2.5 py-1 rounded-lg border border-slate-800 text-xs font-mono">
                <span className="text-slate-400 font-sans">Lots:</span>
                {[1, 2, 3, 5].map((l) => (
                  <button
                    key={l}
                    type="button"
                    onClick={() => setLotsCount(l)}
                    className={`px-1.5 py-0.5 rounded font-bold cursor-pointer transition-colors ${
                      lotsCount === l
                        ? 'bg-sky-500 text-slate-950'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {l}L
                  </button>
                ))}
              </div>

              {/* BUY / SELL Side Toggle */}
              <div className="flex items-center gap-1 bg-[#080f1f] p-0.5 rounded-lg border border-slate-800 text-xs font-mono">
                <button
                  type="button"
                  onClick={() => setSignalSideMode('BUY')}
                  className={`px-2.5 py-1 rounded-md font-bold cursor-pointer transition-colors ${
                    signalSideMode === 'BUY'
                      ? 'bg-emerald-500 text-slate-950'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  BUY CE/PE
                </button>
                <button
                  type="button"
                  onClick={() => setSignalSideMode('SELL')}
                  className={`px-2.5 py-1 rounded-md font-bold cursor-pointer transition-colors ${
                    signalSideMode === 'SELL'
                      ? 'bg-amber-400 text-slate-950'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  SELL CE/PE
                </button>
              </div>

              {/* Category Filter */}
              <div className="flex items-center gap-1 bg-[#080f1f] p-0.5 rounded-lg border border-slate-800 text-xs">
                  {(
                    [
                      { id: 'ALL', label: 'All' },
                      { id: 'NIFTY', label: 'NIFTY' },
                      { id: 'BANKNIFTY', label: 'BANK NIFTY' },
                      { id: 'FO_STOCK', label: 'Stock F&O' },
                      { id: 'COMMODITY', label: 'Commodity F&O (MCX)' },
                    ] as const
                  ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setCategoryFilter(tab.id)}
                    className={`px-2.5 py-1 rounded-md font-medium cursor-pointer transition-colors ${
                      categoryFilter === tab.id
                        ? 'bg-slate-800 text-white'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Sub-View Body */}
        <div className="overflow-x-auto">
          {loading ? (
            <div className="p-10 text-center text-xs text-slate-400">
              Loading Paper Trading Option Dashboard...
            </div>
          ) : activeSubView === 'signals' ? (
            filteredSignals.length === 0 ? (
              <div className="p-10 text-center text-xs text-slate-400">
                No option signals available for this category right now.
              </div>
            ) : (
              <table className="w-full text-left font-mono text-xs">
                <thead>
                  <tr className="border-b border-slate-800 text-[11px] text-slate-400 uppercase font-sans bg-[#080f1f]/70">
                    <th className="py-2.5 px-3">Option Contract</th>
                    <th className="py-2.5 px-3">Signal</th>
                    <th className="py-2.5 px-3 text-right">Spot</th>
                    <th className="py-2.5 px-3 text-right">Est. Premium</th>
                    <th className="py-2.5 px-3 text-right">Stop Loss</th>
                    <th className="py-2.5 px-3 text-right">Target</th>
                    <th className="py-2.5 px-3 text-right">Paper Qty</th>
                    <th className="py-2.5 px-3 text-right">Paper Trade</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 text-slate-200">
                  {filteredSignals.map((sig) => {
                    const isCall = sig.optionType === 'CE' || (sig.optionType === 'FUT' && sig.tradeSide === 'BUY');
                    const isMcx = sig.exchange === 'MCX' || sig.category === 'COMMODITY';
                    const activeSl =
                      signalSideMode === 'SELL'
                        ? sig.sellStopLossPrice ?? Number((sig.entryPrice * 1.15).toFixed(2))
                        : sig.stopLossPrice;
                    const activeTarget =
                      signalSideMode === 'SELL'
                        ? sig.sellTargetPrice ?? Number(Math.max(0.05, sig.entryPrice * 0.7).toFixed(2))
                        : sig.targetPrice;
                    const totalQty = sig.lotSize * lotsCount;
                    const isBusy = executingId === sig.signalId;

                    return (
                      <tr key={`${sig.signalId}-${signalSideMode}`} className="hover:bg-slate-800/25">
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <div className="flex items-center gap-1.5 font-bold text-white font-sans">
                            <span>{sig.optionSymbol}</span>
                            {isMcx && (
                              <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-amber-300 text-[10px] font-mono">
                                MCX
                              </span>
                            )}
                            {sig.optionType === 'FUT' && (
                              <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/35 text-cyan-300 text-[10px] font-mono">
                                FUT
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] text-slate-400">
                            {sig.category === 'FO_STOCK'
                              ? 'Stock F&O'
                              : sig.category === 'COMMODITY'
                              ? 'MCX Commodity F&O (5PM–9:15PM)'
                              : sig.category}{' '}
                            · {sig.symbol}
                            {sig.commodityUnit ? ` · ${sig.commodityUnit}` : ''}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-0.5 font-bold ${
                              isCall ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {isCall ? <ArrowUpRight size={12} /> : <ArrowDownRight size={12} />}
                            {signalSideMode} {sig.optionType}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums text-slate-300">
                          ₹{sig.underlyingSpot.toLocaleString('en-IN', { maximumFractionDigits: 2 })}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums font-bold text-white">
                          ₹{sig.entryPrice.toFixed(2)}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums text-rose-400">
                          ₹{activeSl.toFixed(2)}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums text-emerald-400 font-semibold">
                          ₹{activeTarget.toFixed(2)}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums text-slate-300">
                          {lotsCount}L ({totalQty})
                        </td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => handleExecutePaper(sig)}
                            disabled={isBusy}
                            className={`min-h-[32px] px-3 py-1 rounded-lg text-xs font-sans font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 transition-colors ${
                              isCall
                                ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'
                                : 'bg-rose-500 hover:bg-rose-400 text-white'
                            }`}
                          >
                            {isBusy ? <RefreshCw size={12} className="animate-spin" /> : <Play size={12} />}
                            <span>Paper {signalSideMode}</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )
          ) : activeSubView === 'positions' ? (
            activePositions.length === 0 ? (
              <div className="p-10 text-center">
                <FlaskConical size={24} className="text-slate-600 mx-auto mb-2" />
                <p className="text-xs font-semibold text-slate-300">No Open Paper Option Positions</p>
                <p className="text-[11px] text-slate-500 mt-1">
                  Pick any NIFTY, BANK NIFTY, Stock F&amp;O, or MCX Commodity F&amp;O signal above to open a simulated paper trade.
                </p>
              </div>
            ) : (
              <table className="w-full text-left font-mono text-xs">
                <thead>
                  <tr className="border-b border-slate-800 text-[11px] text-slate-400 uppercase font-sans bg-[#080f1f]/70">
                    <th className="py-2.5 px-3">Option Contract</th>
                    <th className="py-2.5 px-3">Side</th>
                    <th className="py-2.5 px-3 text-right">Qty</th>
                    <th className="py-2.5 px-3 text-right">Entry (₹)</th>
                    <th className="py-2.5 px-3 text-right">Live Prem (₹)</th>
                    <th className="py-2.5 px-3 text-right">Target / SL</th>
                    <th className="py-2.5 px-3 text-right">Live P&amp;L</th>
                    <th className="py-2.5 px-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 text-slate-200">
                  {activePositions.map((pos) => {
                    const livePrem = pos.currentOptionPremium ?? pos.currentPrice;
                    const isProfit = pos.pnl >= 0;
                    const isClosing = closingId === pos.id;
                    return (
                      <tr key={pos.id} className="hover:bg-slate-800/25">
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <div className="font-bold text-white font-sans">
                            {pos.optionSymbol || pos.symbol}
                          </div>
                          <div className="text-[10px] text-sky-400">
                            Paper Sim · Entered {pos.entryTime}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span
                            className={`font-bold ${
                              pos.side === 'BUY' ? 'text-emerald-400' : 'text-amber-400'
                            }`}
                          >
                            {pos.side} {pos.optionType || ''}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums">
                          {pos.numberOfLots ? `${pos.numberOfLots}L (${pos.quantity})` : pos.quantity}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums">
                          ₹{pos.entryPrice.toFixed(2)}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums font-bold text-white">
                          ₹{livePrem.toFixed(2)}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums whitespace-nowrap">
                          <span className="text-emerald-400">₹{pos.targetPrice.toFixed(2)}</span>
                          <span className="text-slate-600 mx-1">/</span>
                          <span className="text-rose-400">₹{pos.stopLossPrice.toFixed(2)}</span>
                        </td>
                        <td
                          className={`py-2.5 px-3 text-right tabular-nums font-bold ${
                            isProfit ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          <div>{formatInr(pos.pnl, true)}</div>
                          <div className="text-[10px] font-normal opacity-80">
                            {pos.pnlPercent >= 0 ? '+' : ''}
                            {pos.pnlPercent.toFixed(2)}%
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => handleClosePosition(pos.id, livePrem)}
                            disabled={isClosing}
                            className="min-h-[30px] px-2.5 py-1 rounded-md bg-rose-500/15 hover:bg-rose-500/30 border border-rose-500/40 text-rose-300 text-[11px] font-sans font-semibold cursor-pointer disabled:opacity-50 transition-colors"
                          >
                            {isClosing ? 'Closing...' : 'Exit Paper'}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )
          ) : tradeHistory.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-400">
              No closed paper option trades recorded yet.
            </div>
          ) : (
            <table className="w-full text-left font-mono text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-[11px] text-slate-400 uppercase font-sans bg-[#080f1f]/70">
                  <th className="py-2.5 px-3">Option Contract</th>
                  <th className="py-2.5 px-3">Side</th>
                  <th className="py-2.5 px-3 text-right">Qty</th>
                  <th className="py-2.5 px-3 text-right">Entry (₹)</th>
                  <th className="py-2.5 px-3 text-right">Exit (₹)</th>
                  <th className="py-2.5 px-3 text-right">Net P&amp;L</th>
                  <th className="py-2.5 px-3 text-center">Status</th>
                  <th className="py-2.5 px-3 text-right">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 text-slate-200">
                {tradeHistory.map((tr) => {
                  const isWin = tr.pnl >= 0;
                  return (
                    <tr key={tr.id} className="hover:bg-slate-800/25">
                      <td className="py-2.5 px-3 font-sans font-bold text-white whitespace-nowrap">
                        <div>{tr.optionSymbol || tr.symbol}</div>
                        <div className="text-[10px] text-slate-500 font-mono">Paper Sim</div>
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span
                          className={`font-bold ${
                            tr.optionType === 'PE' ? 'text-rose-400' : 'text-emerald-400'
                          }`}
                        >
                          {tr.side} {tr.optionType || ''}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-right tabular-nums">
                        {tr.numberOfLots ? `${tr.numberOfLots}L (${tr.quantity})` : tr.quantity}
                      </td>
                      <td className="py-2.5 px-3 text-right tabular-nums">
                        ₹{tr.entryPrice.toFixed(2)}
                      </td>
                      <td className="py-2.5 px-3 text-right tabular-nums text-white font-semibold">
                        {tr.exitPrice !== undefined ? `₹${tr.exitPrice.toFixed(2)}` : '—'}
                      </td>
                      <td
                        className={`py-2.5 px-3 text-right tabular-nums font-bold ${
                          isWin ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        <div>{formatInr(tr.pnl, true)}</div>
                        <div className="text-[10px] font-normal opacity-80">
                          {tr.pnlPercent >= 0 ? '+' : ''}
                          {tr.pnlPercent.toFixed(2)}%
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-center whitespace-nowrap">
                        <span
                          className={`text-[11px] font-bold ${
                            tr.status === 'TARGET_HIT'
                              ? 'text-emerald-400'
                              : tr.status === 'SL_HIT'
                              ? 'text-rose-400'
                              : 'text-slate-300'
                          }`}
                        >
                          {tr.status.replace(/_/g, ' ')}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-right text-[11px] text-slate-400 whitespace-nowrap">
                        {tr.entryTime}
                        {tr.exitTime ? ` → ${tr.exitTime}` : ''}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </section>

      {/* Isolation Note */}
      <div className="p-3.5 rounded-xl bg-[#080f1f] border border-slate-800/80 flex items-start gap-2.5 text-xs text-slate-400">
        <ShieldCheck size={16} className="text-sky-400 shrink-0 mt-0.5" />
        <div>
          <span className="font-semibold text-slate-200">Sandbox Isolation:</span> All trades executed here run strictly in local Paper Trading mode. Real Angel One SmartAPI orders, RMS margin, and the Daily Performance Summary (Angel One API records only) are never affected.
        </div>
      </div>
    </div>
  );
};
