import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  BarChart3,
  BriefcaseBusiness,
  CheckCircle2,
  Clock,
  FlaskConical,
  History,
  Play,
  Radar,
  RefreshCw,
  ShieldAlert,
  Target,
  TrendingDown,
  TrendingUp,
  Zap,
} from 'lucide-react';
import { PB_ICON_STROKE } from './ui/PremiumIcon';
import type {
  SensexBacktestResult,
  SensexDashboardData,
  SensexScannerSignal,
} from '../types/scanner';
import { authFetch, safeJsonResponse } from '../utils/authClient';
import { TradingModeBadge } from './TradingModeBadge';

interface SensexOptionsDashboardProps {
  compact?: boolean;
  onTradeChanged?: () => void;
}

type SensexSubView = 'scanner' | 'chain' | 'positions' | 'backtest';

function fmtInr(val: number, signed = false): string {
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

function fmtTimeShort(iso?: string | null): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleTimeString('en-IN', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
  } catch {
    return iso.slice(11, 19);
  }
}

export const SensexOptionsDashboard: React.FC<SensexOptionsDashboardProps> = ({
  compact = false,
  onTradeChanged,
}) => {
  const [data, setData] = useState<SensexDashboardData | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [selectedExpiry, setSelectedExpiry] = useState<string>('');
  const [activeView, setActiveView] = useState<SensexSubView>('scanner');
  const [executingSymbol, setExecutingSymbol] = useState<string | null>(null);
  const [closingTradeId, setClosingTradeId] = useState<string | null>(null);
  const [squaringOff, setSquaringOff] = useState<boolean>(false);
  const [runningBacktest, setRunningBacktest] = useState<boolean>(false);
  const [backtest, setBacktest] = useState<SensexBacktestResult | null>(null);
  const [showNoTradeList, setShowNoTradeList] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const loadDashboard = useCallback(
    async (opts?: { forceRefresh?: boolean; expiry?: string; silent?: boolean }) => {
      if (!opts?.silent) setRefreshing(true);
      try {
        const params = new URLSearchParams();
        if (opts?.forceRefresh) params.set('refresh', '1');
        const exp = opts?.expiry ?? selectedExpiry;
        if (exp) params.set('expiry', exp);
        const query = params.toString() ? `?${params.toString()}` : '';
        const res = await authFetch(`/api/sensex/dashboard${query}`);
        const json = await safeJsonResponse(res);
        if (!res.ok || !json?.success || !json.dashboard) {
          throw new Error(json?.error || 'Unable to load SENSEX Options dashboard.');
        }
        const next: SensexDashboardData = json.dashboard;
        setData(next);
        if (next.lastBacktest) setBacktest(next.lastBacktest);
        if (!selectedExpiry && next.contractMaster.selectedExpiry?.expiryRaw) {
          setSelectedExpiry(next.contractMaster.selectedExpiry.expiryRaw);
        }
      } catch (err: any) {
        if (!opts?.silent) {
          setFeedback({
            type: 'error',
            text: err?.message || 'Failed to sync BSE SENSEX Options data.',
          });
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [selectedExpiry]
  );

  // Initial load + strict 1-minute auto-refresh matching backend refresh cadence
  useEffect(() => {
    loadDashboard({ silent: false });
    const interval = setInterval(() => {
      loadDashboard({ silent: true });
    }, 60_000);
    return () => clearInterval(interval);
  }, [loadDashboard]);

  const handleExpiryChange = async (nextExpiry: string) => {
    setSelectedExpiry(nextExpiry);
    setFeedback(null);
    await loadDashboard({ expiry: nextExpiry, forceRefresh: true });
  };

  const handleManualRefresh = async () => {
    setFeedback(null);
    setRefreshing(true);
    try {
      const res = await authFetch('/api/sensex/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expiryRaw: selectedExpiry || undefined }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Refresh failed.');
      }
      setData(json.dashboard);
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Unable to refresh SENSEX data.' });
    } finally {
      setRefreshing(false);
    }
  };

  const handleExecute = async (sig: {
    signalId?: string;
    tradingsymbol: string;
    optionType: 'CE' | 'PE';
  }) => {
    setExecutingSymbol(sig.tradingsymbol);
    setFeedback(null);
    try {
      const res = await authFetch('/api/sensex/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          signalId: sig.signalId,
          tradingsymbol: sig.tradingsymbol,
        }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Order blocked by SENSEX risk rules.');
      }
      if (json.dashboard) setData(json.dashboard);
      const tr = json.trade;
      setFeedback({
        type: 'success',
        text: `${tr.executionMode === 'LIVE' ? 'LIVE BFO' : 'Paper'} BUY ${tr.tradingsymbol} (${tr.lots} lot · Qty ${tr.quantity}) @ ₹${Number(
          tr.entryPrice
        ).toFixed(2)} · SL ₹${Number(tr.stopLossPrice).toFixed(2)} · Tgt ₹${Number(
          tr.targetPrice
        ).toFixed(2)}`,
      });
      onTradeChanged?.();
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Failed to execute SENSEX order.' });
    } finally {
      setExecutingSymbol(null);
    }
  };

  const handleExitPosition = async (tradeId: string) => {
    setClosingTradeId(tradeId);
    setFeedback(null);
    try {
      const res = await authFetch('/api/sensex/close-position', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tradeId }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Unable to close SENSEX position.');
      }
      if (json.dashboard) setData(json.dashboard);
      setFeedback({
        type: 'success',
        text: `Closed ${json.trade.tradingsymbol} @ ₹${Number(json.trade.exitPrice).toFixed(2)} (${fmtInr(
          json.trade.netPnl,
          true
        )})`,
      });
      onTradeChanged?.();
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Exit failed.' });
    } finally {
      setClosingTradeId(null);
    }
  };

  const handleSquareOffAll = async () => {
    setSquaringOff(true);
    setFeedback(null);
    try {
      const res = await authFetch('/api/sensex/square-off', { method: 'POST' });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Square-off failed.');
      }
      if (json.dashboard) setData(json.dashboard);
      setFeedback({
        type: 'success',
        text: `Squared off ${json.closedCount} open SENSEX position(s).`,
      });
      onTradeChanged?.();
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Square-off failed.' });
    } finally {
      setSquaringOff(false);
    }
  };

  const handleRunBacktest = async () => {
    setRunningBacktest(true);
    setFeedback(null);
    try {
      const res = await authFetch('/api/sensex/backtest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Backtest failed.');
      }
      setBacktest(json.backtest);
      setActiveView('backtest');
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Backtest failed.' });
    } finally {
      setRunningBacktest(false);
    }
  };

  if (loading && !data) {
    return (
      <div className="rounded-xl bg-[#0D1322] border border-slate-800/80 p-8 flex items-center justify-center gap-2.5 text-xs text-slate-400">
        <RefreshCw size={15} strokeWidth={PB_ICON_STROKE} className="animate-spin text-orange-400" />
        <span>Loading BSE SENSEX Options live market data and contract master...</span>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="rounded-xl bg-[#0D1322] border border-slate-800/80 p-6 text-center space-y-3">
        <p className="text-xs text-slate-400">Unable to load BSE SENSEX Options right now.</p>
        <button
          type="button"
          onClick={handleManualRefresh}
          className="px-3.5 py-2 rounded-lg bg-orange-500 hover:bg-orange-400 text-slate-950 text-xs font-semibold cursor-pointer"
        >
          Retry Sync
        </button>
      </div>
    );
  }

  const { indexQuote, contractMaster, config, scanner, summary, openPositions, todayTrades, optionChain } =
    data;
  const spotUp = indexQuote.change >= 0;
  const isLiveMode = config.executionMode === 'LIVE';

  const renderSignalRows = (signals: SensexScannerSignal[], categoryLabel: 'BUY CE' | 'BUY PE') => {
    if (signals.length === 0) {
      return (
        <div className="px-5 py-5 text-xs text-slate-400">
          No qualified {categoryLabel} momentum setups on the current 1m &amp; 5m scan.
        </div>
      );
    }

    return (
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-800/80 text-[11px] text-slate-400">
            <tr>
              <th className="py-2.5 px-4 font-medium">Contract</th>
              <th className="py-2.5 px-3 font-medium text-right">Premium</th>
              <th className="py-2.5 px-3 font-medium text-right">Stop Loss</th>
              <th className="py-2.5 px-3 font-medium text-right">Target</th>
              <th className="py-2.5 px-3 font-medium text-right">Vol / OI Chg</th>
              <th className="py-2.5 px-3 font-medium text-right">Bid / Ask</th>
              <th className="py-2.5 px-4 font-medium text-right">Execute</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/60 font-mono">
            {signals.map((sig) => {
              const isCe = sig.optionType === 'CE';
              const disabled =
                !config.enabled ||
                Boolean(summary.tradingBlockedReason) ||
                executingSymbol === sig.tradingsymbol;
              return (
                <tr key={sig.signalId} className="hover:bg-slate-800/25 transition-colors">
                  <td className="py-3 px-4 font-sans whitespace-nowrap">
                    <div className="font-semibold text-white">{sig.tradingsymbol}</div>
                    <div className="text-[11px] text-slate-400">
                      {sig.moneyness} · {sig.expiryKind === 'MONTHLY' ? 'Monthly' : 'Weekly'} ·{' '}
                      {sig.suggestedLots} lot ({sig.quantity} qty) · 1m/5m OK
                    </div>
                  </td>
                  <td className="py-3 px-3 text-right tabular-nums whitespace-nowrap">
                    <div className="font-semibold text-white">₹{sig.currentPremium.toFixed(2)}</div>
                    <div className="text-[11px] text-sky-300">
                      LMT ₹{(sig.protectiveLimitPrice ?? sig.currentPremium).toFixed(2)}
                    </div>
                  </td>
                  <td className="py-3 px-3 text-right text-rose-400 tabular-nums whitespace-nowrap">
                    ₹{sig.stopLossPrice.toFixed(2)}
                  </td>
                  <td className="py-3 px-3 text-right text-emerald-400 tabular-nums whitespace-nowrap">
                    <div>₹{sig.targetPrice.toFixed(2)}</div>
                    {sig.partialTargetPrice ? (
                      <div className="text-[10px] text-slate-400">
                        50% @₹{sig.partialTargetPrice.toFixed(1)}
                      </div>
                    ) : null}
                  </td>
                  <td className="py-3 px-3 text-right tabular-nums whitespace-nowrap">
                    <div className="text-slate-200">{sig.volume.toLocaleString('en-IN')}</div>
                    <div
                      className={`text-[11px] ${
                        sig.oiChangePct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      OI {sig.oiChangePct >= 0 ? '+' : ''}
                      {sig.oiChangePct.toFixed(1)}%
                    </div>
                  </td>
                  <td className="py-3 px-3 text-right tabular-nums whitespace-nowrap">
                    <div className="text-slate-300">
                      {sig.bidPrice.toFixed(1)} / {sig.askPrice.toFixed(1)}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {(sig.spreadPoints ?? Math.max(0, sig.askPrice - sig.bidPrice)).toFixed(2)} pt ({sig.spreadPct.toFixed(1)}%)
                    </div>
                  </td>
                  <td className="py-3 px-4 text-right font-sans whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => handleExecute(sig)}
                      disabled={disabled}
                      className={`min-h-[34px] px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed transition-colors ${
                        isCe
                          ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'
                          : 'bg-rose-500 hover:bg-rose-400 text-white'
                      }`}
                    >
                      <Zap size={12} strokeWidth={2} />
                      <span>
                        {executingSymbol === sig.tradingsymbol
                          ? 'Placing...'
                          : isLiveMode
                          ? `LIVE ${categoryLabel}`
                          : `Paper ${categoryLabel}`}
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
  };

  return (
    <div className="space-y-5">
      {/* Top BSE SENSEX Live Index & Contract Master Strip */}
      <section className="rounded-xl bg-[#0D1322] border border-slate-800/80 p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
              <span className="font-semibold text-white">BSE SENSEX OPTIONS</span>
              <span aria-hidden="true">·</span>
              <span>BFO Segment</span>
              <span aria-hidden="true">·</span>
              <TradingModeBadge mode={config.executionMode} compact />
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                Lot {contractMaster.activeLotSize} · Auto-refresh 60s
              </span>
            </div>

            <div className="flex flex-wrap items-baseline gap-3 pt-1 font-mono tabular-nums">
              <span className="text-2xl sm:text-3xl font-bold text-white tracking-tight">
                {indexQuote.ltp.toLocaleString('en-IN', {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}
              </span>
              <span
                className={`inline-flex items-center gap-1 text-sm font-semibold ${
                  spotUp ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {spotUp ? (
                  <TrendingUp size={15} strokeWidth={PB_ICON_STROKE} />
                ) : (
                  <TrendingDown size={15} strokeWidth={PB_ICON_STROKE} />
                )}
                <span>
                  {spotUp ? '+' : ''}
                  {indexQuote.change.toFixed(2)} ({spotUp ? '+' : ''}
                  {indexQuote.changePercent.toFixed(2)}%)
                </span>
              </span>
              <span className="text-xs text-slate-400">
                ATM <strong className="text-slate-100">{indexQuote.atmStrike}</strong> · 1m{' '}
                <strong
                  className={
                    indexQuote.trend1m === 'BULLISH'
                      ? 'text-emerald-400'
                      : indexQuote.trend1m === 'BEARISH'
                      ? 'text-rose-400'
                      : 'text-slate-300'
                  }
                >
                  {indexQuote.trend1m}
                </strong>{' '}
                · 5m{' '}
                <strong
                  className={
                    indexQuote.trend5m === 'BULLISH'
                      ? 'text-emerald-400'
                      : indexQuote.trend5m === 'BEARISH'
                      ? 'text-rose-400'
                      : 'text-slate-300'
                  }
                >
                  {indexQuote.trend5m}
                </strong>
              </span>
            </div>
            {indexQuote.indicators && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-[11px] font-mono text-slate-400 tabular-nums">
                <span>
                  5m EMA9/21:{' '}
                  <strong className="text-slate-200">
                    {indexQuote.indicators.ema9_5m.toFixed(0)}/{indexQuote.indicators.ema21_5m.toFixed(0)}
                  </strong>
                </span>
                <span>
                  VWAP:{' '}
                  <strong
                    className={
                      indexQuote.ltp >= indexQuote.indicators.vwap_5m
                        ? 'text-emerald-400'
                        : 'text-rose-400'
                    }
                  >
                    {indexQuote.indicators.vwap_5m.toFixed(0)}
                  </strong>
                </span>
                <span>
                  ADX(14):{' '}
                  <strong
                    className={
                      indexQuote.indicators.adx14 >= (config.adxMinThreshold ?? 18)
                        ? 'text-emerald-400'
                        : 'text-amber-400'
                    }
                  >
                    {indexQuote.indicators.adx14.toFixed(1)}
                  </strong>
                </span>
                <span>
                  RSI(14): <strong className="text-slate-200">{indexQuote.indicators.rsi14.toFixed(1)}</strong>
                </span>
                <span>
                  Vol:{' '}
                  <strong
                    className={
                      indexQuote.indicators.volumeRatio20 >= (config.volumeMultiplierMin ?? 1.2)
                        ? 'text-emerald-400'
                        : 'text-slate-300'
                    }
                  >
                    {indexQuote.indicators.volumeRatio20.toFixed(2)}x
                  </strong>
                </span>
                <span>
                  ATR(14): <strong className="text-slate-200">{indexQuote.indicators.atr14.toFixed(1)}</strong>
                </span>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <select
              aria-label="Select SENSEX Expiry"
              value={selectedExpiry || contractMaster.selectedExpiry?.expiryRaw || ''}
              onChange={(e) => handleExpiryChange(e.target.value)}
              className="h-9 px-3 rounded-lg bg-[#070B14] border border-slate-700 text-xs text-slate-100 font-mono focus:outline-none focus:border-orange-500 cursor-pointer"
            >
              {contractMaster.availableExpiries.map((exp) => (
                <option key={exp.expiryRaw} value={exp.expiryRaw}>
                  {exp.expiryLabel}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={handleManualRefresh}
              disabled={refreshing}
              className="h-9 px-3 rounded-lg border border-slate-700 bg-[#070B14] hover:bg-slate-800 text-xs font-medium text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
            >
              <RefreshCw
                size={13}
                strokeWidth={PB_ICON_STROKE}
                className={refreshing ? 'animate-spin text-orange-400' : ''}
              />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* Flat 4-Column Subscriber Risk & P&L Strip */}
        <div className="mt-4 pt-4 border-t border-slate-800/70 grid grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
          <div>
            <div className="text-[11px] text-slate-500">Your SENSEX Live P&amp;L</div>
            <div
              className={`font-mono text-lg font-bold tabular-nums mt-0.5 ${
                summary.liveNetPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              {fmtInr(summary.liveNetPnl, true)}
            </div>
            <div className="text-[11px] text-slate-500 font-mono tabular-nums">
              Realized {fmtInr(summary.realizedPnl, true)} · Open {fmtInr(summary.unrealizedPnl, true)}
            </div>
          </div>

          <div>
            <div className="text-[11px] text-slate-500">Open Positions / Trades</div>
            <div className="font-mono text-lg font-bold text-white tabular-nums mt-0.5">
              {summary.openPositionsCount}/{config.maxOpenPositions}
              <span className="text-xs font-normal text-slate-400 ml-2">
                Today {summary.todayTradesCount}/{config.maxDailyTrades}
              </span>
            </div>
            <div className="text-[11px] text-slate-500 font-mono tabular-nums">
              {summary.winningTrades}W / {summary.losingTrades}L · {summary.remainingTrades} left
            </div>
          </div>

          <div>
            <div className="text-[11px] text-slate-500">Risk &amp; BFO Execution</div>
            <div className="font-mono text-sm font-semibold text-slate-100 tabular-nums mt-1">
              {config.slMode === 'ATR_1X' ? '1.0x ATR(14) SL' : `${config.fixedSlPoints ?? 20}pt SL`} · BFO LIMIT
            </div>
            <div className="text-[11px] text-slate-500 font-mono tabular-nums">
              TSL +1R BE / +1.5R EMA9 · {config.partialExitEnabled ? '50% @1.5R' : 'Full Trail'}
            </div>
          </div>

          <div>
            <div className="text-[11px] text-slate-500">Scalping Windows (IST)</div>
            <div className="font-mono text-sm font-semibold text-slate-100 tabular-nums mt-1">
              09:20–11:45 &amp; 13:15–15:10
            </div>
            <div className="text-[11px] text-slate-500 font-mono tabular-nums">
              Hard Square-Off 15:15 · Cooldown {config.postSlCooldownMinutes ?? 7}m
            </div>
          </div>
        </div>
      </section>

      {feedback && (
        <div
          className={`rounded-xl px-4 py-2.5 border text-xs font-medium flex items-center justify-between gap-2 ${
            feedback.type === 'success'
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
              : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="opacity-70 hover:opacity-100 px-1 cursor-pointer"
          >
            ×
          </button>
        </div>
      )}

      {summary.tradingBlockedReason && (
        <div className="rounded-xl px-4 py-2.5 bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs flex flex-wrap items-center gap-2">
          <ShieldAlert size={15} strokeWidth={PB_ICON_STROKE} className="shrink-0 text-amber-400" />
          {summary.tradingBlockedTag && (
            <span className="font-mono text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-400/40 text-amber-200">
              {summary.tradingBlockedTag}
            </span>
          )}
          <span>{summary.tradingBlockedReason}</span>
        </div>
      )}

      {/* Segmented Workspace Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex items-center p-1 rounded-lg bg-[#0D1322] border border-slate-800/80 text-xs overflow-x-auto">
          {(
            [
              {
                id: 'scanner',
                label: `Smart Scanner (${scanner.buyCeSignals.length + scanner.buyPeSignals.length})`,
                icon: Radar,
              },
              { id: 'chain', label: `Option Chain (${optionChain.length})`, icon: BarChart3 },
              {
                id: 'positions',
                label: `Positions & History (${openPositions.length}/${todayTrades.length})`,
                icon: BriefcaseBusiness,
              },
              { id: 'backtest', label: 'Backtesting', icon: FlaskConical },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveView(tab.id)}
                className={`px-3 py-1.5 rounded-md font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
                  activeView === tab.id
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Icon size={13} strokeWidth={PB_ICON_STROKE} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2 text-[11px] text-slate-400 font-mono tabular-nums">
          <Clock size={12} strokeWidth={PB_ICON_STROKE} />
          <span>Updated {fmtTimeShort(data.lastRefreshedAt)}</span>
          <span aria-hidden="true">·</span>
          <span>
            {contractMaster.loaded
              ? `${contractMaster.verifiedBfoContracts} BSE BFO contracts`
              : 'Paper fallback chain'}
          </span>
        </div>
      </div>

      {/* VIEW 1: SMART OPTIONS SCANNER (BUY CE / BUY PE / NO TRADE) */}
      {activeView === 'scanner' && (
        <div className="space-y-4">
          {/* BUY CE */}
          <section className="rounded-xl bg-[#0D1322] border border-slate-800/80 overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-800/80 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs">
                <TrendingUp size={15} strokeWidth={PB_ICON_STROKE} className="text-emerald-400" />
                <h3 className="font-display font-semibold text-white">BUY CE · Call Momentum Signals</h3>
                <span className="font-mono text-emerald-400 tabular-nums">
                  ({scanner.buyCeSignals.length})
                </span>
              </div>
              <span className="text-[11px] text-slate-400">
                Pref: {config.strikePreference} · Dir: {config.directionMode}
              </span>
            </div>
            {renderSignalRows(scanner.buyCeSignals, 'BUY CE')}
          </section>

          {/* BUY PE */}
          <section className="rounded-xl bg-[#0D1322] border border-slate-800/80 overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-800/80 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs">
                <TrendingDown size={15} strokeWidth={PB_ICON_STROKE} className="text-rose-400" />
                <h3 className="font-display font-semibold text-white">BUY PE · Put Momentum Signals</h3>
                <span className="font-mono text-rose-400 tabular-nums">
                  ({scanner.buyPeSignals.length})
                </span>
              </div>
              <span className="text-[11px] text-slate-400">
                Min Vol {config.minVolume.toLocaleString('en-IN')} · Max Spread {config.maxSpreadPct}%
              </span>
            </div>
            {renderSignalRows(scanner.buyPeSignals, 'BUY PE')}
          </section>

          {/* NO TRADE */}
          <section className="rounded-xl bg-[#0D1322] border border-slate-800/80 overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-800/80 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs">
                <Activity size={15} strokeWidth={PB_ICON_STROKE} className="text-slate-400" />
                <h3 className="font-display font-semibold text-slate-200">
                  NO TRADE · Filtered Out Contracts
                </h3>
                <span className="font-mono text-slate-400 tabular-nums">
                  ({scanner.noTradeSignals.length})
                </span>
              </div>
              <button
                type="button"
                onClick={() => setShowNoTradeList((v) => !v)}
                className="text-xs font-medium text-orange-400 hover:text-orange-300 cursor-pointer"
              >
                {showNoTradeList ? 'Hide details' : 'Show filtered strikes'}
              </button>
            </div>
            {showNoTradeList && (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-800/80 text-[11px] text-slate-400">
                    <tr>
                      <th className="py-2 px-4 font-medium">Contract</th>
                      <th className="py-2 px-3 font-medium">Reason Tag</th>
                      <th className="py-2 px-3 font-medium text-right">Premium</th>
                      <th className="py-2 px-3 font-medium text-right">OI Chg</th>
                      <th className="py-2 px-3 font-medium text-right">Spread</th>
                      <th className="py-2 px-4 font-medium">Filter Reason</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60 font-mono">
                    {scanner.noTradeSignals.slice(0, compact ? 6 : 12).map((sig) => (
                      <tr key={sig.signalId} className="text-slate-400">
                        <td className="py-2 px-4 font-sans text-slate-200 whitespace-nowrap">
                          {sig.tradingsymbol}{' '}
                          <span className="text-[11px] text-slate-500">({sig.moneyness})</span>
                        </td>
                        <td className="py-2 px-3 whitespace-nowrap">
                          <span className="inline-block px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-500/15 border border-amber-500/30 text-amber-300">
                            {sig.reasonTag || 'SKIPPED_LOW_SCORE'}
                          </span>
                        </td>
                        <td className="py-2 px-3 text-right tabular-nums">
                          ₹{sig.currentPremium.toFixed(2)}
                        </td>
                        <td className="py-2 px-3 text-right tabular-nums">
                          {sig.oiChangePct >= 0 ? '+' : ''}
                          {sig.oiChangePct.toFixed(1)}%
                        </td>
                        <td className="py-2 px-3 text-right tabular-nums">
                          {(sig.spreadPoints ?? Math.max(0, sig.askPrice - sig.bidPrice)).toFixed(2)} pt ({sig.spreadPct.toFixed(1)}%)
                        </td>
                        <td className="py-2 px-4 font-sans text-[11px] text-slate-400">
                          {sig.rejectionReasons.slice(0, 2).join(' · ') || 'Momentum threshold not met'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {/* VIEW 2: LIVE BSE SENSEX OPTION CHAIN */}
      {activeView === 'chain' && (
        <section className="rounded-xl bg-[#0D1322] border border-slate-800/80 overflow-hidden">
          <div className="px-5 py-3 border-b border-slate-800/80 flex items-center justify-between gap-2 text-xs">
            <h3 className="font-display font-semibold text-white">
              BSE SENSEX Option Chain · {contractMaster.selectedExpiry?.expiryLabel || 'Nearest Expiry'}
            </h3>
            <span className="font-mono text-slate-400 tabular-nums">
              Spot {indexQuote.ltp.toFixed(2)} · ATM {indexQuote.atmStrike}
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs font-mono tabular-nums">
              <thead className="border-b border-slate-800/80 text-[11px] text-slate-400 font-sans">
                <tr>
                  <th className="py-2.5 px-3 text-right">CE OI (Chg%)</th>
                  <th className="py-2.5 px-3 text-right">CE Vol</th>
                  <th className="py-2.5 px-3 text-right">CE Bid/Ask</th>
                  <th className="py-2.5 px-3 text-right">CE LTP</th>
                  <th className="py-2.5 px-3 text-center bg-slate-900/60 text-white">Strike</th>
                  <th className="py-2.5 px-3 text-left">PE LTP</th>
                  <th className="py-2.5 px-3 text-left">PE Bid/Ask</th>
                  <th className="py-2.5 px-3 text-left">PE Vol</th>
                  <th className="py-2.5 px-3 text-left">PE OI (Chg%)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {optionChain.map((row) => (
                  <tr
                    key={row.strike}
                    className={
                      row.isAtm
                        ? 'bg-orange-500/10 hover:bg-orange-500/15'
                        : 'hover:bg-slate-800/25'
                    }
                  >
                    <td className="py-2.5 px-3 text-right text-slate-300 whitespace-nowrap">
                      {row.ce ? (
                        <>
                          <span>{row.ce.openInterest.toLocaleString('en-IN')}</span>
                          <span
                            className={`ml-1 text-[10px] ${
                              row.ce.oiChangePct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {row.ce.oiChangePct >= 0 ? '+' : ''}
                            {row.ce.oiChangePct.toFixed(1)}%
                          </span>
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-right text-slate-400 whitespace-nowrap">
                      {row.ce ? row.ce.volume.toLocaleString('en-IN') : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right text-slate-400 whitespace-nowrap">
                      {row.ce ? `${row.ce.bidPrice.toFixed(1)}/${row.ce.askPrice.toFixed(1)}` : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                      {row.ce ? (
                        <button
                          type="button"
                          onClick={() =>
                            handleExecute({
                              tradingsymbol: row.ce!.contract.tradingsymbol,
                              optionType: 'CE',
                            })
                          }
                          disabled={executingSymbol === row.ce.contract.tradingsymbol || !config.enabled}
                          title={`Buy ${row.ce.contract.tradingsymbol}`}
                          className="font-semibold text-emerald-400 hover:underline cursor-pointer disabled:opacity-40"
                        >
                          ₹{row.ce.ltp.toFixed(2)}
                        </button>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-center font-bold text-white bg-slate-900/60 whitespace-nowrap">
                      {row.strike}
                      {row.isAtm && (
                        <span className="ml-1 font-sans text-[10px] text-orange-400">ATM</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-left whitespace-nowrap">
                      {row.pe ? (
                        <button
                          type="button"
                          onClick={() =>
                            handleExecute({
                              tradingsymbol: row.pe!.contract.tradingsymbol,
                              optionType: 'PE',
                            })
                          }
                          disabled={executingSymbol === row.pe.contract.tradingsymbol || !config.enabled}
                          title={`Buy ${row.pe.contract.tradingsymbol}`}
                          className="font-semibold text-rose-400 hover:underline cursor-pointer disabled:opacity-40"
                        >
                          ₹{row.pe.ltp.toFixed(2)}
                        </button>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-left text-slate-400 whitespace-nowrap">
                      {row.pe ? `${row.pe.bidPrice.toFixed(1)}/${row.pe.askPrice.toFixed(1)}` : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-left text-slate-400 whitespace-nowrap">
                      {row.pe ? row.pe.volume.toLocaleString('en-IN') : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-left text-slate-300 whitespace-nowrap">
                      {row.pe ? (
                        <>
                          <span>{row.pe.openInterest.toLocaleString('en-IN')}</span>
                          <span
                            className={`ml-1 text-[10px] ${
                              row.pe.oiChangePct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {row.pe.oiChangePct >= 0 ? '+' : ''}
                            {row.pe.oiChangePct.toFixed(1)}%
                          </span>
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* VIEW 3: SUBSCRIBER'S OWN OPEN POSITIONS & DAILY TRADE HISTORY */}
      {activeView === 'positions' && (
        <div className="space-y-4">
          {/* Open Positions */}
          <section className="rounded-xl bg-[#0D1322] border border-slate-800/80 overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-800/80 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs">
                <BriefcaseBusiness size={15} strokeWidth={PB_ICON_STROKE} className="text-orange-400" />
                <h3 className="font-display font-semibold text-white">
                  Your Open SENSEX Positions ({openPositions.length})
                </h3>
              </div>
              {openPositions.length > 0 && (
                <button
                  type="button"
                  onClick={handleSquareOffAll}
                  disabled={squaringOff}
                  className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  {squaringOff ? 'Squaring Off...' : 'Square-Off All'}
                </button>
              )}
            </div>

            {openPositions.length === 0 ? (
              <div className="px-5 py-6 text-xs text-slate-400">
                No open SENSEX positions right now. Qualified signals from the Smart Scanner can be executed in{' '}
                {isLiveMode ? 'LIVE BFO' : 'Paper Trading'} mode.
              </div>
            ) : (
              <div className="divide-y divide-slate-800/70">
                {openPositions.map((pos) => (
                  <div
                    key={pos.id}
                    className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2 text-sm">
                        <span className="font-semibold text-white">{pos.tradingsymbol}</span>
                        <span className="font-mono text-xs text-emerald-400 font-semibold">
                          BUY {pos.optionType}
                        </span>
                        <span className="font-mono text-xs text-slate-400 tabular-nums">
                          · {pos.lots} lot ({pos.quantity} qty) · {pos.orderStatus}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-xs tabular-nums text-slate-400">
                        <span>
                          Entry <strong className="text-slate-100">₹{pos.entryPrice.toFixed(2)}</strong>
                        </span>
                        <span>
                          Premium <strong className="text-white">₹{pos.currentPremium.toFixed(2)}</strong>
                        </span>
                        <span className={pos.trailingSlActive ? 'text-amber-400 font-semibold' : 'text-rose-400'}>
                          <ShieldAlert size={11} className="inline mr-1" />
                          {pos.trailingSlActive ? 'Trailing SL' : 'SL'} ₹{pos.stopLossPrice.toFixed(2)}
                        </span>
                        <span className="text-emerald-400">
                          <Target size={11} className="inline mr-1" />
                          Target ₹{pos.targetPrice.toFixed(2)}
                        </span>
                        {pos.brokerOrderId && (
                          <span className="text-slate-500">Order #{pos.brokerOrderId}</span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-between sm:justify-end gap-4 shrink-0">
                      <div className="font-mono tabular-nums text-right">
                        <div
                          className={`text-sm font-bold ${
                            pos.netPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {fmtInr(pos.netPnl, true)}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {pos.pnlPercent >= 0 ? '+' : ''}
                          {pos.pnlPercent.toFixed(1)}%
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleExitPosition(pos.id)}
                        disabled={closingTradeId === pos.id}
                        className="px-3 py-1.5 rounded-lg border border-rose-500/40 text-rose-300 hover:bg-rose-500/15 text-xs font-semibold cursor-pointer disabled:opacity-50"
                      >
                        {closingTradeId === pos.id ? 'Exiting...' : 'Exit'}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Daily Trade History */}
          <section className="rounded-xl bg-[#0D1322] border border-slate-800/80 overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-800/80 flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2">
                <History size={15} strokeWidth={PB_ICON_STROKE} className="text-slate-400" />
                <h3 className="font-display font-semibold text-white">
                  Your SENSEX Daily Trade History ({todayTrades.length})
                </h3>
              </div>
              <span className="text-[11px] text-slate-500">Private to your account</span>
            </div>

            {todayTrades.length === 0 ? (
              <div className="px-5 py-6 text-xs text-slate-400">
                No SENSEX trades executed today.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-800/80 text-[11px] text-slate-400">
                    <tr>
                      <th className="py-2.5 px-4 font-medium">Contract</th>
                      <th className="py-2.5 px-3 font-medium">Mode / Order ID</th>
                      <th className="py-2.5 px-3 font-medium text-right">Entry → Exit</th>
                      <th className="py-2.5 px-3 font-medium">Status</th>
                      <th className="py-2.5 px-4 font-medium text-right">Net P&amp;L</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60 font-mono">
                    {todayTrades.map((tr) => (
                      <tr key={tr.id} className="hover:bg-slate-800/25">
                        <td className="py-2.5 px-4 font-sans whitespace-nowrap">
                          <div className="font-semibold text-white">{tr.tradingsymbol}</div>
                          <div className="text-[11px] text-slate-500 font-mono">
                            {fmtTimeShort(tr.entryTime)} · Qty {tr.quantity}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-slate-400 whitespace-nowrap">
                          <div>{tr.executionMode === 'LIVE' ? 'LIVE BFO' : 'PAPER'}</div>
                          <div className="text-[11px] text-slate-500">{tr.brokerOrderId || '—'}</div>
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums text-slate-200 whitespace-nowrap">
                          ₹{tr.entryPrice.toFixed(2)}
                          {tr.exitPrice !== null ? ` → ₹${tr.exitPrice.toFixed(2)}` : ''}
                        </td>
                        <td className="py-2.5 px-3 font-sans whitespace-nowrap">
                          <span
                            className={
                              tr.status === 'TARGET_HIT'
                                ? 'text-emerald-400 font-medium'
                                : tr.status === 'SL_HIT' || tr.status === 'REJECTED'
                                ? 'text-rose-400 font-medium'
                                : tr.status === 'TRAILING_SL_HIT'
                                ? 'text-amber-300 font-medium'
                                : 'text-slate-300'
                            }
                          >
                            {tr.status.replace(/_/g, ' ')}
                          </span>
                        </td>
                        <td
                          className={`py-2.5 px-4 text-right font-semibold tabular-nums whitespace-nowrap ${
                            tr.netPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {fmtInr(tr.netPnl, true)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {/* VIEW 4: SENSEX CE/PE INTRADAY BACKTESTING */}
      {activeView === 'backtest' && (
        <section className="rounded-xl bg-[#0D1322] border border-slate-800/80 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-display text-sm font-semibold text-white">
                SENSEX CE/PE Intraday Strategy Backtester
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Tests 5-minute breakout momentum, ATM strike selection, ₹{config.riskPerTradeInr.toLocaleString('en-IN')} risk/trade, 1:{config.riskRewardRatio} RR, trailing SL, and mandatory EOD square-off.
              </p>
            </div>
            <button
              type="button"
              onClick={handleRunBacktest}
              disabled={runningBacktest}
              className="h-9 px-4 rounded-lg bg-orange-500 hover:bg-orange-400 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {runningBacktest ? (
                <RefreshCw size={13} className="animate-spin" />
              ) : (
                <Play size={13} />
              )}
              <span>{runningBacktest ? 'Running...' : 'Run Intraday Backtest'}</span>
            </button>
          </div>

          {!backtest ? (
            <div className="py-6 text-xs text-slate-400 text-center border-t border-slate-800/70">
              Click <strong>Run Intraday Backtest</strong> to evaluate SENSEX CE/PE rules against the latest intraday candles.
            </div>
          ) : (
            <div className="space-y-4 border-t border-slate-800/70 pt-4">
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-4 font-mono tabular-nums text-xs">
                <div>
                  <div className="font-sans text-[11px] text-slate-500">Net Simulated P&amp;L</div>
                  <div
                    className={`text-base font-bold mt-0.5 ${
                      backtest.netPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {fmtInr(backtest.netPnl, true)}
                  </div>
                </div>
                <div>
                  <div className="font-sans text-[11px] text-slate-500">Win Rate</div>
                  <div className="text-base font-bold text-white mt-0.5">
                    {backtest.winRatePct.toFixed(1)}%
                  </div>
                </div>
                <div>
                  <div className="font-sans text-[11px] text-slate-500">Trades (W / L)</div>
                  <div className="text-base font-bold text-white mt-0.5">
                    {backtest.totalTrades} ({backtest.winningTrades}/{backtest.losingTrades})
                  </div>
                </div>
                <div>
                  <div className="font-sans text-[11px] text-slate-500">Max Drawdown</div>
                  <div className="text-base font-bold text-rose-400 mt-0.5">
                    {fmtInr(backtest.maxDrawdownInr)}
                  </div>
                </div>
                <div>
                  <div className="font-sans text-[11px] text-slate-500">Profit Factor</div>
                  <div className="text-base font-bold text-emerald-400 mt-0.5">
                    {backtest.profitFactor.toFixed(2)}
                  </div>
                </div>
              </div>

              <div className="text-[11px] text-slate-500">
                Source: {backtest.source} · {backtest.candlesAnalyzed} candles · Lot Size {backtest.lotSize}
              </div>

              {backtest.trades.length > 0 && (
                <div className="overflow-x-auto border-t border-slate-800/70">
                  <table className="w-full text-left text-xs font-mono tabular-nums">
                    <thead className="border-b border-slate-800/80 text-[11px] text-slate-400 font-sans">
                      <tr>
                        <th className="py-2 px-3">Time</th>
                        <th className="py-2 px-3">Option</th>
                        <th className="py-2 px-3 text-right">Entry</th>
                        <th className="py-2 px-3 text-right">Exit</th>
                        <th className="py-2 px-3">Outcome</th>
                        <th className="py-2 px-3 text-right">Net P&amp;L</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60">
                      {backtest.trades.map((bt, idx) => (
                        <tr key={`${bt.timestamp}_${idx}`}>
                          <td className="py-2 px-3 text-slate-400">{fmtTimeShort(bt.timestamp)}</td>
                          <td className="py-2 px-3 text-white">
                            SENSEX {bt.strike} {bt.optionType}
                          </td>
                          <td className="py-2 px-3 text-right">₹{bt.entryPremium.toFixed(2)}</td>
                          <td className="py-2 px-3 text-right">₹{bt.exitPremium.toFixed(2)}</td>
                          <td className="py-2 px-3 font-sans text-slate-300">
                            {bt.outcome.replace(/_/g, ' ')}
                          </td>
                          <td
                            className={`py-2 px-3 text-right font-semibold ${
                              bt.netPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {fmtInr(bt.netPnl, true)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
};
