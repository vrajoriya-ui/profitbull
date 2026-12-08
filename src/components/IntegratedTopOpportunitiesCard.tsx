import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Award,
  Layers,
  RefreshCw,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import type {
  IntegratedOpportunitiesResponse,
  IntegratedTradeOpportunity,
} from '../types/scanner';
import { authFetch, safeJsonResponse } from '../utils/authClient';
import { IconBadge } from './ui/PremiumIcon';

interface IntegratedTopOpportunitiesCardProps {
  compact?: boolean;
  onViewAll?: () => void;
  onRefreshMarket?: () => void;
}

export const IntegratedTopOpportunitiesCard: React.FC<IntegratedTopOpportunitiesCardProps> = ({
  compact = false,
  onViewAll,
  onRefreshMarket,
}) => {
  const [data, setData] = useState<IntegratedOpportunitiesResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | 'STOCK_FO' | 'INDEX'>('ALL');
  const [error, setError] = useState<string | null>(null);

  const loadOpportunities = useCallback(
    async (manual = false) => {
      if (manual) setRefreshing(true);
      try {
        const limit = compact ? 6 : 15;
        const qs = manual ? `?limit=${limit}&refresh=1` : `?limit=${limit}`;
        const res = await authFetch(`/api/integrated-opportunities${qs}`, { cache: 'no-store' });
        const json = (await safeJsonResponse(res)) as IntegratedOpportunitiesResponse & {
          error?: string;
        };
        if (res.ok && json?.success) {
          setData(json);
          setError(null);
        } else {
          setError(json?.error || 'Unable to load integrated qualified opportunities.');
        }
      } catch (err: any) {
        setError(err?.message || 'Unable to load integrated qualified opportunities.');
      } finally {
        setLoading(false);
        if (manual) setRefreshing(false);
      }
    },
    [compact]
  );

  useEffect(() => {
    loadOpportunities(false);
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        loadOpportunities(false);
      }
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [loadOpportunities]);

  const filteredOpportunities = useMemo(() => {
    const list = data?.topOpportunities || [];
    if (categoryFilter === 'ALL') return list;
    if (categoryFilter === 'STOCK_FO') {
      return list.filter((item) => item.instrumentCategory === 'STOCK_FO');
    }
    return list.filter(
      (item) =>
        item.instrumentCategory === 'NIFTY' ||
        item.instrumentCategory === 'BANKNIFTY' ||
        item.instrumentCategory === 'SENSEX'
    );
  }, [data?.topOpportunities, categoryFilter]);

  const formatScoreColor = (score: number): string => {
    if (score >= 75) return 'text-emerald-400';
    if (score >= 55) return 'text-amber-300';
    return 'text-slate-300';
  };

  const formatScoreBarColor = (score: number): string => {
    if (score >= 75) return 'bg-emerald-500';
    if (score >= 55) return 'bg-amber-400';
    return 'bg-slate-500';
  };

  const formatVolume = (v: number): string => {
    if (!v) return '—';
    if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
    if (v >= 1_000) return `${(v / 1_000).toFixed(1)}K`;
    return String(v);
  };

  const renderTierLabel = (tier: IntegratedTradeOpportunity['qualificationTier']) => {
    if (tier === 'TOP_QUALIFIED') {
      return (
        <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-400">
          Top Qualified
        </span>
      );
    }
    if (tier === 'QUALIFIED') {
      return (
        <span className="text-[10px] font-bold uppercase tracking-wider text-amber-300">
          Qualified
        </span>
      );
    }
    return (
      <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
        Watchlist
      </span>
    );
  };

  return (
    <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl overflow-hidden">
      {/* Header */}
      <div className="px-5 py-4 bg-[#0F182B]/80 border-b border-slate-800/90 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <IconBadge icon={Award} tone="green" size="md" className="mt-0.5" />
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-sm sm:text-base font-bold text-white">
                Top Qualified Stock &amp; F&amp;O Opportunities (Integrated Score)
              </h2>
              {data && (
                <span className="text-[11px] font-mono font-semibold text-emerald-400">
                  {data.qualifiedCount} Qualified / {data.allAnalyzedCount} Analyzed
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              Combines Stock Breakout + OI, F&amp;O ATM Momentum, High Volume + OI, Directional Momentum &amp; SENSEX CE/PE rules and ranks highest scores first.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {!compact && (
            <div className="flex items-center gap-1 bg-[#070D19] border border-slate-800 p-1 rounded-lg text-xs">
              {(
                [
                  { id: 'ALL', label: 'All' },
                  { id: 'STOCK_FO', label: 'Stock F&O' },
                  { id: 'INDEX', label: 'Index CE/PE' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setCategoryFilter(tab.id)}
                  className={`px-2.5 py-1 rounded-md font-semibold cursor-pointer transition-colors ${
                    categoryFilter === tab.id
                      ? 'bg-emerald-600 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          )}

          <button
            type="button"
            onClick={() => {
              loadOpportunities(true);
              onRefreshMarket?.();
            }}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-900 border border-slate-700 text-slate-200 hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            <RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} />
            <span>Refresh</span>
          </button>

          {compact && onViewAll && (
            <button
              type="button"
              onClick={onViewAll}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600/90 hover:bg-emerald-500 text-white cursor-pointer whitespace-nowrap"
            >
              <span>Full Scanner</span>
              <ArrowRight size={13} />
            </button>
          )}
        </div>
      </div>

      {/* Integrated Rule Engines Strip */}
      {data?.enginesIntegrated && data.enginesIntegrated.length > 0 && (
        <div className="px-5 py-2.5 bg-[#080E1B] border-b border-slate-800/80 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[11px]">
          <span className="inline-flex items-center gap-1.5 text-slate-400 font-semibold">
            <Layers size={12} className="text-emerald-400" />
            <span>Integrated Engines:</span>
          </span>
          {data.enginesIntegrated.map((eng) => (
            <span key={eng.engineId} className="font-mono text-slate-300 tabular-nums">
              {eng.label}:{' '}
              <strong className={eng.qualifiedSignals > 0 ? 'text-emerald-400' : 'text-slate-400'}>
                {eng.qualifiedSignals}
              </strong>
              <span className="text-slate-500">/{eng.totalSignals}</span>
            </span>
          ))}
        </div>
      )}

      {/* Body */}
      {error && (
        <div className="px-5 py-3 text-xs text-rose-300 bg-rose-500/10 border-b border-rose-500/20">
          {error}
        </div>
      )}

      {loading ? (
        <div className="px-5 py-8 text-center text-xs text-slate-400">
          Analyzing all Stock, F&amp;O, CE/PE, and Momentum rules together...
        </div>
      ) : filteredOpportunities.length === 0 ? (
        <div className="px-5 py-8 text-center text-xs text-slate-400">
          No integrated trade candidates found yet for this filter. Waiting for live market updates.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-800/90 bg-[#080E1B]/70 text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
                <th className="py-2.5 pl-5 pr-2">Rank</th>
                <th className="py-2.5 px-3">Contract / Direction</th>
                <th className="py-2.5 px-3">Qualification Score</th>
                <th className="py-2.5 px-3">Rules Aligned</th>
                <th className="py-2.5 px-3 text-right">Entry / SL / Target</th>
                <th className="py-2.5 px-3 text-right">OI &amp; Vol</th>
                <th className="py-2.5 pl-3 pr-5">Integrated Signals</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70 text-xs">
              {filteredOpportunities.map((item) => {
                const isCall = item.optionType === 'CE';
                const isPut = item.optionType === 'PE';
                return (
                  <tr
                    key={item.opportunityId}
                    className="hover:bg-[#0F182B]/60 transition-colors"
                  >
                    {/* Rank */}
                    <td className="py-3 pl-5 pr-2 font-mono font-bold text-slate-200 whitespace-nowrap">
                      <span
                        className={
                          item.rank === 1
                            ? 'text-amber-300'
                            : item.rank <= 3
                            ? 'text-emerald-400'
                            : 'text-slate-400'
                        }
                      >
                        #{item.rank}
                      </span>
                    </td>

                    {/* Contract / Direction */}
                    <td className="py-3 px-3 whitespace-nowrap">
                      <div className="flex items-center gap-2">
                        {isCall ? (
                          <TrendingUp size={14} className="text-emerald-400 shrink-0" />
                        ) : isPut ? (
                          <TrendingDown size={14} className="text-rose-400 shrink-0" />
                        ) : (
                          <TrendingUp size={14} className="text-sky-400 shrink-0" />
                        )}
                        <div>
                          <div className="font-semibold text-white">
                            {item.contractSymbol}
                          </div>
                          <div className="text-[11px] font-mono text-slate-400 tabular-nums">
                            {item.symbol} ·{' '}
                            <span
                              className={
                                isCall
                                  ? 'text-emerald-400 font-semibold'
                                  : isPut
                                  ? 'text-rose-400 font-semibold'
                                  : 'text-sky-400 font-semibold'
                              }
                            >
                              {item.actionLabel}
                            </span>{' '}
                            · Spot ₹{item.spotPrice.toLocaleString('en-IN')}
                          </div>
                        </div>
                      </div>
                    </td>

                    {/* Qualification Score */}
                    <td className="py-3 px-3 whitespace-nowrap">
                      <div className="flex items-center gap-2.5">
                        <span
                          className={`text-sm font-bold font-mono tabular-nums ${formatScoreColor(
                            item.qualificationScore
                          )}`}
                        >
                          {item.qualificationScore}
                          <span className="text-[10px] text-slate-500">/100</span>
                        </span>
                        <div className="w-16 h-1.5 bg-slate-800 rounded-full overflow-hidden">
                          <div
                            className={`h-full rounded-full ${formatScoreBarColor(
                              item.qualificationScore
                            )}`}
                            style={{ width: `${item.qualificationScore}%` }}
                          />
                        </div>
                      </div>
                      <div className="mt-0.5">{renderTierLabel(item.qualificationTier)}</div>
                    </td>

                    {/* Rules Aligned */}
                    <td className="py-3 px-3 whitespace-nowrap">
                      <div className="font-mono font-semibold text-slate-200 tabular-nums">
                        {item.confluenceCount}/{item.totalApplicableEngines} Engines
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {item.matchedEngines.map((m) => m.engineLabel).slice(0, 2).join(' + ')}
                      </div>
                    </td>

                    {/* Entry / SL / Target */}
                    <td className="py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                      <div className="text-white font-semibold">
                        {item.entryPrice > 0 ? `₹${item.entryPrice.toFixed(2)}` : '—'}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {item.stopLossPrice > 0 ? (
                          <>
                            <span className="text-rose-400">SL ₹{item.stopLossPrice.toFixed(1)}</span>
                            {' · '}
                            <span className="text-emerald-400">T ₹{item.targetPrice.toFixed(1)}</span>
                          </>
                        ) : (
                          <span>1:{item.riskRewardRatio.toFixed(1)} R:R</span>
                        )}
                      </div>
                    </td>

                    {/* OI & Vol */}
                    <td className="py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                      <div
                        className={
                          item.oiChangePercent !== null && item.oiChangePercent > 0
                            ? 'text-emerald-400 font-semibold'
                            : 'text-slate-300'
                        }
                      >
                        OI{' '}
                        {item.oiChangePercent !== null
                          ? `${item.oiChangePercent >= 0 ? '+' : ''}${item.oiChangePercent.toFixed(1)}%`
                          : '—'}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Vol {formatVolume(item.volume)}
                      </div>
                    </td>

                    {/* Matched Rules */}
                    <td className="py-3 pl-3 pr-5 max-w-[260px]">
                      <div className="text-[11px] text-slate-300 leading-snug line-clamp-2">
                        {item.matchedRules.length > 0
                          ? item.matchedRules.slice(0, 3).join(' · ')
                          : item.matchedEngines[0]?.summary || 'Monitored'}
                      </div>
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
