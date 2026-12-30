import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  AdminTradeHistoryResponse,
  TradeDirectionType,
  TradePnlFilterType,
} from '../types/scanner';
import { authFetch, safeJsonResponse } from '../utils/authClient';
import {
  Search,
  RefreshCw,
  Download,
  RotateCcw,
  ArrowUpRight,
  ArrowDownRight,
  Archive,
  CheckCircle2,
} from 'lucide-react';

export const AdminTradeHistoryTab: React.FC = () => {
  const [search, setSearch] = useState<string>('');
  const [subscriberId, setSubscriberId] = useState<string>('ALL');
  const [symbol, setSymbol] = useState<string>('');
  const [tradeType, setTradeType] = useState<'ALL' | TradeDirectionType>('ALL');
  const [pnlFilter, setPnlFilter] = useState<TradePnlFilterType>('ALL');
  const [dateFrom, setDateFrom] = useState<string>('');
  const [dateTo, setDateTo] = useState<string>('');

  const [data, setData] = useState<AdminTradeHistoryResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState<boolean>(false);
  const seqRef = useRef(0);

  const buildQueryString = useCallback(() => {
    const params = new URLSearchParams();
    if (search.trim()) params.set('search', search.trim());
    if (subscriberId && subscriberId !== 'ALL') params.set('subscriberId', subscriberId);
    if (symbol.trim() && symbol !== 'ALL') params.set('symbol', symbol.trim().toUpperCase());
    if (tradeType !== 'ALL') params.set('tradeType', tradeType);
    if (pnlFilter !== 'ALL') params.set('pnlFilter', pnlFilter);
    if (dateFrom) params.set('dateFrom', dateFrom);
    if (dateTo) params.set('dateTo', dateTo);
    return params.toString();
  }, [search, subscriberId, symbol, tradeType, pnlFilter, dateFrom, dateTo]);

  const fetchTrades = useCallback(async () => {
    const seq = ++seqRef.current;
    setLoading(true);
    setError(null);
    try {
      const qs = buildQueryString();
      const res = await authFetch(`/api/admin/trades${qs ? `?${qs}` : ''}`);
      const payload = await safeJsonResponse(res);
      if (seq !== seqRef.current) return;
      if (!res.ok) {
        setError(payload?.error || 'Failed to load subscriber trading history.');
        return;
      }
      setData(payload as AdminTradeHistoryResponse);
    } catch (err: any) {
      if (seq !== seqRef.current) return;
      setError(err?.message || 'Unable to load trading history.');
    } finally {
      if (seq === seqRef.current) {
        setLoading(false);
      }
    }
  }, [buildQueryString]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      fetchTrades();
    }, 150);
    return () => window.clearTimeout(timer);
  }, [fetchTrades]);

  const handleResetFilters = () => {
    setSearch('');
    setSubscriberId('ALL');
    setSymbol('');
    setTradeType('ALL');
    setPnlFilter('ALL');
    setDateFrom('');
    setDateTo('');
  };

  const handleExportCsv = async () => {
    setExporting(true);
    setError(null);
    try {
      const qs = buildQueryString();
      const res = await authFetch(`/api/admin/trades/export${qs ? `?${qs}` : ''}`);
      if (!res.ok) {
        const errPayload = await safeJsonResponse(res);
        setError(errPayload?.error || 'Failed to export trading history CSV.');
        return;
      }
      const csvText = await res.text();
      const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `admin_all_trading_history_${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err: any) {
      setError(err?.message || 'Network error while exporting CSV.');
    } finally {
      setExporting(false);
    }
  };

  const summary = data?.summary || {
    totalTrades: 0,
    openTrades: 0,
    closedTrades: 0,
    winningTrades: 0,
    losingTrades: 0,
    totalPnl: 0,
  };

  const trades = data?.trades || [];
  const subscribers = data?.subscribers || [];
  const symbols = data?.symbols || [];

  const hasActiveFilters =
    Boolean(search.trim()) ||
    subscriberId !== 'ALL' ||
    Boolean(symbol.trim()) ||
    tradeType !== 'ALL' ||
    pnlFilter !== 'ALL' ||
    Boolean(dateFrom) ||
    Boolean(dateTo);

  return (
    <div className="divide-y divide-slate-800/80">
      {/* KPI Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-800/80 bg-[#080f1f]">
        <div className="px-5 py-3.5">
          <div className="text-[11px] font-medium text-slate-400">Matched Trades</div>
          <div className="mt-1 text-lg font-bold font-mono text-white tabular-nums">
            {summary.totalTrades}
          </div>
          <div className="text-[11px] font-mono text-slate-500 tabular-nums">
            {summary.closedTrades} closed · {summary.openTrades} open
          </div>
        </div>

        <div className="px-5 py-3.5">
          <div className="text-[11px] font-medium text-slate-400">Winning Trades</div>
          <div className="mt-1 text-lg font-bold font-mono text-emerald-400 tabular-nums">
            {Number.isFinite(Number(summary.winningTrades)) ? Number(summary.winningTrades) : 0}
          </div>
          <div className="text-[11px] font-mono text-slate-500 tabular-nums">
            {Number(summary.totalTrades) > 0 && Number.isFinite(Number(summary.totalTrades))
              ? `${(
                  ((Number.isFinite(Number(summary.winningTrades))
                    ? Number(summary.winningTrades)
                    : 0) /
                    Number(summary.totalTrades)) *
                  100
                ).toFixed(1)}% hit ratio`
              : 'No trades in view'}
          </div>
        </div>

        <div className="px-5 py-3.5">
          <div className="text-[11px] font-medium text-slate-400">Losing Trades</div>
          <div className="mt-1 text-lg font-bold font-mono text-rose-400 tabular-nums">
            {Number.isFinite(Number(summary.losingTrades)) ? Number(summary.losingTrades) : 0}
          </div>
          <div className="text-[11px] font-mono text-slate-500 tabular-nums">
            {subscribers.length} subscriber{subscribers.length === 1 ? '' : 's'} recorded
          </div>
        </div>

        <div className="px-5 py-3.5">
          <div className="text-[11px] font-medium text-slate-400">Aggregate Net P&amp;L</div>
          <div
            className={`mt-1 text-lg font-bold font-mono tabular-nums ${
              summary.totalPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
            }`}
          >
            {summary.totalPnl >= 0 ? '+' : ''}₹
            {summary.totalPnl.toLocaleString('en-IN', {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            })}
          </div>
          <div className="text-[11px] font-mono text-slate-500">
            Includes permanent pre-reset archive
          </div>
        </div>
      </div>

      {/* Filters & Search Toolbar */}
      <div className="p-4 sm:px-5 bg-[#080f1f]/70 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
          <div className="relative">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              placeholder="Search Subscriber Name, ID, or Symbol..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Search by subscriber name or ID"
              className="w-full h-9 pl-9 pr-3 rounded-lg bg-[#060b16] border border-slate-700 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-400"
            />
          </div>

          <select
            value={subscriberId}
            onChange={(e) => setSubscriberId(e.target.value)}
            aria-label="Filter by subscriber"
            className="h-9 px-3 rounded-lg bg-[#060b16] border border-slate-700 text-xs text-white focus:outline-none focus:border-emerald-400 cursor-pointer"
          >
            <option value="ALL">All Subscribers ({subscribers.length})</option>
            {subscribers.map((s) => (
              <option key={s.subscriberId} value={s.subscriberId}>
                {s.subscriberName} ({s.mobileNumber || s.subscriberId})
              </option>
            ))}
          </select>

          <div className="flex items-center gap-2">
            <input
              type="text"
              list="admin-trade-symbols"
              placeholder="Stock symbol (e.g. RELIANCE)"
              value={symbol}
              onChange={(e) => setSymbol(e.target.value)}
              aria-label="Filter by stock symbol"
              className="w-full h-9 px-3 rounded-lg bg-[#060b16] border border-slate-700 text-xs font-mono text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-400 uppercase"
            />
            <datalist id="admin-trade-symbols">
              {symbols.map((sym) => (
                <option key={sym} value={sym} />
              ))}
            </datalist>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <select
              value={tradeType}
              onChange={(e) => setTradeType(e.target.value as 'ALL' | TradeDirectionType)}
              aria-label="Filter by BUY or SELL"
              className="h-9 px-2.5 rounded-lg bg-[#060b16] border border-slate-700 text-xs text-white focus:outline-none focus:border-emerald-400 cursor-pointer"
            >
              <option value="ALL">BUY &amp; SELL</option>
              <option value="BUY">BUY Only</option>
              <option value="SELL">SELL Only</option>
            </select>

            <select
              value={pnlFilter}
              onChange={(e) => setPnlFilter(e.target.value as TradePnlFilterType)}
              aria-label="Filter by Profit or Loss"
              className="h-9 px-2.5 rounded-lg bg-[#060b16] border border-slate-700 text-xs text-white focus:outline-none focus:border-emerald-400 cursor-pointer"
            >
              <option value="ALL">All P&amp;L</option>
              <option value="PROFIT">Profit Only</option>
              <option value="LOSS">Loss Only</option>
              <option value="BREAKEVEN">Breakeven</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <label className="text-slate-400 font-mono text-[11px]" htmlFor="trade-date-from">
              From:
            </label>
            <input
              id="trade-date-from"
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="h-9 px-2.5 rounded-lg bg-[#060b16] border border-slate-700 text-xs font-mono text-white focus:outline-none focus:border-emerald-400"
            />
            <label className="text-slate-400 font-mono text-[11px] ml-1" htmlFor="trade-date-to">
              To:
            </label>
            <input
              id="trade-date-to"
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="h-9 px-2.5 rounded-lg bg-[#060b16] border border-slate-700 text-xs font-mono text-white focus:outline-none focus:border-emerald-400"
            />

            {hasActiveFilters && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="h-9 px-3 rounded-lg bg-[#060b16] hover:bg-slate-800 border border-slate-700 text-xs font-medium text-slate-300 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RotateCcw size={12} />
                <span>Reset Filters</span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={fetchTrades}
              disabled={loading}
              className="h-9 px-3 rounded-lg bg-[#060b16] hover:bg-slate-800 border border-slate-700 text-xs font-medium text-slate-200 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
              <span>Refresh</span>
            </button>

            <button
              type="button"
              onClick={handleExportCsv}
              disabled={exporting || trades.length === 0}
              className="h-9 px-3.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <Download size={13} />
              <span>{exporting ? 'Exporting...' : 'Export CSV'}</span>
            </button>
          </div>
        </div>

        {error && (
          <div className="px-3.5 py-2.5 rounded-lg bg-rose-950/50 border border-rose-500/40 text-xs text-rose-200">
            {error}
          </div>
        )}
      </div>

      {/* All Subscribers Trading History Table */}
      {loading && !data ? (
        <div className="p-10 text-center text-xs text-slate-400 font-mono">
          Loading subscriber trading history...
        </div>
      ) : trades.length === 0 ? (
        <div className="p-10 text-center text-xs text-slate-400 space-y-2">
          <div>No trade records match the current filters.</div>
          {hasActiveFilters && (
            <button
              type="button"
              onClick={handleResetFilters}
              className="px-3.5 py-1.5 rounded-lg bg-[#080f1f] hover:bg-slate-800 border border-slate-700 text-emerald-300 font-semibold cursor-pointer"
            >
              Clear Filters
            </button>
          )}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-800/80 bg-[#080f1f] text-[11px] font-medium text-slate-400 whitespace-nowrap">
                <th className="py-3 px-4">Subscriber</th>
                <th className="py-3 px-3">Instrument / Option</th>
                <th className="py-3 px-2.5">Direction</th>
                <th className="py-3 px-2.5 text-right">Entry (₹)</th>
                <th className="py-3 px-2.5 text-right">Exit (₹)</th>
                <th className="py-3 px-2.5 text-right">Qty / Lots</th>
                <th className="py-3 px-2.5 text-right">Volume</th>
                <th className="py-3 px-2.5 text-right">Target / SL</th>
                <th className="py-3 px-2.5 text-right">Profit / Loss</th>
                <th className="py-3 px-2.5">Date &amp; Time</th>
                <th className="py-3 px-2.5 text-right">Duration</th>
                <th className="py-3 px-4">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {Array.from(new Map(trades.map((tr) => [tr.id, tr])).values()).map((trade) => {
                const isBuy = trade.tradeType === 'BUY';
                const isProfit = trade.pnl >= 0;
                const isOpen = trade.tradeStatus === 'OPEN';
                const meta = (trade.metadata || {}) as Record<string, any>;
                const lots = Number(meta.numberOfLots || 1);
                const tradeVol = Number(meta.tradeVolume || trade.quantity || 0);
                const targetPrice = typeof meta.targetPrice === 'number' ? meta.targetPrice : null;
                const slPrice = typeof meta.stopLossPrice === 'number' ? meta.stopLossPrice : null;
                const durationLabel = typeof meta.tradeDuration === 'string' && meta.tradeDuration ? meta.tradeDuration : isOpen ? 'Live' : '—';
                const exitVerified = Boolean(meta.exitBrokerVerified);

                return (
                  <tr key={trade.id} className="hover:bg-slate-900/35 transition-colors">
                    <td className="py-3 px-4">
                      <div className="font-semibold text-white flex items-center gap-1.5">
                        {trade.isArchivedPreReset && (
                          <Archive size={12} className="text-amber-400 shrink-0" />
                        )}
                        <span>{trade.subscriberName}</span>
                      </div>
                      <div className="text-[11px] font-mono text-slate-400">
                        {trade.subscriberMobile || trade.subscriberId}
                      </div>
                    </td>

                    <td className="py-3 px-3">
                      <div className="font-semibold text-white font-mono">
                        {trade.optionSymbol || trade.symbol}
                      </div>
                      <div className="text-[11px] text-slate-400 truncate max-w-[170px]">
                        {trade.optionType || trade.instrumentType} · {trade.stockName}
                      </div>
                    </td>

                    <td className="py-3 px-2.5 whitespace-nowrap">
                      <span
                        className={`inline-flex items-center gap-1 font-mono font-bold ${
                          isBuy ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {isBuy ? <ArrowUpRight size={13} /> : <ArrowDownRight size={13} />}
                        {trade.tradeType}
                      </span>
                    </td>

                    <td className="py-3 px-2.5 text-right font-mono text-slate-200 tabular-nums whitespace-nowrap">
                      ₹{trade.entryPrice.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </td>

                    <td className="py-3 px-2.5 text-right font-mono text-white font-semibold tabular-nums whitespace-nowrap">
                      {trade.exitPrice !== null
                        ? `₹${trade.exitPrice.toLocaleString('en-IN', {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}`
                        : '—'}
                    </td>

                    <td className="py-3 px-2.5 text-right font-mono text-slate-200 tabular-nums whitespace-nowrap">
                      <div>{trade.quantity}</div>
                      <div className="text-[10px] text-slate-500">{lots}L</div>
                    </td>

                    <td className="py-3 px-2.5 text-right font-mono text-slate-300 tabular-nums whitespace-nowrap">
                      {(() => {
                        const safeVol = Number.isFinite(Number(tradeVol)) ? Number(tradeVol) : 0;
                        return safeVol >= 100000
                          ? `${(safeVol / 100000).toFixed(1)}L`
                          : Math.round(safeVol).toLocaleString('en-IN');
                      })()}
                    </td>

                    <td className="py-3 px-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                      <div className="text-emerald-300">
                        {targetPrice !== null && Number.isFinite(Number(targetPrice))
                          ? `T ₹${Number(targetPrice).toFixed(1)}`
                          : '—'}
                      </div>
                      <div className="text-[10px] text-rose-300">
                        {slPrice !== null && Number.isFinite(Number(slPrice))
                          ? `SL ₹${Number(slPrice).toFixed(1)}`
                          : ''}
                      </div>
                    </td>

                    <td
                      className={`py-3 px-2.5 text-right font-mono font-bold tabular-nums whitespace-nowrap ${
                        !Number.isFinite(Number(trade.pnl)) || Number(trade.pnl) === 0
                          ? 'text-slate-300'
                          : isProfit
                          ? 'text-emerald-400'
                          : 'text-rose-400'
                      }`}
                    >
                      {(() => {
                        const safePnl = Number.isFinite(Number(trade.pnl)) ? Number(trade.pnl) : 0;
                        const safePnlPct = Number.isFinite(Number(trade.pnlPercent))
                          ? Number(trade.pnlPercent)
                          : 0;
                        return (
                          <>
                            {safePnl > 0 ? '+' : ''}₹
                            {safePnl.toLocaleString('en-IN', {
                              minimumFractionDigits: 2,
                              maximumFractionDigits: 2,
                            })}
                            <span className="block text-[10px] font-normal text-slate-400">
                              {safePnlPct > 0 ? '+' : ''}
                              {safePnlPct.toFixed(2)}%
                            </span>
                          </>
                        );
                      })()}
                    </td>

                    <td className="py-3 px-2.5 font-mono text-slate-300 tabular-nums whitespace-nowrap">
                      <div>{trade.tradeDate}</div>
                      <div className="text-[10px] text-slate-400">{trade.tradeTime}</div>
                    </td>

                    <td className="py-3 px-2.5 text-right font-mono text-slate-300 tabular-nums whitespace-nowrap">
                      {durationLabel}
                    </td>

                    <td className="py-3 px-4 font-mono whitespace-nowrap">
                      <span
                        className={`inline-flex items-center gap-1 font-semibold ${
                          isOpen
                            ? 'text-sky-400'
                            : trade.tradeStatus === 'TARGET_HIT'
                            ? 'text-emerald-400'
                            : trade.tradeStatus === 'SL_HIT'
                            ? 'text-rose-400'
                            : 'text-amber-300'
                        }`}
                      >
                        {trade.tradeStatus === 'TARGET_HIT' && <CheckCircle2 size={12} />}
                        {trade.tradeStatus.replace(/_/g, ' ')}
                      </span>
                      {exitVerified && (
                        <div className="text-[10px] text-emerald-400/80">Broker Verified</div>
                      )}
                      {trade.isArchivedPreReset && (
                        <div className="text-[10px] text-amber-400/80">Archived History</div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
