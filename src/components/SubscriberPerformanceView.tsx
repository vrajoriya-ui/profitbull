import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChartNoAxesCombined,
  Download,
  History,
  IndianRupee,
  RefreshCw,
  Search,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { IconBadge, PB_ICON_STROKE } from './ui/PremiumIcon';
import {
  AlgoEngineState,
  DailyPerformanceSummaryMetrics,
  DailyTradeDisplayStatus,
  PerformanceDashboardResponse,
} from '../types/scanner';
import { authFetch, safeJsonResponse } from '../utils/authClient';

interface SubscriberPerformanceViewProps {
  algoEngine?: AlgoEngineState;
}

type PeriodMode = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'ALL';

const EMPTY_SUMMARY: DailyPerformanceSummaryMetrics = {
  period: 'DAILY',
  dateLabel: '',
  totalTrades: 0,
  openTrades: 0,
  closedTrades: 0,
  winningTrades: 0,
  losingTrades: 0,
  targetHitTrades: 0,
  stopLossTrades: 0,
  winRatePct: 0,
  totalProfit: 0,
  totalLoss: 0,
  netPnl: 0,
  avgRiskRewardRatio: 0,
  totalTradedVolume: 0,
};

function fmtInr(val: number, signed = false): string {
  const abs = Math.abs(val).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (signed) {
    if (val > 0) return `+₹${abs}`;
    if (val < 0) return `-₹${abs}`;
    return `₹${abs}`;
  }
  return `₹${abs}`;
}

