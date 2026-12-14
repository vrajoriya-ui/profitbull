import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Layers,
  RefreshCw,
  ShieldAlert,
  TrendingDown,
  TrendingUp,
  WifiOff,
  XCircle,
  Zap,
} from 'lucide-react';
import type { Nifty50SectorOptionsDashboard } from '../types/scanner';
import { authFetch, safeJsonResponse } from '../utils/authClient';

interface Nifty50SectorOptionsPanelProps {
  onTradeChanged?: () => void;
}

function fmtInr(val: number, signed = false): string {
  const abs = Math.abs(val).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (signed) {
    if (val > 0) return `+₹${abs}`;
    if (val < 0) return `-₹${abs}`;
  }
  return `₹${abs}`;
}

export const Nifty50SectorOptionsPanel: React.FC<Nifty50SectorOptionsPanelProps> = ({
  onTradeChanged,
}) => {
  const [dashboard, setDashboard] = useState<Nifty50SectorOptionsDashboard | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [connectionWarning, setConnectionWarning] = useState<string | null>(null);
  const [executingSymbol, setExecutingSymbol] = useState<string | null>(null);
  const [closingId, setClosingId] = useState<string | null>(null);
  const [squaringOff, setSquaringOff] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const hasValidDataRef = useRef(false);

  const loadDashboard = useCallback(async (forceRefresh = false) => {
    if (forceRefresh) setRefreshing(true);
    try {
      const url = forceRefresh
        ? '/api/nifty50-sector-options/dashboard?refresh=true'
        : '/api/nifty50-sector-options/dashboard';
      const res = await authFetch(url, { cache: 'no-store' });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success || !json?.dashboard || !json.dashboard.marketTrend) {
        throw new Error(json?.error || `HTTP ${res.status}`);
      }
      hasValidDataRef.current = true;
      setDashboard(json.dashboard);
      setConnectionWarning(null);
    } catch (err: any) {
      const msg = err?.message || 'Temporary sync issue';
      if (hasValidDataRef.current) {
        // Preserve existing valid UI state and show subtle connection warning
        setConnectionWarning(`Live sync paused (${msg}). Showing last verified state.`);
      } else {
        setConnectionWarning(`Unable to load Nifty 50 Sector Options module: ${msg}`);
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadDashboard(false);
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible' && navigator.onLine !== false) {
        loadDashboard(false);
      }
    }, 10_000);
    return () => window.clearInterval(id);
  }, [loadDashboard]);

  const handleExecute = async (symbol: string) => {
    setExecutingSymbol(symbol);
    setFeedback(null);
    try {
      const res = await authFetch('/api/nifty50-sector-options/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Order execution rejected.');
      }
      if (json.dashboard) setDashboard(json.dashboard);
      setFeedback({
        type: 'success',
        text: `Executed ${json.position.initialLots} Lots (${json.position.initialQuantity} qty) ${json.position.contractSymbol} @ ₹${json.position.optionEntryPrice.toFixed(2)}. 2R Target: ₹${json.position.underlyingTarget1_2R.toFixed(2)}.`,
      });
      onTradeChanged?.();
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Execution failed.' });
    } finally {
      setExecutingSymbol(null);
    }
  };

  const handleClosePosition = async (positionId: string) => {
    setClosingId(positionId);
    setFeedback(null);
    try {
      const res = await authFetch('/api/nifty50-sector-options/close', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ positionId }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Failed to close position.');
      }
      if (json.dashboard) setDashboard(json.dashboard);
      setFeedback({
        type: 'success',
        text: `Closed ${json.position.contractSymbol}. Realized Net P&L: ${fmtInr(json.position.netPnlInr, true)}.`,
      });
      onTradeChanged?.();
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Unable to close position.' });
    } finally {
      setClosingId(null);
    }
  };

  const handleSquareOffAll = async () => {
    setSquaringOff(true);
    setFeedback(null);
    try {
      const res = await authFetch('/api/nifty50-sector-options/square-off', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Square-off failed.');
      }
      if (json.dashboard) setDashboard(json.dashboard);
      setFeedback({
        type: 'success',
        text: `Squared off ${json.result?.closedCount ?? 0} position(s) & cancelled ${json.result?.cancelledTriggersCount ?? 0} pending trigger(s).`,
      });
      onTradeChanged?.();
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Square-off failed.' });
    } finally {
      setSquaringOff(false);
    }
  };

  if (loading && !dashboard) {
    return (
      <div className="rounded-xl bg-[#0D1322] border border-slate-800/80 p-8 flex items-center justify-center gap-2 text-xs text-slate-400">
        <RefreshCw size={14} className="animate-spin text-emerald-400" />
        <span>Scanning Nifty 50 Bias, 9 NSE Sectors &amp; 5m Lowest-Volume Pullback Setups...</span>
      </div>
    );
  }

  if (!dashboard) {
    return (
      <div className="rounded-xl bg-[#0D1322] border border-amber-500/30 p-6 text-center space-y-3">
        <AlertTriangle size={22} className="text-amber-400 mx-auto" />
        <p className="text-xs text-slate-300">{connectionWarning || 'Unable to load module.'}</p>
        <button
          type="button"
          onClick={() => loadDashboard(true)}
          className="px-3 py-1.5 rounded-lg bg-emerald-500 text-slate-950 text-xs font-bold cursor-pointer"
        >
          Retry Scan
        </button>
      </div>
    );
  }

  const { marketTrend, sectors, candidates, openPositions, pendingTriggers, summary, config } =
    dashboard;

  const biasTone =
    marketTrend.bias === 'BULLISH'
      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
      : marketTrend.bias === 'BEARISH'
      ? 'border-rose-500/40 bg-rose-500/10 text-rose-300'
      : 'border-amber-500/40 bg-amber-500/10 text-amber-300';

  return (
    <div className="space-y-4">
      {/* Subtle Connection Warning Banner (Preserves Last Valid UI State) */}
      {connectionWarning && (
        <div className="rounded-lg px-3 py-2 bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <WifiOff size={13} className="text-amber-400 shrink-0" />
            <span>{connectionWarning}</span>
          </div>
          <button
            type="button"
            onClick={() => loadDashboard(true)}
            className="text-[11px] font-semibold text-amber-300 hover:text-white underline cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {feedback && (
        <div
          className={`rounded-lg px-3 py-2 text-xs flex items-center justify-between gap-2 border ${
            feedback.type === 'success'
              ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-200'
              : 'bg-rose-500/10 border-rose-500/35 text-rose-200'
          }`}
        >
          <span className="flex items-center gap-2">
            {feedback.type === 'success' ? (
              <CheckCircle2 size={14} className="text-emerald-400 shrink-0" />
            ) : (
              <XCircle size={14} className="text-rose-400 shrink-0" />
            )}
            {feedback.text}
          </span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-slate-400 hover:text-white cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Header + 09:15-09:25 AM Market Trend Filter */}
      <div className="rounded-xl bg-[#0D1322] border border-slate-800/80 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Layers size={16} className="text-emerald-400" />
              <h3 className="text-sm font-bold text-white">
                Nifty 50 Sector-Aligned ATM Stock Options Engine
              </h3>
              <span className="px-2 py-0.5 rounded bg-slate-800 text-[10px] font-mono text-slate-300">
                {dashboard.globalTradingMode} MODE
              </span>
              <span className="px-2 py-0.5 rounded bg-slate-800/80 text-[10px] font-mono text-slate-400">
                Min {config.requestedLots} Lots (Even) · 2R 50% + BE Trail · EOD {summary.eodSquareOffTimeIst} IST
              </span>
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5">
              9:15–9:25 AM Nifty Bias → Top {config.topSectorCount} Aligned Sectors → 0.5%–5% Momentum Filter → Post-9:25 5m Lowest-Volume Pullback/Bounce → Current-Month ATM CE/PE
            </p>
          </div>

          <div className="flex items-center gap-2">
            {(openPositions.length > 0 || pendingTriggers.length > 0) && (
              <button
                type="button"
                disabled={squaringOff}
                onClick={handleSquareOffAll}
                className="px-3 py-1.5 rounded-lg bg-rose-600/20 hover:bg-rose-600/35 border border-rose-500/40 text-rose-200 text-xs font-semibold cursor-pointer transition-colors"
              >
                {squaringOff ? 'Squaring Off...' : 'EOD Square-Off & Cancel Triggers'}
              </button>
            )}
            <button
              type="button"
              disabled={refreshing}
              onClick={() => loadDashboard(true)}
              className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <RefreshCw size={12} className={refreshing ? 'animate-spin text-emerald-400' : ''} />
              <span>Rescan</span>
            </button>
          </div>
        </div>

        {/* Rule 1: Market Trend Filter Banner */}
        <div className={`rounded-lg border px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3 ${biasTone}`}>
          <div className="flex items-center gap-2.5">
            {marketTrend.bias === 'BULLISH' ? (
              <TrendingUp size={16} className="text-emerald-400 shrink-0" />
            ) : marketTrend.bias === 'BEARISH' ? (
              <TrendingDown size={16} className="text-rose-400 shrink-0" />
            ) : (
              <ShieldAlert size={16} className="text-amber-400 shrink-0" />
            )}
            <div>
              <div className="text-xs font-bold uppercase tracking-wide">
                9:25 AM Nifty 50 Bias: {marketTrend.bias.replace('_', ' ')}
              </div>
              <div className="text-[11px] opacity-90">{marketTrend.reason}</div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-[11px] font-mono tabular-nums">
            <div>
              <span className="text-slate-400">Spot: </span>
              <strong className="text-white">{marketTrend.niftySpot.toFixed(2)}</strong>
            </div>
            <div>
              <span className="text-slate-400">Prev Close: </span>
              <strong className="text-white">{marketTrend.previousClose.toFixed(2)}</strong>
            </div>
            <div>
              <span className="text-slate-400">9:15–9:25 VWAP: </span>
              <strong className="text-white">{marketTrend.vwap915To925.toFixed(2)}</strong>
            </div>
          </div>
        </div>

        {/* Rule 2: All 9 NSE Sectoral Indices */}
        <div>
          <div className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-2">
            NSE Sectoral Index Alignment ({dashboard.selectedSectors.length} Selected)
          </div>
          <div className="grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-9 gap-2">
            {sectors.map((sec) => (
              <div
                key={sec.key}
                className={`rounded-lg p-2 border text-left transition-colors ${
                  sec.selected
                    ? marketTrend.bias === 'BEARISH'
                      ? 'bg-rose-500/15 border-rose-500/50'
                      : 'bg-emerald-500/15 border-emerald-500/50'
                    : 'bg-[#080D19] border-slate-800/80 opacity-75'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[10px] font-semibold text-slate-200 truncate">
                    {sec.name.replace('Nifty ', '')}
                  </span>
                  {sec.selected && (
                    <span className="text-[9px] font-bold px-1 rounded bg-white/10 text-white">
                      #{sec.rank}
                    </span>
                  )}
                </div>
                <div
                  className={`mt-1 text-xs font-bold font-mono tabular-nums ${
                    sec.changePct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {sec.changePct >= 0 ? '+' : ''}
                  {sec.changePct.toFixed(2)}%
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Rule 3 & 4: Qualifying Nifty 50 Stocks & Post-9:25 5m Lowest-Volume Setups */}
      <div className="rounded-xl bg-[#0D1322] border border-slate-800/80 overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-xs font-bold text-white uppercase tracking-wider">
              Qualifying Nifty 50 Candidates (0.5% &lt; |Chg| &lt; 5% · Ranked by Relative Strength)
            </h4>
            <p className="text-[11px] text-slate-400">
              Post-9:25 AM 5m pullback red (Bullish) / weak bounce green (Bearish) candle printing lowest session volume (ex-9:15 AM candle).
            </p>
          </div>
          <span className="text-[11px] font-mono text-slate-400">
            {candidates.length} qualified · {dashboard.excludedStocksCount} filtered out
          </span>
        </div>

        {candidates.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-400">
            {marketTrend.entriesHalted
              ? 'New entries halted due to conflicting/sideways Nifty 50 bias.'
              : 'No Nifty 50 stocks in the top aligned sectors currently fall inside the 0.5%–5.0% momentum band.'}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#080D19] text-[10px] uppercase tracking-wider text-slate-400 border-b border-slate-800/80">
                <tr>
                  <th className="px-4 py-2.5">Rank &amp; Stock</th>
                  <th className="px-3 py-2.5">Spot / 9:25 Chg</th>
                  <th className="px-3 py-2.5">RS vs Nifty</th>
                  <th className="px-3 py-2.5">5m Lowest-Vol Setup (Ex-9:15)</th>
                  <th className="px-3 py-2.5">Trigger / SL / 2R</th>
                  <th className="px-3 py-2.5">Current-Month ATM Option</th>
                  <th className="px-4 py-2.5 text-right">Execute</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {candidates.map((c) => (
                  <tr key={c.symbol} className="hover:bg-slate-900/40">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <span className="px-1.5 py-0.5 rounded bg-slate-800 font-mono text-[10px] text-emerald-400">
                          #{c.rank}
                        </span>
                        <div>
                          <div className="font-bold text-white">{c.symbol}</div>
                          <div className="text-[10px] text-slate-400">{c.sectorName}</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-3 py-3 font-mono tabular-nums">
                      <div className="text-white font-semibold">₹{c.ltp.toFixed(2)}</div>
                      <div className={c.changePct925 >= 0 ? 'text-emerald-400 text-[11px]' : 'text-rose-400 text-[11px]'}>
                        {c.changePct925 >= 0 ? '+' : ''}
                        {c.changePct925.toFixed(2)}%
                      </div>
                    </td>
                    <td className="px-3 py-3 font-mono tabular-nums text-sky-300 font-semibold">
                      {c.relativeScoreVsNifty >= 0 ? '+' : ''}
                      {c.relativeScoreVsNifty.toFixed(2)}%
                    </td>
                    <td className="px-3 py-3">
                      {c.setup ? (
                        <div className="space-y-0.5">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                c.setup.triggerStatus === 'TRIGGERED'
                                  ? 'bg-emerald-500/20 text-emerald-300'
                                  : c.setup.triggerStatus === 'INVALIDATED'
                                  ? 'bg-rose-500/20 text-rose-300'
                                  : 'bg-sky-500/20 text-sky-300'
                              }`}
                            >
                              {c.setup.triggerStatus.replace(/_/g, ' ')}
                            </span>
                            <span className="text-[10px] font-mono text-slate-400">
                              {c.setup.candleTimeIst}
                            </span>
                          </div>
                          <div className="text-[10px] text-slate-400 font-mono">
                            {c.setup.candleType === 'PULLBACK_RED' ? 'Red Pullback' : 'Green Bounce'} · Vol{' '}
                            {c.setup.volume.toLocaleString('en-IN')}
                          </div>
                        </div>
                      ) : (
                        <span className="text-[11px] text-slate-500">Waiting post-9:25 lowest-vol candle</span>
                      )}
                    </td>
                    <td className="px-3 py-3 font-mono tabular-nums text-[11px]">
                      {c.setup ? (
                        <div>
                          <div className="text-white">Trig: ₹{c.setup.entryTriggerPrice.toFixed(2)}</div>
                          <div className="text-rose-400">SL: ₹{c.setup.stopLossPrice.toFixed(2)} (R={c.setup.riskR.toFixed(2)})</div>
                          <div className="text-emerald-400">2R: ₹{c.setup.target1Price2R.toFixed(2)}</div>
                        </div>
                      ) : (
                        <span className="text-slate-500">—</span>
                      )}
                    </td>
                    <td className="px-3 py-3 font-mono tabular-nums">
                      <div className="font-semibold text-white">
                        {c.atmStrike} {c.optionType} ({c.expiryLabel})
                      </div>
                      <div className="text-[10px] text-slate-400">
                        ~₹{c.estimatedAtmPremium.toFixed(2)} · Lot {c.lotSize} × {config.requestedLots} = {c.lotSize * config.requestedLots} qty
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        disabled={marketTrend.entriesHalted || executingSymbol === c.symbol}
                        onClick={() => handleExecute(c.symbol)}
                        className="px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer transition-colors"
                      >
                        <Zap size={12} />
                        <span>
                          {executingSymbol === c.symbol
                            ? 'Placing...'
                            : `Buy ${c.optionType} (${config.requestedLots}L)`}
                        </span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Active Open Positions (with 2R 50% Partial Exit & Breakeven Trail Tracking) */}
      {openPositions.length > 0 && (
        <div className="rounded-xl bg-[#0D1322] border border-emerald-500/30 overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-800/80 flex items-center justify-between">
            <h4 className="text-xs font-bold text-white uppercase tracking-wider flex items-center gap-2">
              <Clock size={14} className="text-emerald-400" />
              Active ATM Options Positions ({openPositions.length})
            </h4>
            <span className="text-xs font-mono font-bold text-white">
              Net P&amp;L:{' '}
              <span className={summary.totalNetPnlInr >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                {fmtInr(summary.totalNetPnlInr, true)}
              </span>
            </span>
          </div>
          <div className="divide-y divide-slate-800/60">
            {openPositions.map((pos) => (
              <div
                key={pos.id}
                className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs"
              >
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-white">{pos.contractSymbol}</span>
                    <span className="px-1.5 py-0.5 rounded bg-slate-800 text-[10px] font-mono text-slate-300">
                      {pos.remainingLots}/{pos.initialLots} Lots ({pos.remainingQuantity} qty)
                    </span>
                    {pos.partialBookedAt2R && (
                      <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 text-[10px] font-bold">
                        50% Booked @ 2R · BE SL Active
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] font-mono text-slate-400">
                    Spot Entry ₹{pos.underlyingEntryPrice.toFixed(2)} → Now ₹{pos.underlyingCurrentPrice.toFixed(2)} · Active SL ₹{pos.underlyingActiveSl.toFixed(2)} · 2R Target ₹{pos.underlyingTarget1_2R.toFixed(2)}
                  </div>
                </div>
                <div className="flex items-center gap-4">
                  <div className="text-right font-mono tabular-nums">
                    <div className={pos.netPnlInr >= 0 ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                      {fmtInr(pos.netPnlInr, true)}
                    </div>
                    <div className="text-[10px] text-slate-400">
                      Opt ₹{pos.optionEntryPrice.toFixed(2)} → ₹{pos.optionCurrentPrice.toFixed(2)}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={closingId === pos.id}
                    onClick={() => handleClosePosition(pos.id)}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-rose-600 text-slate-200 hover:text-white text-[11px] font-semibold cursor-pointer transition-colors"
                  >
                    {closingId === pos.id ? 'Exiting...' : 'Exit'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
