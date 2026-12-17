import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlgoEngineState,
  DailyPerformanceRecord,
  DailyPerformanceSummaryMetrics,
  DailyTradeDisplayStatus,
  DailyTradingRecordItem,
  PerformanceDashboardResponse,
} from '../types/scanner';
import {
  BarChart3,
  Shield,
  ArrowUpRight,
  ArrowDownRight,
  CheckCircle2,
  Calendar,
  Search,
  History,
  Download,
  RefreshCw,
  AlertTriangle,
  Activity,
} from 'lucide-react';
import { authFetch, safeJsonResponse } from '../utils/authClient';
import { useSubscriberLanguage } from '../i18n/LanguageContext';

interface DailyPerformanceProps {
  records: DailyPerformanceRecord[];
  algoEngine?: AlgoEngineState;
  subscriberId?: string | null;
  isAdminSession?: boolean;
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

function formatCurrency(val: number, signed = false): string {
  const absFormatted = Math.abs(val).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (signed) {
    if (val > 0) return `+₹${absFormatted}`;
    if (val < 0) return `-₹${absFormatted}`;
    return `₹${absFormatted}`;
  }
  return `₹${absFormatted}`;
}

function formatCompactVolume(vol: number): string {
  if (!Number.isFinite(vol) || vol <= 0) return '0';
  if (vol >= 10_000_000) return `${(vol / 10_000_000).toFixed(2)} Cr`;
  if (vol >= 100_000) return `${(vol / 100_000).toFixed(2)} L`;
  return Math.round(vol).toLocaleString('en-IN');
}

export const DailyPerformance: React.FC<DailyPerformanceProps> = ({
  algoEngine,
  subscriberId,
  isAdminSession = false,
}) => {
  const { t } = useSubscriberLanguage();

  const todayIstDate = useMemo(() => {
    const now = new Date();
    const utcTs = now.getTime() + now.getTimezoneOffset() * 60000;
    const ist = new Date(utcTs + 330 * 60000);
    const yyyy = ist.getFullYear();
    const mm = String(ist.getMonth() + 1).padStart(2, '0');
    const dd = String(ist.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }, []);

  const [period, setPeriod] = useState<PeriodMode>('ALL');
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | DailyTradeDisplayStatus>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [dashboard, setDashboard] = useState<PerformanceDashboardResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [isSyncingBroker, setIsSyncingBroker] = useState<boolean>(false);
  const [syncNotice, setSyncNotice] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const reqSeqRef = useRef(0);

  const fetchPerformanceDashboard = useCallback(
    async (silent = false) => {
      const seq = ++reqSeqRef.current;
      if (!silent) setLoading(true);
      setLoadError(null);
      try {
        const params = new URLSearchParams();
        params.set('period', period);
        if (period === 'DAILY' && selectedDate) {
          params.set('date', selectedDate);
        }
        const res = await authFetch(`/api/performance/dashboard?${params.toString()}`);
        const data = await safeJsonResponse<PerformanceDashboardResponse & { success?: boolean; error?: string }>(res);
        if (seq !== reqSeqRef.current) return;
        if (!res.ok || data.success === false) {
          setLoadError(data.error || 'Failed to load daily performance data.');
          return;
        }
        setDashboard(data);
      } catch (err: any) {
        if (seq !== reqSeqRef.current) return;
        setLoadError(err?.message || 'Unable to load performance metrics.');
      } finally {
        if (seq === reqSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [period, selectedDate]
  );

  // Initial load + reload when filters change
  useEffect(() => {
    fetchPerformanceDashboard(false);
  }, [fetchPerformanceDashboard]);

  // Auto-update metrics immediately whenever a trade opens, closes, or F&O session updates
  const closedCountSignal = algoEngine?.tradeHistory?.length || 0;
  const openCountSignal = algoEngine?.activePositions?.length || 0;
  const foUpdatedSignal = algoEngine?.foDashboard?.session?.updatedAt || '';
  useEffect(() => {
    fetchPerformanceDashboard(true);
  }, [closedCountSignal, openCountSignal, foUpdatedSignal, fetchPerformanceDashboard]);

  const handleExportCsv = async () => {
    setIsExporting(true);
    setExportError(null);
    try {
      const params = new URLSearchParams();
      params.set('period', period);
      if (period === 'DAILY' && selectedDate) params.set('date', selectedDate);
      const endpoint = isAdminSession
        ? `/api/admin/performance/export?${params.toString()}`
        : `/api/performance/export?${params.toString()}`;
      const res = await authFetch(endpoint);
      if (!res.ok) {
        const errPayload = await safeJsonResponse(res);
        setExportError(errPayload?.error || 'Failed to export daily trading report.');
        return;
      }
      const csv = await res.text();
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const exportSuffix = period === 'DAILY' ? selectedDate || todayIstDate : period.toLowerCase();
      a.download = isAdminSession
        ? `profit_bull_admin_daily_report_${exportSuffix}.csv`
        : `profit_bull_daily_performance_${exportSuffix}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err: any) {
      setExportError(err?.message || 'Unable to export daily report right now.');
    } finally {
      setIsExporting(false);
    }
  };

  const handleSyncAngelApiHistory = async () => {
    setIsSyncingBroker(true);
    setSyncNotice(null);
    try {
      const res = await authFetch('/api/algo/angel/reconcile-orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await safeJsonResponse(res);
      if (!res.ok || data?.success === false) {
        setSyncNotice({
          type: 'error',
          message: data?.error || 'Angel One API Order Book sync failed.',
        });
      } else {
        setSyncNotice({
          type: 'success',
          message:
            data?.message ||
            `Synced ${data?.syncedCount ?? 0} order(s), imported ${data?.importedCount ?? 0} fill(s), closed ${data?.closedCount ?? 0} position(s).`,
        });
      }
      await fetchPerformanceDashboard(false);
    } catch (err: any) {
      setSyncNotice({
        type: 'error',
        message: err?.message || 'Unable to contact Angel One Order Book sync endpoint.',
      });
    } finally {
      setIsSyncingBroker(false);
    }
  };

  const todaySummary = dashboard?.todaySummary || EMPTY_SUMMARY;
  const periodSummary = dashboard?.periodSummary || EMPTY_SUMMARY;
  const allTimeSummary = dashboard?.allTimeSummary || periodSummary;
  const firstTradeDate = dashboard?.firstTradeDate || null;
  const daySummaries = dashboard?.dailyBreakdown || [];
  const allRecords: DailyTradingRecordItem[] = dashboard?.records || [];
  const apiHealth = dashboard?.apiHealth;

  const filteredRecords = useMemo(() => {
    return allRecords.filter((row) => {
      if (statusFilter !== 'ALL' && row.displayStatus !== statusFilter) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const hay = `${row.instrumentName} ${row.symbol} ${row.optionSymbol || ''} ${row.instrumentCategory} ${row.optionType} ${row.direction} ${row.subscriberName || ''} ${row.subscriberMobile || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allRecords, statusFilter, searchQuery]);

  const getProgressColor = (pct: number) => {
    if (pct >= 70) return 'bg-emerald-500';
    if (pct >= 45) return 'bg-amber-400';
    return 'bg-rose-500';
  };

  const periodLabel =
    periodSummary.dateLabel ||
    (period === 'DAILY'
      ? `Selected Day (${selectedDate || todayIstDate})`
      : period === 'WEEKLY'
      ? 'Weekly Window (Last 7 Days)'
      : period === 'MONTHLY'
      ? 'Monthly Window (Last 30 Days)'
      : firstTradeDate
      ? `All Trades From Day 1 (${firstTradeDate})`
      : 'All Trading Sessions (From Day 1)');

  return (
    <div className="space-y-5">
      {/* SECTION 1: DAILY PERFORMANCE SUMMARY (TOP OF PERFORMANCE PAGE) */}
      <section className="bg-[#0c1426] border border-slate-800/80 rounded-2xl p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-800/80">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-xl bg-emerald-500/15 text-emerald-400">
              <BarChart3 size={19} />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-base sm:text-lg font-bold text-white tracking-tight">
                  {t.performance.title} · Daily Performance Summary
                </h2>
                <span className="px-2 py-0.5 rounded-md bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-[10px] font-mono font-semibold whitespace-nowrap">
                  Angel One API Only
                </span>
              </div>
              <p className="text-xs text-slate-400">
                {isAdminSession
                  ? 'Captures verified live Angel One SmartAPI trade records only across accounts (paper & simulated trades excluded).'
                  : 'Captures verified live Angel One SmartAPI trade records scoped exclusively to your account (paper trades tracked separately).'}
                {subscriberId && (
                  <span className="ml-2 font-mono text-cyan-300">· ID: {subscriberId}</span>
                )}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            {apiHealth && (
              <span
                className={`inline-flex items-center gap-1.5 font-mono text-xs mr-1 ${
                  apiHealth.status === 'CONNECTED'
                    ? 'text-emerald-400'
                    : apiHealth.status === 'DEGRADED'
                    ? 'text-amber-300'
                    : 'text-rose-400'
                }`}
              >
                <Activity size={13} />
                API {apiHealth.status}
              </span>
            )}
            <button
              type="button"
              onClick={handleSyncAngelApiHistory}
              disabled={isSyncingBroker || loading}
              className="min-h-[34px] px-3 py-1 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/40 text-cyan-200 font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw size={12} className={isSyncingBroker ? 'animate-spin' : ''} />
              <span>{isSyncingBroker ? 'Syncing API...' : 'Sync Angel API'}</span>
            </button>
            <button
              type="button"
              onClick={() => fetchPerformanceDashboard(false)}
              disabled={loading}
              className="min-h-[34px] px-3 py-1 rounded-lg bg-[#080f1f] hover:bg-slate-800 border border-slate-700 text-slate-200 font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={isExporting}
              className="min-h-[34px] px-3 py-1 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <Download size={12} />
              <span>{isExporting ? t.performance.exporting : t.performance.exportCsv}</span>
            </button>
          </div>
        </div>

        {syncNotice && (
          <div
            className={`mt-3 px-3.5 py-2 rounded-lg border text-xs flex items-center justify-between gap-2 ${
              syncNotice.type === 'success'
                ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-200'
                : 'bg-amber-950/40 border-amber-500/40 text-amber-200'
            }`}
          >
            <div className="flex items-center gap-2">
              {syncNotice.type === 'success' ? (
                <CheckCircle2 size={14} className="shrink-0 text-emerald-400" />
              ) : (
                <AlertTriangle size={14} className="shrink-0 text-amber-400" />
              )}
              <span>{syncNotice.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setSyncNotice(null)}
              className="text-[11px] font-mono opacity-80 hover:opacity-100 cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        {(loadError || exportError) && (
          <div className="mt-3 px-3.5 py-2 rounded-lg bg-rose-950/40 border border-rose-500/40 text-xs text-rose-200 flex items-center gap-2">
            <AlertTriangle size={14} className="shrink-0 text-rose-400" />
            <span>{loadError || exportError}</span>
          </div>
        )}

        {/* Today's 9 Core Daily Performance Summary Metrics (auto-updated on every trade close) */}
        <div className="mt-4">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2 text-xs">
            <span className="font-semibold text-slate-200">
              Today&apos;s Summary ({dashboard?.todayDate || todayIstDate})
            </span>
            <span className="font-mono text-slate-400 tabular-nums">
              {todaySummary.openTrades} Open · {todaySummary.targetHitTrades} Target Hit · {todaySummary.stopLossTrades} Stop Loss
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 divide-y sm:divide-y-0 sm:divide-x divide-slate-800/80 bg-[#080f1f] rounded-xl border border-slate-800/70">
            <div className="p-3.5">
              <div className="text-[11px] text-slate-400">Total Trades Today</div>
              <div className="mt-1 text-xl font-bold font-mono text-white tabular-nums">
                {todaySummary.totalTrades}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500 font-mono tabular-nums">
                {todaySummary.closedTrades} closed · {todaySummary.openTrades} open
              </div>
            </div>

            <div className="p-3.5">
              <div className="text-[11px] text-slate-400">Winning / Losing</div>
              <div className="mt-1 text-xl font-bold font-mono tabular-nums flex items-baseline gap-1.5">
                <span className="text-emerald-400">{todaySummary.winningTrades}W</span>
                <span className="text-slate-600 text-sm">/</span>
                <span className="text-rose-400">{todaySummary.losingTrades}L</span>
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500 font-mono tabular-nums">
                Win Rate: <strong className="text-emerald-300">{todaySummary.winRatePct.toFixed(1)}%</strong>
              </div>
            </div>

            <div className="p-3.5">
              <div className="text-[11px] text-slate-400">Total Profit / Total Loss</div>
              <div className="mt-1 text-sm font-bold font-mono text-emerald-400 tabular-nums">
                +{formatCurrency(todaySummary.totalProfit)}
              </div>
              <div className="mt-0.5 text-sm font-bold font-mono text-rose-400 tabular-nums">
                -{formatCurrency(todaySummary.totalLoss)}
              </div>
            </div>

            <div className="p-3.5">
              <div className="text-[11px] text-slate-400">Net P&amp;L (Today)</div>
              <div
                className={`mt-1 text-xl font-bold font-mono tabular-nums ${
                  todaySummary.netPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {formatCurrency(todaySummary.netPnl, true)}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500 font-mono tabular-nums">
                {todaySummary.openTrades > 0 ? (
                  <>
                    Realized {formatCurrency(todaySummary.realizedPnl ?? (todaySummary.totalProfit - todaySummary.totalLoss), true)} · Open{' '}
                    {formatCurrency(todaySummary.unrealizedPnl ?? 0, true)}
                  </>
                ) : (
                  <>
                    Avg R:R <strong className="text-cyan-300">1:{todaySummary.avgRiskRewardRatio.toFixed(2)}</strong>
                  </>
                )}
              </div>
            </div>

            <div className="p-3.5 col-span-2 sm:col-span-1">
              <div className="text-[11px] text-slate-400">Total Traded Volume</div>
              <div className="mt-1 text-xl font-bold font-mono text-white tabular-nums">
                {formatCompactVolume(todaySummary.totalTradedVolume)}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500 font-mono tabular-nums">
                {Math.round(todaySummary.totalTradedVolume).toLocaleString('en-IN')} units
              </div>
            </div>
          </div>
        </div>

        {/* Cumulative Since Day One / Selected Period Summary Strip */}
        <div className="mt-3 px-4 py-2.5 rounded-xl bg-[#080f1f]/70 border border-slate-800/70 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 font-medium text-slate-200">
            <span>{period === 'ALL' ? `Cumulative From Day 1${firstTradeDate ? ` (${firstTradeDate})` : ''}` : periodLabel}</span>
            {period !== 'ALL' && allTimeSummary.totalTrades > 0 && (
              <span className="text-[11px] text-slate-400 font-mono">
                · All-Time: {allTimeSummary.totalTrades} trades ({formatCurrency(allTimeSummary.netPnl, true)})
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-4 font-mono tabular-nums">
            <span className="text-slate-300">
              Trades: <strong className="text-white">{periodSummary.totalTrades}</strong>
            </span>
            <span className="text-emerald-400">
              W/L: {periodSummary.winningTrades}/{periodSummary.losingTrades} ({periodSummary.winRatePct.toFixed(1)}%)
            </span>
            <span className="text-emerald-300">
              Profit: +{formatCurrency(periodSummary.totalProfit)}
            </span>
            <span className="text-rose-300">
              Loss: -{formatCurrency(periodSummary.totalLoss)}
            </span>
            <span className={periodSummary.netPnl >= 0 ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
              Net: {formatCurrency(periodSummary.netPnl, true)}
            </span>
            <span className="text-cyan-300">
              Avg R:R 1:{periodSummary.avgRiskRewardRatio.toFixed(2)}
            </span>
            <span className="text-slate-300">
              Vol: {formatCompactVolume(periodSummary.totalTradedVolume)}
            </span>
          </div>
        </div>
      </section>

      {/* SECTION 2: DAILY TRADING RECORD TABLE (14 REQUIRED COLUMNS — RECOVERED FROM DAY ONE) */}
      <section className="bg-[#0c1426] border border-slate-800/80 rounded-2xl p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-800/80">
          <div className="flex items-center gap-2.5">
            <History size={18} className="text-emerald-400" />
            <div>
              <h3 className="font-display text-sm sm:text-base font-bold text-white flex items-center gap-2">
                <span>Daily Trading Record</span>
                <span className="text-xs font-mono text-slate-400 font-normal tabular-nums">
                  ({filteredRecords.length} {filteredRecords.length === 1 ? 'trade' : 'trades'}
                  {firstTradeDate && period === 'ALL' ? ` · Since ${firstTradeDate}` : ''})
                </span>
              </h3>
              <p className="text-xs text-slate-400">
                Complete execution ledger from Day 1 with entry/exit prices, volume, Target, Stop-Loss, R:R ratio, status, and duration.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            {/* All (Day 1) / Daily / Weekly / Monthly Selector */}
            <div className="flex items-center bg-[#080f1f] p-1 rounded-xl border border-slate-800/80">
              {(
                [
                  { id: 'ALL', label: 'All (Day 1)' },
                  { id: 'DAILY', label: 'Daily' },
                  { id: 'WEEKLY', label: 'Weekly' },
                  { id: 'MONTHLY', label: 'Monthly' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setPeriod(tab.id);
                    if (tab.id === 'DAILY') {
                      setSelectedDate((prev) => prev || todayIstDate);
                    } else {
                      setSelectedDate('');
                    }
                  }}
                  className={`min-h-[32px] px-2.5 py-1 rounded-lg font-medium transition-colors cursor-pointer ${
                    period === tab.id
                      ? 'bg-emerald-500 text-slate-950 font-bold'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {/* Date Filter (selects a single day; clearing returns to All From Day 1) */}
            <input
              type="date"
              value={period === 'DAILY' ? selectedDate : ''}
              onChange={(e) => {
                const val = e.target.value;
                if (val) {
                  setPeriod('DAILY');
                  setSelectedDate(val);
                } else {
                  setPeriod('ALL');
                  setSelectedDate('');
                }
              }}
              aria-label="Filter performance by date"
              className="min-h-[38px] bg-[#080f1f] border border-slate-800 rounded-xl px-2.5 text-slate-200 font-mono text-xs focus:outline-none focus:border-emerald-500 cursor-pointer"
            />

            {/* Status Filter */}
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'ALL' | DailyTradeDisplayStatus)}
              aria-label="Filter by trade status"
              className="min-h-[38px] bg-[#080f1f] border border-slate-800 rounded-xl px-2.5 text-slate-200 font-medium focus:outline-none focus:border-emerald-500 cursor-pointer"
            >
              <option value="ALL">All Statuses</option>
              <option value="Open">Open</option>
              <option value="Target Hit">Target Hit</option>
              <option value="Stop Loss">Stop Loss</option>
              <option value="Closed">Closed</option>
            </select>

            {/* Search */}
            <div className="relative w-44">
              <Search size={14} className="absolute left-3 top-2.5 text-slate-500" />
              <input
                type="text"
                placeholder={t.performance.searchPlaceholder}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full min-h-[38px] pl-8 pr-3 rounded-xl bg-[#080f1f] border border-slate-800 text-white placeholder:text-slate-500 text-xs focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>
        </div>

        {loading && !dashboard ? (
          <div className="py-10 text-center text-xs text-slate-400 flex items-center justify-center gap-2">
            <RefreshCw size={14} className="animate-spin text-emerald-400" />
            <span>Loading Daily Trading Record...</span>
          </div>
        ) : filteredRecords.length === 0 ? (
          <div className="py-10 text-center text-sm text-slate-400">
            {allRecords.length === 0
              ? 'No live Angel One SmartAPI trade records captured yet. Paper trades are tracked separately in the Paper Trading tab.'
              : 'No Angel One API trades match the selected date, status, or search filter.'}
          </div>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-800/80 text-[11px] font-medium text-slate-400 whitespace-nowrap">
                  <th className="py-3 px-2.5">Date &amp; Time</th>
                  {isAdminSession && <th className="py-3 px-2.5">Subscriber</th>}
                  <th className="py-3 px-2.5">Instrument</th>
                  <th className="py-3 px-2">Option</th>
                  <th className="py-3 px-2">Direction</th>
                  <th className="py-3 px-2.5 text-right">Entry (₹)</th>
                  <th className="py-3 px-2.5 text-right">Exit / LTP (₹)</th>
                  <th className="py-3 px-2 text-right">Qty / Lots</th>
                  <th className="py-3 px-2.5 text-right">Volume</th>
                  <th className="py-3 px-2.5 text-right">Target (₹)</th>
                  <th className="py-3 px-2.5 text-right">SL (₹)</th>
                  <th className="py-3 px-2.5 text-right">P&amp;L</th>
                  <th className="py-3 px-2 text-right">R:R</th>
                  <th className="py-3 px-2.5">Status</th>
                  <th className="py-3 px-2.5 text-right">Duration</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {filteredRecords.map((row) => {
                  const isBuy = row.direction === 'BUY';
                  const isWin = row.pnl >= 0;

                  return (
                    <tr key={row.id} className="hover:bg-[#080f1f]/75 transition-colors">
                      <td className="py-3 px-2.5 font-mono whitespace-nowrap">
                        <div className="font-semibold text-slate-200">{row.tradeDate}</div>
                        <div className="text-[11px] text-slate-400">
                          {row.entryTime}
                          {row.exitTime && row.exitTime !== row.entryTime ? ` → ${row.exitTime}` : ''}
                        </div>
                      </td>
                      {isAdminSession && (
                        <td className="py-3 px-2.5 whitespace-nowrap">
                          <div className="font-medium text-slate-200 max-w-[140px] truncate">
                            {row.subscriberName || row.subscriberId}
                          </div>
                          <div className="text-[11px] font-mono text-slate-400">
                            {row.subscriberMobile || (row.isRecoveredHistorical ? 'Day-1 Archive' : row.subscriberId)}
                          </div>
                        </td>
                      )}
                      <td className="py-3 px-2.5 whitespace-nowrap">
                        <div className="font-semibold text-white">
                          {row.optionSymbol || row.instrumentName}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {row.instrumentCategory} · {row.symbol}
                          {row.isTop2HighVolume ? ' · Top-2 HV' : ''}
                          {row.isRecoveredHistorical ? ' · Recovered' : ''}
                        </div>
                      </td>
                      <td className="py-3 px-2 font-mono font-semibold whitespace-nowrap">
                        <span
                          className={
                            row.optionType === 'CE'
                              ? 'text-emerald-400'
                              : row.optionType === 'PE'
                              ? 'text-rose-400'
                              : row.optionType === 'FUT'
                              ? 'text-amber-300'
                              : 'text-slate-300'
                          }
                        >
                          {row.optionType}
                        </span>
                      </td>
                      <td className="py-3 px-2 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-0.5 font-mono font-bold ${
                            isBuy ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {isBuy ? <ArrowUpRight size={12} /> : <ArrowDownRight size={12} />}
                          {row.direction}
                        </span>
                      </td>
                      <td className="py-3 px-2.5 text-right font-mono text-slate-200 tabular-nums whitespace-nowrap">
                        ₹{row.entryPrice.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </td>
                      <td className="py-3 px-2.5 text-right font-mono font-semibold text-white tabular-nums whitespace-nowrap">
                        {row.exitPrice !== null
                          ? `₹${row.exitPrice.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                          : '—'}
                      </td>
                      <td className="py-3 px-2 text-right font-mono text-slate-200 tabular-nums whitespace-nowrap">
                        <div>{row.quantity}</div>
                        <div className="text-[10px] text-slate-500">
                          {row.lots} {row.lots === 1 ? 'lot' : 'lots'}
                        </div>
                      </td>
                      <td className="py-3 px-2.5 text-right font-mono text-slate-300 tabular-nums whitespace-nowrap">
                        {formatCompactVolume(row.tradeVolume)}
                      </td>
                      <td className="py-3 px-2.5 text-right font-mono text-emerald-300 tabular-nums whitespace-nowrap">
                        {row.targetPrice !== null
                          ? `₹${row.targetPrice.toFixed(2)}`
                          : '—'}
                      </td>
                      <td className="py-3 px-2.5 text-right font-mono text-rose-300 tabular-nums whitespace-nowrap">
                        {row.stopLossPrice !== null
                          ? `₹${row.stopLossPrice.toFixed(2)}`
                          : '—'}
                      </td>
                      <td
                        className={`py-3 px-2.5 text-right font-mono font-bold tabular-nums whitespace-nowrap ${
                          isWin ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        <div>{formatCurrency(row.pnl, true)}</div>
                        <div className="text-[10px] font-normal opacity-80">
                          {row.pnlPercent >= 0 ? '+' : ''}
                          {row.pnlPercent.toFixed(2)}%
                        </div>
                      </td>
                      <td className="py-3 px-2 text-right font-mono text-cyan-300 tabular-nums whitespace-nowrap">
                        1:{Number(row.riskRewardRatio || 2).toFixed(1)}
                      </td>
                      <td className="py-3 px-2.5 whitespace-nowrap">
                        <div
                          className={`inline-flex items-center gap-1 font-semibold ${
                            row.displayStatus === 'Target Hit'
                              ? 'text-emerald-400'
                              : row.displayStatus === 'Open'
                              ? 'text-sky-400'
                              : row.displayStatus === 'Stop Loss'
                              ? 'text-rose-400'
                              : 'text-amber-300'
                          }`}
                        >
                          {row.displayStatus === 'Target Hit' && <CheckCircle2 size={12} />}
                          <span>{row.displayStatus}</span>
                        </div>
                        {row.orderBookStatus && (
                          <div
                            title={row.orderBookText || `Order Book: ${row.orderBookStatus}`}
                            className={`text-[10px] font-mono ${
                              row.orderBookStatus === 'COMPLETE'
                                ? 'text-emerald-400/90'
                                : row.orderBookStatus === 'REJECTED' || row.orderBookStatus === 'CANCELLED'
                                ? 'text-rose-400/90'
                                : 'text-cyan-300/90'
                            }`}
                          >
                            OB: {row.orderBookStatus}
                          </div>
                        )}
                        {row.brokerOrderId && (
                          <div className="text-[10px] font-mono text-amber-300/80">
                            ID: {row.brokerOrderId}
                          </div>
                        )}
                        {row.exitBrokerVerified && !row.orderBookStatus && (
                          <div className="text-[10px] font-mono text-slate-500">
                            Broker Verified
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-2.5 text-right font-mono text-slate-300 tabular-nums whitespace-nowrap">
                        {row.tradeDuration}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* SECTION 3: DAY-WISE PERFORMANCE BREAKDOWN (FROM DAY ONE) */}
      <section className="bg-[#0c1426] border border-slate-800/80 rounded-2xl p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-800/80">
          <div className="flex items-center gap-2.5">
            <Calendar size={18} className="text-emerald-400" />
            <div>
              <h3 className="font-display text-sm sm:text-base font-bold text-white">
                Day-Wise Performance Breakdown (From Day 1)
              </h3>
              <p className="text-xs text-slate-400">
                All recorded trading sessions since {firstTradeDate || 'Day 1'}. Click any date row to inspect that session&apos;s trades.
              </p>
            </div>
          </div>
          {period !== 'ALL' && (
            <button
              type="button"
              onClick={() => {
                setPeriod('ALL');
                setSelectedDate('');
              }}
              className="min-h-[32px] px-3 py-1 rounded-lg bg-[#080f1f] hover:bg-slate-800 border border-slate-700 text-emerald-300 text-xs font-semibold cursor-pointer"
            >
              Show All From Day 1
            </button>
          )}
        </div>

        {daySummaries.length === 0 ? (
          <div className="py-8 text-center text-sm text-slate-400">{t.performance.noTradesYet}</div>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-800/80 text-[11px] font-medium text-slate-400">
                  <th className="py-3 px-3">Trading Date</th>
                  <th className="py-3 px-3 text-right">Trades</th>
                  <th className="py-3 px-3 text-right">Wins / Losses</th>
                  <th className="py-3 px-4">Win Rate %</th>
                  <th className="py-3 px-3 text-right">Target Hits</th>
                  <th className="py-3 px-3 text-right">Stop Losses</th>
                  <th className="py-3 px-3 text-right">Volume</th>
                  <th className="py-3 px-3 text-right">Net P&amp;L</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {daySummaries.map((day) => {
                  const isSelected = period === 'DAILY' && selectedDate === day.date;
                  return (
                    <tr
                      key={day.date}
                      onClick={() => {
                        setPeriod('DAILY');
                        setSelectedDate(day.date);
                      }}
                      className={`transition-colors cursor-pointer ${
                        isSelected ? 'bg-emerald-500/10' : 'hover:bg-[#080f1f]/80'
                      }`}
                    >
                      <td className="py-3 px-3 font-mono font-semibold text-white whitespace-nowrap">
                        <span>{day.date}</span>
                        {day.date === (dashboard?.todayDate || todayIstDate) && (
                          <span className="ml-2 text-[10px] font-semibold text-emerald-400">Today</span>
                        )}
                        {firstTradeDate && day.date === firstTradeDate && (
                          <span className="ml-2 text-[10px] font-semibold text-cyan-400">Day 1</span>
                        )}
                      </td>
                      <td className="py-3 px-3 text-right font-mono text-slate-200 tabular-nums">
                        {day.totalTrades}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums">
                        <span className="text-emerald-400">{day.winningTrades}</span>
                        <span className="text-slate-600 mx-1">/</span>
                        <span className="text-rose-400">{day.losingTrades}</span>
                      </td>
                      <td className="py-3 px-4 min-w-[160px]">
                        <div className="flex items-center gap-2.5 font-mono">
                          <span className="font-bold text-slate-200 tabular-nums w-12">
                            {day.winRatePct.toFixed(1)}%
                          </span>
                          <div className="flex-1 h-1.5 rounded-full bg-slate-900 overflow-hidden">
                            <div
                              style={{ width: `${Math.min(100, day.winRatePct)}%` }}
                              className={`h-full ${getProgressColor(day.winRatePct)}`}
                            />
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-3 text-right font-mono text-emerald-400 tabular-nums">
                        {day.targetHits}
                      </td>
                      <td className="py-3 px-3 text-right font-mono text-rose-400 tabular-nums">
                        {day.slHits}
                      </td>
                      <td className="py-3 px-3 text-right font-mono text-slate-300 tabular-nums">
                        {formatCompactVolume(day.totalVolume)}
                      </td>
                      <td
                        className={`py-3 px-3 text-right font-mono font-bold tabular-nums whitespace-nowrap ${
                          day.netPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {formatCurrency(day.netPnl, true)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Regulatory Disclaimer Footer */}
      <div className="p-3.5 rounded-xl bg-[#080f1f] border border-slate-800/80 flex items-start gap-3 text-xs text-slate-400">
        <Shield size={16} className="text-amber-400 shrink-0 mt-0.5" />
        <div>
          <span className="font-semibold text-slate-200">Disclaimer:</span> This platform provides technical stock screening, breakout alerts, and execution automation tools. It does not constitute investment advice.
        </div>
      </div>
    </div>
  );
};