export const SubscriberPerformanceView: React.FC<SubscriberPerformanceViewProps> = ({
  algoEngine,
}) => {
  const [period, setPeriod] = useState<PeriodMode>('DAILY');
  const [statusFilter, setStatusFilter] = useState<'ALL' | DailyTradeDisplayStatus>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [dashboard, setDashboard] = useState<PerformanceDashboardResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [isSyncingBroker, setIsSyncingBroker] = useState<boolean>(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const reqSeqRef = useRef(0);

  const loadPerformance = useCallback(
    async (silent = false) => {
      const seq = ++reqSeqRef.current;
      if (!silent) setLoading(true);
      setLoadError(null);
      try {
        const res = await authFetch(`/api/performance/dashboard?period=${period}`);
        const data = await safeJsonResponse<
          PerformanceDashboardResponse & { success?: boolean; error?: string }
        >(res);
        if (seq !== reqSeqRef.current) return;
        if (!res.ok || data.success === false) {
          setLoadError(data.error || 'Unable to load trade history.');
          return;
        }
        setDashboard(data);
      } catch (err: any) {
        if (seq === reqSeqRef.current) {
          setLoadError(err?.message || 'Unable to connect to history service.');
        }
      } finally {
        if (seq === reqSeqRef.current) setLoading(false);
      }
    },
    [period]
  );

  useEffect(() => {
    loadPerformance(false);
  }, [loadPerformance]);

  const foUpdatedAt = algoEngine?.foDashboard?.session?.updatedAt || '';
  useEffect(() => {
    if (!foUpdatedAt) return;
    loadPerformance(true);
  }, [foUpdatedAt, loadPerformance]);

  const handleSyncBroker = async () => {
    setIsSyncingBroker(true);
    setNotice(null);
    try {
      const res = await authFetch('/api/performance/sync-broker', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Broker sync failed.');
      }
      setNotice({
        type: 'success',
        text: json.message || 'Synced latest orders from Angel One.',
      });
      await loadPerformance(true);
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Unable to sync broker history.' });
    } finally {
      setIsSyncingBroker(false);
    }
  };

  const handleExportCsv = async () => {
    setIsExporting(true);
    setNotice(null);
    try {
      const res = await authFetch(`/api/performance/export?period=${period}`);
      if (!res.ok) {
        const err = await safeJsonResponse(res);
        throw new Error(err?.error || 'Export failed.');
      }
      const csv = await res.text();
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `profit_bull_${period.toLowerCase()}_trades.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setNotice({ type: 'success', text: 'Trade history exported.' });
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Unable to export CSV.' });
    } finally {
      setIsExporting(false);
    }
  };

  const periodSummary = dashboard?.periodSummary || EMPTY_SUMMARY;

  const filteredRecords = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return (dashboard?.records || []).filter((r) => {
      if (statusFilter !== 'ALL' && r.displayStatus !== statusFilter) return false;
      if (!q) return true;
      return (
        r.symbol.toLowerCase().includes(q) ||
        (r.optionSymbol || '').toLowerCase().includes(q) ||
        r.tradeDate.includes(q)
      );
    });
  }, [dashboard?.records, statusFilter, searchQuery]);

  return (
    <div className="space-y-5 pb-fade-in">
      {notice && (
        <div
          className={`px-4 py-2.5 rounded-xl border text-xs font-medium ${
            notice.type === 'success'
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
              : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
          }`}
        >
          {notice.text}
        </div>
      )}

      {/* Flat Summary Strip */}
      <section className="rounded-xl bg-[#0D1322] border border-slate-800/80 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-800/70">
          <div className="flex items-center gap-2.5">
            <IconBadge icon={ChartNoAxesCombined} tone="blue" size="sm" />
            <div className="inline-flex items-center p-1 rounded-lg bg-[#070B14] border border-slate-800 text-xs">
              {(
                [
                  { id: 'DAILY', label: 'Today' },
                  { id: 'WEEKLY', label: '7D' },
                  { id: 'MONTHLY', label: '30D' },
                  { id: 'ALL', label: 'All' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setPeriod(tab.id)}
                  className={`px-3 py-1 rounded-md font-medium whitespace-nowrap cursor-pointer transition-colors ${
                    period === tab.id
                      ? 'bg-slate-800 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleSyncBroker}
              disabled={isSyncingBroker}
              className="min-h-[34px] px-3 py-1.5 rounded-lg border border-slate-800 hover:bg-slate-800 text-slate-300 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50 transition-colors pb-icon-press"
            >
              <RefreshCw
                size={13}
                strokeWidth={PB_ICON_STROKE}
                className={isSyncingBroker ? 'animate-spin' : ''}
              />
              <span>{isSyncingBroker ? 'Syncing...' : 'Sync Broker'}</span>
            </button>
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={isExporting}
              className="min-h-[34px] px-3 py-1.5 rounded-lg bg-orange-500 hover:bg-orange-400 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50 transition-colors pb-icon-press"
            >
              <Download size={13} strokeWidth={2} />
              <span>CSV</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pt-4 font-mono tabular-nums">
          <div className="flex items-start gap-2.5">
            <IconBadge
              icon={IndianRupee}
              tone={periodSummary.netPnl >= 0 ? 'green' : 'red'}
              size="sm"
              className="mt-0.5"
            />
            <div>
              <div className="font-sans text-[11px] text-slate-500">Net P&amp;L</div>
              <div
                className={`text-xl font-bold mt-0.5 ${
                  periodSummary.netPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {fmtInr(periodSummary.netPnl, true)}
              </div>
            </div>
          </div>
          <div className="flex items-start gap-2.5">
            <IconBadge icon={History} tone="navy" size="sm" className="mt-0.5" />
            <div>
              <div className="font-sans text-[11px] text-slate-500">Trades</div>
              <div className="text-xl font-bold text-white mt-0.5">{periodSummary.totalTrades}</div>
            </div>
          </div>
          <div className="flex items-start gap-2.5">
            <IconBadge icon={TrendingUp} tone="green" size="sm" className="mt-0.5" />
            <div>
              <div className="font-sans text-[11px] text-slate-500">Profitable</div>
              <div className="text-xl font-bold text-emerald-400 mt-0.5">
                {periodSummary.winningTrades}
              </div>
            </div>
          </div>
          <div className="flex items-start gap-2.5">
            <IconBadge icon={TrendingDown} tone="red" size="sm" className="mt-0.5" />
            <div>
              <div className="font-sans text-[11px] text-slate-500">Losses</div>
              <div className="text-xl font-bold text-rose-400 mt-0.5">
                {periodSummary.losingTrades}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Clean Trade Ledger */}
      <section className="rounded-xl bg-[#0D1322] border border-slate-800/80 overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
          <div className="relative flex-1 min-w-[180px] max-w-xs">
            <Search
              size={14}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 pointer-events-none"
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search symbol..."
              className="w-full h-8 pl-8 pr-3 rounded-lg bg-[#070B14] border border-slate-800 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-orange-500"
            />
          </div>

          <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
            {(['ALL', 'Target Hit', 'Stop Loss', 'Open', 'Closed'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap cursor-pointer transition-colors ${
                  statusFilter === st
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {st === 'ALL' ? 'All' : st}
              </button>
            ))}
          </div>
        </div>

        {loading && !dashboard ? (
          <div className="px-5 py-8 text-center text-xs text-slate-400">Loading trade history...</div>
        ) : loadError ? (
          <div className="px-5 py-6 text-center space-y-2">
            <p className="text-xs text-rose-400">{loadError}</p>
            <button
              type="button"
              onClick={() => loadPerformance(false)}
              className="px-3.5 py-1.5 rounded-lg bg-orange-500 hover:bg-orange-400 text-slate-950 text-xs font-bold cursor-pointer"
            >
              Retry
            </button>
          </div>
        ) : filteredRecords.length === 0 ? (
          <div className="px-5 py-8 text-center text-xs text-slate-400">
            No trades recorded for this period.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800/80 text-[11px] text-slate-400">
                <tr>
                  <th className="py-2.5 px-5 font-medium">Date</th>
                  <th className="py-2.5 px-3 font-medium">Contract</th>
                  <th className="py-2.5 px-3 font-medium">Signal</th>
                  <th className="py-2.5 px-3 font-medium text-right">Entry</th>
                  <th className="py-2.5 px-3 font-medium text-right">Exit</th>
                  <th className="py-2.5 px-3 font-medium">Status</th>
                  <th className="py-2.5 px-5 font-medium text-right">Net P&amp;L</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 font-mono">
                {filteredRecords.slice(0, 60).map((row) => {
                  const isProfit = row.pnl >= 0;
                  return (
                    <tr key={row.id} className="hover:bg-slate-800/25 transition-colors">
                      <td className="py-2.5 px-5 text-slate-400 tabular-nums whitespace-nowrap">
                        {row.tradeDate} · {row.entryTime}
                      </td>
                      <td className="py-2.5 px-3 font-sans font-semibold text-white whitespace-nowrap">
                        {row.optionSymbol || row.symbol}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1 font-semibold ${
                            row.direction === 'BUY' ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {row.direction === 'BUY' ? (
                            <TrendingUp size={13} strokeWidth={PB_ICON_STROKE} />
                          ) : (
                            <TrendingDown size={13} strokeWidth={PB_ICON_STROKE} />
                          )}
                          <span>{row.direction}</span>
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-right text-slate-300 tabular-nums whitespace-nowrap">
                        ₹{row.entryPrice.toFixed(1)}
                      </td>
                      <td className="py-2.5 px-3 text-right text-slate-300 tabular-nums whitespace-nowrap">
                        {row.exitPrice ? `₹${row.exitPrice.toFixed(1)}` : '—'}
                      </td>
                      <td className="py-2.5 px-3 font-sans whitespace-nowrap">
                        <span
                          className={
                            row.displayStatus === 'Target Hit'
                              ? 'text-emerald-400 font-medium'
                              : row.displayStatus === 'Stop Loss'
                              ? 'text-rose-400 font-medium'
                              : row.displayStatus === 'Open'
                              ? 'text-orange-400 font-medium'
                              : 'text-slate-300'
                          }
                        >
                          {row.displayStatus}
                        </span>
                      </td>
                      <td
                        className={`py-2.5 px-5 text-right font-semibold tabular-nums whitespace-nowrap ${
                          isProfit ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {fmtInr(row.pnl, true)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
