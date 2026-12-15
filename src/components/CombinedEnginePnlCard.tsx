import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  ChevronDown,
  ChevronUp,
  Layers,
  Minus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Target,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import type { CombinedPortfolioPnlSummary } from '../types/scanner';
import { authFetch, safeJsonResponse } from '../utils/authClient';

interface CombinedEnginePnlCardProps {
  scope: 'ADMIN_ALL' | 'SUBSCRIBER';
  onOpenSettingsConsole?: () => void;
  refreshTrigger?: number;
}

function formatSignedInr(val: number): string {
  const safe = Number.isFinite(val) ? val : 0;
  const abs = Math.abs(safe).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (safe > 0) return `+₹${abs}`;
  if (safe < 0) return `-₹${abs}`;
  return `₹0.00`;
}

function formatInrWhole(val: number): string {
  const safe = Number.isFinite(val) ? val : 0;
  return `₹${Math.round(safe).toLocaleString('en-IN')}`;
}

export const CombinedEnginePnlCard: React.FC<CombinedEnginePnlCardProps> = ({
  scope,
  onOpenSettingsConsole,
  refreshTrigger = 0,
}) => {
  const [summary, setSummary] = useState<CombinedPortfolioPnlSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showBreakdown, setShowBreakdown] = useState(true);

  const fetchSummary = useCallback(
    async (manual = false) => {
      if (manual) setRefreshing(true);
      try {
        const res = await authFetch(`/api/portfolio/combined-pnl?scope=${scope}`);
        const json = await safeJsonResponse(res);
        if (!res.ok || !json?.success || !json.summary) {
          throw new Error(json?.error || 'Unable to load combined engine P/L.');
        }
        setSummary(json.summary as CombinedPortfolioPnlSummary);
        setError(null);
      } catch (err: any) {
        setError(err?.message || 'Unable to refresh combined engine P/L.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [scope]
  );

  useEffect(() => {
    let active = true;
    const run = async () => {
      if (!active) return;
      await fetchSummary(false);
    };
    void run();
    const timer = setInterval(() => {
      if (active) void fetchSummary(false);
    }, 5000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [fetchSummary, refreshTrigger]);

  const totalPnl = summary?.totalCombinedPnl ?? 0;
  const realizedPnl = summary?.totalRealizedPnl ?? 0;
  const unrealizedPnl = summary?.totalUnrealizedPnl ?? 0;
  const isProfit = totalPnl > 0;
  const isLoss = totalPnl < 0;

  const pnlTextClass = isProfit
    ? 'text-emerald-400'
    : isLoss
    ? 'text-rose-400'
    : 'text-slate-100';

  const statusToneClass = isProfit
    ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'
    : isLoss
    ? 'border-rose-500/35 bg-rose-500/10 text-rose-300'
    : 'border-slate-700 bg-slate-800/60 text-slate-300';

  return (
    <section
      aria-label="Combined Engine P/L Summary"
      className="rounded-xl bg-[#0D1322] border border-slate-800/90 overflow-hidden"
    >
      {/* Top Header Strip */}
      <div className="px-5 py-4 border-b border-slate-800/80 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <Layers size={16} className="text-orange-400 shrink-0" />
            <h2 className="font-display text-sm sm:text-base font-bold text-white tracking-tight">
              Total Combined Engine P/L
            </h2>
            <span
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-semibold ${statusToneClass}`}
            >
              {isProfit ? (
                <TrendingUp size={12} />
              ) : isLoss ? (
                <TrendingDown size={12} />
              ) : (
                <Minus size={12} />
              )}
              <span>{isProfit ? 'Net Profit' : isLoss ? 'Net Loss' : 'Flat'}</span>
            </span>
            {summary?.profitProtectionModeActive && (
              <span
                title="Target achieved — Profit-Protection Trailing SL is actively protecting your locked profit floor"
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-emerald-500/40 bg-emerald-500/15 text-[11px] font-semibold text-emerald-300"
              >
                <ShieldCheck size={12} />
                <span>
                  Profit-Protection Trailing (Floor{' '}
                  {formatInrWhole(
                    summary.profitProtectionFloorInr ?? summary.dailyProfitTargetInr
                  )}
                  )
                </span>
              </span>
            )}
            {summary?.configReadiness?.failClosedBlocked && (
              <span
                title="Persistent Firestore settings failed to load — auto entries halted (fail-closed)"
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-amber-500/40 bg-amber-500/10 text-[11px] font-semibold text-amber-300"
              >
                <ShieldAlert size={12} />
                <span>Fail-Closed Guard</span>
              </span>
            )}
          </div>
          <p className="text-xs text-slate-400 mt-1">
            Real-time Realized + Unrealized aggregation across all{' '}
            <span className="font-mono tabular-nums text-slate-200">
              {summary?.engines.length ?? 7}
            </span>{' '}
            active and inactive trading engines ({summary?.activeEnginesCount ?? 0} active ·{' '}
            {summary?.inactiveEnginesCount ?? 0} standby).
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {onOpenSettingsConsole && (
            <button
              type="button"
              onClick={onOpenSettingsConsole}
              title="Adjust Set Target Limit and Risk rules in Settings Console"
              className="h-8 px-3 rounded-lg border border-orange-500/35 bg-orange-500/10 hover:bg-orange-500/20 text-orange-300 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors"
            >
              <Target size={13} />
              <span>Target: {formatInrWhole(summary?.dailyProfitTargetInr ?? 2000)}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowBreakdown((v) => !v)}
            title={showBreakdown ? 'Collapse per-engine breakdown' : 'Expand per-engine breakdown'}
            aria-label={showBreakdown ? 'Collapse engine breakdown' : 'Expand engine breakdown'}
            className="h-8 px-2.5 rounded-lg border border-slate-700 bg-[#080E1C] hover:bg-slate-800 text-slate-300 text-xs font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors"
          >
            <span>Engines</span>
            {showBreakdown ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          </button>
          <button
            type="button"
            onClick={() => void fetchSummary(true)}
            disabled={refreshing}
            title="Refresh real-time combined P/L"
            aria-label="Refresh combined P/L"
            className="h-8 w-8 rounded-lg border border-slate-700 bg-[#080E1C] hover:bg-slate-800 text-slate-300 inline-flex items-center justify-center cursor-pointer disabled:opacity-50 transition-colors"
          >
            <RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      {error && (
        <div className="px-5 py-2.5 bg-amber-500/10 border-b border-amber-500/25 text-xs text-amber-200 flex items-center gap-2">
          <ShieldAlert size={14} className="text-amber-400 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Primary KPI Strip */}
      <div className="p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        {/* Total Combined P/L Hero Metric */}
        <div className="sm:col-span-2 rounded-xl bg-[#080E1C] border border-slate-800/90 p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Net Combined P/L (All Engines)
            </span>
            <span className="font-mono text-[11px] text-slate-500 tabular-nums">
              {summary?.tradingDate || 'Today'}
            </span>
          </div>
          <div className={`font-mono text-2xl sm:text-3xl font-bold tabular-nums mt-2 ${pnlTextClass}`}>
            {loading && !summary ? 'Loading...' : formatSignedInr(totalPnl)}
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-400 mt-2 font-mono tabular-nums">
            <span>
              Peak: <strong className="text-slate-200">{formatSignedInr(summary?.peakCombinedPnlInr ?? 0)}</strong>
            </span>
            <span>
              Target Floor:{' '}
              <strong className="text-emerald-300">
                {formatInrWhole(summary?.dailyProfitTargetInr ?? 2000)}
              </strong>
            </span>
            <span>
              Max Loss:{' '}
              <strong className="text-rose-300">
                -{formatInrWhole(summary?.dailyMaxLossInr ?? 1500)}
              </strong>
            </span>
          </div>
        </div>

        {/* Realized P/L */}
        <div className="rounded-xl bg-[#080E1C] border border-slate-800/90 p-4 flex flex-col justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Realized P/L
          </span>
          <div
            className={`font-mono text-lg font-bold tabular-nums mt-2 ${
              realizedPnl > 0
                ? 'text-emerald-400'
                : realizedPnl < 0
                ? 'text-rose-400'
                : 'text-slate-200'
            }`}
          >
            {formatSignedInr(realizedPnl)}
          </div>
          <span className="text-[11px] text-slate-400 mt-1 font-mono tabular-nums">
            {summary?.totalClosedTrades ?? 0} closed trade(s)
          </span>
        </div>

        {/* Unrealized P/L */}
        <div className="rounded-xl bg-[#080E1C] border border-slate-800/90 p-4 flex flex-col justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Unrealized (MTM)
          </span>
          <div
            className={`font-mono text-lg font-bold tabular-nums mt-2 ${
              unrealizedPnl > 0
                ? 'text-emerald-400'
                : unrealizedPnl < 0
                ? 'text-rose-400'
                : 'text-slate-200'
            }`}
          >
            {formatSignedInr(unrealizedPnl)}
          </div>
          <span className="text-[11px] text-slate-400 mt-1 font-mono tabular-nums">
            {summary?.totalOpenPositions ?? 0} open position(s)
          </span>
        </div>

        {/* Engine Coverage */}
        <div className="rounded-xl bg-[#080E1C] border border-slate-800/90 p-4 flex flex-col justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Engine Coverage
          </span>
          <div className="font-mono text-lg font-bold text-white tabular-nums mt-2 flex items-center gap-2">
            <Activity size={16} className="text-orange-400" />
            <span>
              {summary?.activeEnginesCount ?? 0} / {summary?.engines.length ?? 7}
            </span>
          </div>
          <span className="text-[11px] text-slate-400 mt-1">
            Active &amp; inactive engines tracked
          </span>
        </div>
      </div>

      {/* Quick-View Per-Engine Breakdown */}
      {showBreakdown && summary && summary.engines.length > 0 && (
        <div className="border-t border-slate-800/80 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="bg-[#090F1E] border-b border-slate-800/80 text-[11px] uppercase tracking-wider text-slate-400">
                <th className="py-2.5 px-5 font-semibold">Trading Engine</th>
                <th className="py-2.5 px-3 font-semibold">State</th>
                <th className="py-2.5 px-3 font-semibold text-right">Open / Closed</th>
                <th className="py-2.5 px-3 font-semibold text-right">Realized</th>
                <th className="py-2.5 px-3 font-semibold text-right">Unrealized</th>
                <th className="py-2.5 px-5 font-semibold text-right">Engine Net P/L</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60 font-mono tabular-nums">
              {summary.engines.map((eng) => {
                const engPos = eng.netPnl > 0;
                const engNeg = eng.netPnl < 0;
                return (
                  <tr key={eng.engineId} className="hover:bg-slate-900/40 transition-colors">
                    <td className="py-2.5 px-5 font-sans">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-slate-100">{eng.engineName}</span>
                        {eng.profitProtectionActive && (
                          <span
                            title="Profit-Protection Trailing SL active on this engine"
                            className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-300"
                          >
                            <ShieldCheck size={11} />
                            <span>Trailing Floor</span>
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500">{eng.statusNote}</div>
                    </td>
                    <td className="py-2.5 px-3 font-sans">
                      <span
                        className={`text-[11px] font-semibold ${
                          eng.isActive ? 'text-emerald-400' : 'text-slate-400'
                        }`}
                      >
                        {eng.isActive ? 'ACTIVE' : 'STANDBY'}
                      </span>
                      <span className="text-[10px] text-slate-500 ml-1.5">
                        ({eng.executionMode})
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-right text-slate-300">
                      {eng.openPositionsCount} / {eng.closedTradesCount}
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right ${
                        eng.realizedPnl > 0
                          ? 'text-emerald-400'
                          : eng.realizedPnl < 0
                          ? 'text-rose-400'
                          : 'text-slate-400'
                      }`}
                    >
                      {formatSignedInr(eng.realizedPnl)}
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right ${
                        eng.unrealizedPnl > 0
                          ? 'text-emerald-400'
                          : eng.unrealizedPnl < 0
                          ? 'text-rose-400'
                          : 'text-slate-400'
                      }`}
                    >
                      {formatSignedInr(eng.unrealizedPnl)}
                    </td>
                    <td
                      className={`py-2.5 px-5 text-right font-bold ${
                        engPos
                          ? 'text-emerald-400'
                          : engNeg
                          ? 'text-rose-400'
                          : 'text-slate-200'
                      }`}
                    >
                      {formatSignedInr(eng.netPnl)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};

export default CombinedEnginePnlCard;
