import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Award,
  ChevronDown,
  ChevronUp,
  PauseCircle,
  PlayCircle,
  RefreshCw,
  ShieldCheck,
  TrendingUp,
} from 'lucide-react';
import { authFetch, safeJsonResponse } from '../utils/authClient';
import { IconBadge, PB_ICON_STROKE } from './ui/PremiumIcon';

// ============================================================================
// PART B & PART D — Engine-by-Engine Performance History Dashboard
// Synced dynamically on both Main Page (read-only) and Admin Page (with
// Auto-Pause Weak Engines toggle + Global Risk & Anti-Loss Filters bar).
// ============================================================================

export type EngineRecommendationStatus =
  | 'Recommended / Profitable'
  | 'Monitor'
  | 'Pause / Low Performance';

interface EnginePerfItem {
  engineKey: string;
  displayName: string;
  segment: string;
  totalTrades: number;
  totalWins: number;
  totalLosses: number;
  winRatePct: number;
  netPnl: number;
  last20TradesCount: number;
  last20WinRatePct: number;
  last20ProfitFactor: number | null;
  recommendationStatus: EngineRecommendationStatus;
  isTopPerformer: boolean;
  executionMode: 'LIVE' | 'PAPER';
  autoPaused: boolean;
  autoPausedReason: string | null;
  cooldownActive: boolean;
  cooldownRemainingMin: number;
  consecutiveLosses: number;
  lastTradeAt: string | null;
}

interface RiskProtectionConfigView {
  tslAtrMultiplier: number;
  tslFallbackPct: number;
  tslFallbackPoints: number;
  uncappedWinnersEnabled: boolean;
  hardSquareOffTimeIst: string;
  breakevenTriggerPct: number;
  breakevenChargesBufferPct: number;
  blockOpeningStartIst: string;
  blockOpeningEndIst: string;
  blockLunchChopEnabled: boolean;
  blockLunchStartIst: string;
  blockLunchEndIst: string;
  requireTrendConfirmation: boolean;
  dailyMaxLossKillSwitchPct: number;
  consecutiveLossCooldownCount: number;
  consecutiveLossCooldownMin: number;
  slippageGuardPct: number;
  autoPauseWeakEngines: boolean;
}

interface EnginePerfResponse {
  success: boolean;
  updatedAt: string;
  autoPauseWeakEngines: boolean;
  totalTradesAll: number;
  totalWinsAll: number;
  totalLossesAll: number;
  overallWinRatePct: number;
  overallNetPnl: number;
  recommendedCount: number;
  pausedCount: number;
  engines: EnginePerfItem[];
  riskConfig?: RiskProtectionConfigView;
}

interface EnginePerformanceHistoryCardProps {
  isAdmin?: boolean;
  onNotify?: (type: 'success' | 'error', text: string) => void;
}

function recBadgeClass(status: EngineRecommendationStatus): string {
  if (status === 'Recommended / Profitable') {
    return 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300';
  }
  if (status === 'Pause / Low Performance') {
    return 'bg-rose-500/15 border-rose-500/40 text-rose-300';
  }
  return 'bg-sky-500/15 border-sky-500/35 text-sky-300';
}

function formatInr(val: number): string {
  const num = Number(val || 0);
  const abs = Math.abs(num).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${num > 0 ? '+' : num < 0 ? '-' : ''}₹${abs}`;
}

export const EnginePerformanceHistoryCard: React.FC<EnginePerformanceHistoryCardProps> = ({
  isAdmin = false,
  onNotify,
}) => {
  const [data, setData] = useState<EnginePerfResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [savingFilters, setSavingFilters] = useState(false);
  const [draftCfg, setDraftCfg] = useState<RiskProtectionConfigView | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadSummary = useCallback(async (manual = false) => {
    if (manual) setRefreshing(true);
    setErrorMsg(null);
    try {
      const res = await authFetch('/api/performance/engines', { cache: 'no-store' });
      const json = (await safeJsonResponse(res)) as EnginePerfResponse | null;
      if (!res.ok || !json?.success) {
        throw new Error((json as any)?.error || 'Unable to load engine performance history.');
      }
      setData(json);
      if (json.riskConfig) {
        setDraftCfg(json.riskConfig);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to load engine performance history.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadSummary(false);
    const timer = window.setInterval(() => {
      void loadSummary(false);
    }, 30000);
    return () => window.clearInterval(timer);
  }, [loadSummary]);

  const handleToggleAutoPause = async (nextVal: boolean) => {
    if (!isAdmin) return;
    setBusyKey('__auto_pause__');
    try {
      const res = await authFetch('/api/admin/engines/auto-pause-toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ autoPauseWeakEngines: nextVal }),
      });
      const json = (await safeJsonResponse(res)) as EnginePerfResponse | null;
      if (!res.ok || !json?.success) {
        throw new Error((json as any)?.error || 'Failed to update auto-pause toggle.');
      }
      setData((prev) => (prev ? { ...prev, ...json } : json));
      onNotify?.(
        'success',
        nextVal
          ? 'Auto-Pause Weak Engines enabled (engines marked Pause / Low Performance switch to PAPER automatically).'
          : 'Auto-Pause Weak Engines disabled (manual control only).'
      );
    } catch (err: any) {
      const msg = err?.message || 'Unable to toggle auto-pause setting.';
      setErrorMsg(msg);
      onNotify?.('error', msg);
    } finally {
      setBusyKey(null);
    }
  };

  const handleSetEngineMode = async (engineKey: string, executionMode: 'LIVE' | 'PAPER') => {
    if (!isAdmin) return;
    setBusyKey(engineKey);
    try {
      const res = await authFetch(`/api/admin/engines/${engineKey}/mode`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ executionMode }),
      });
      const json = (await safeJsonResponse(res)) as EnginePerfResponse | null;
      if (!res.ok || !json?.success) {
        throw new Error((json as any)?.error || 'Failed to change engine mode.');
      }
      setData((prev) => (prev ? { ...prev, ...json } : json));
      onNotify?.(
        'success',
        executionMode === 'LIVE'
          ? 'Engine re-enabled to LIVE mode and loss cooldown cleared.'
          : 'Engine paused to safe PAPER mode.'
      );
    } catch (err: any) {
      const msg = err?.message || 'Failed to update engine mode.';
      setErrorMsg(msg);
      onNotify?.('error', msg);
    } finally {
      setBusyKey(null);
    }
  };

  const handleSaveRiskConfig = async () => {
    if (!isAdmin || !draftCfg) return;
    setSavingFilters(true);
    try {
      const res = await authFetch('/api/admin/risk-protection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(draftCfg),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Failed to save Global Risk Protection settings.');
      }
      if (json.config) setDraftCfg(json.config);
      if (json.summary) {
        setData((prev) => ({
          ...(prev || {}),
          ...json.summary,
          success: true,
          riskConfig: json.config,
        }));
      }
      onNotify?.('success', 'Global Risk Protection, TSL, Breakeven & Anti-Loss Filters saved.');
    } catch (err: any) {
      const msg = err?.message || 'Failed to save risk protection settings.';
      setErrorMsg(msg);
      onNotify?.('error', msg);
    } finally {
      setSavingFilters(false);
    }
  };

  const autoPauseEnabled = data?.autoPauseWeakEngines ?? true;
  const riskCfg = data?.riskConfig;

  return (
    <section className="rounded-xl bg-[#0B1221] border border-slate-800/90 overflow-hidden">
      {/* Header */}
      <div className="px-4 py-3.5 bg-[#0F182B]/70 border-b border-slate-800/90 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <IconBadge icon={TrendingUp} tone="green" size="sm" />
          <div className="min-w-0">
            <h3 className="text-xs sm:text-sm font-bold text-white flex flex-wrap items-center gap-2">
              <span>Engine-by-Engine Performance History</span>
              {riskCfg && (
                <span className="px-2 py-0.5 rounded-md text-[10px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                  Uncapped TSL {riskCfg.tslAtrMultiplier}x ATR · Hard Sq-Off {riskCfg.hardSquareOffTimeIst} IST
                </span>
              )}
            </h3>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Live win-rate tracking synced across Main &amp; Admin consoles · Breakeven lock +{riskCfg?.breakevenTriggerPct ?? 0.5}% · Daily kill-switch -{riskCfg?.dailyMaxLossKillSwitchPct ?? 2}%.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {isAdmin && (
            <button
              type="button"
              disabled={busyKey === '__auto_pause__'}
              onClick={() => handleToggleAutoPause(!autoPauseEnabled)}
              className={`min-h-[32px] px-2.5 rounded-lg border text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-50 ${
                autoPauseEnabled
                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-200'
                  : 'bg-slate-900 border-slate-700 text-slate-300'
              }`}
              title="Automatically pause engines marked 'Pause / Low Performance' from LIVE to PAPER"
            >
              <ShieldCheck size={13} strokeWidth={PB_ICON_STROKE} />
              <span>Auto-Pause Weak Engines: {autoPauseEnabled ? 'ON' : 'OFF'}</span>
            </button>
          )}
          {isAdmin && draftCfg && (
            <button
              type="button"
              onClick={() => setFiltersOpen((o) => !o)}
              className="min-h-[32px] px-2.5 rounded-lg bg-[#080E1B] hover:bg-slate-800 border border-slate-700 text-slate-200 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
            >
              <span>Risk &amp; Anti-Loss Filters</span>
              {filtersOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            </button>
          )}
          <button
            type="button"
            onClick={() => loadSummary(true)}
            disabled={refreshing}
            className="min-h-[32px] px-2.5 rounded-lg bg-[#080E1B] hover:bg-slate-800 border border-slate-700 text-slate-300 inline-flex items-center justify-center cursor-pointer disabled:opacity-50"
            title="Refresh engine performance"
            aria-label="Refresh engine performance"
          >
            <RefreshCw size={13} className={refreshing ? 'animate-spin text-orange-400' : ''} />
          </button>
        </div>
      </div>

      {/* Collapsible Admin Global Risk & Anti-Loss Filters Bar (Parts A & D) */}
      {isAdmin && filtersOpen && draftCfg && (
        <div className="px-4 py-3 bg-[#080E1B] border-b border-slate-800 space-y-3">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-[11px]">
            <label className="space-y-1">
              <span className="text-slate-400 block">TSL ATR Mult</span>
              <input
                type="number"
                step="0.1"
                min="0.5"
                max="5"
                value={draftCfg.tslAtrMultiplier}
                onChange={(e) =>
                  setDraftCfg({ ...draftCfg, tslAtrMultiplier: Number(e.target.value) })
                }
                className="w-full h-8 px-2 rounded bg-[#050914] border border-slate-700 text-white font-mono"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-400 block">Breakeven (+%)</span>
              <input
                type="number"
                step="0.1"
                min="0.1"
                max="10"
                value={draftCfg.breakevenTriggerPct}
                onChange={(e) =>
                  setDraftCfg({ ...draftCfg, breakevenTriggerPct: Number(e.target.value) })
                }
                className="w-full h-8 px-2 rounded bg-[#050914] border border-slate-700 text-white font-mono"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-400 block">Hard Sq-Off (IST)</span>
              <input
                type="text"
                value={draftCfg.hardSquareOffTimeIst}
                onChange={(e) =>
                  setDraftCfg({ ...draftCfg, hardSquareOffTimeIst: e.target.value })
                }
                className="w-full h-8 px-2 rounded bg-[#050914] border border-slate-700 text-white font-mono"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-400 block">Kill Switch (-%)</span>
              <input
                type="number"
                step="0.25"
                min="0.25"
                max="15"
                value={draftCfg.dailyMaxLossKillSwitchPct}
                onChange={(e) =>
                  setDraftCfg({ ...draftCfg, dailyMaxLossKillSwitchPct: Number(e.target.value) })
                }
                className="w-full h-8 px-2 rounded bg-[#050914] border border-slate-700 text-white font-mono"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-400 block">Slippage Guard (%)</span>
              <input
                type="number"
                step="0.05"
                min="0.05"
                max="5"
                value={draftCfg.slippageGuardPct}
                onChange={(e) =>
                  setDraftCfg({ ...draftCfg, slippageGuardPct: Number(e.target.value) })
                }
                className="w-full h-8 px-2 rounded bg-[#050914] border border-slate-700 text-white font-mono"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-400 block">Cooldown (min)</span>
              <input
                type="number"
                step="5"
                min="1"
                max="240"
                value={draftCfg.consecutiveLossCooldownMin}
                onChange={(e) =>
                  setDraftCfg({ ...draftCfg, consecutiveLossCooldownMin: Number(e.target.value) })
                }
                className="w-full h-8 px-2 rounded bg-[#050914] border border-slate-700 text-white font-mono"
              />
            </label>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="flex flex-wrap items-center gap-4 text-slate-300">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={draftCfg.uncappedWinnersEnabled}
                  onChange={(e) =>
                    setDraftCfg({ ...draftCfg, uncappedWinnersEnabled: e.target.checked })
                  }
                />
                <span>Uncapped Winners (No Fixed TP)</span>
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={draftCfg.blockLunchChopEnabled}
                  onChange={(e) =>
                    setDraftCfg({ ...draftCfg, blockLunchChopEnabled: e.target.checked })
                  }
                />
                <span>Block Lunch Chop (12:00–13:15 IST)</span>
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={draftCfg.requireTrendConfirmation}
                  onChange={(e) =>
                    setDraftCfg({ ...draftCfg, requireTrendConfirmation: e.target.checked })
                  }
                />
                <span>Require ADX/VWAP Trend Confirm</span>
              </label>
            </div>
            <button
              type="button"
              onClick={handleSaveRiskConfig}
              disabled={savingFilters}
              className="px-3 py-1.5 rounded-lg bg-orange-500/20 hover:bg-orange-500/30 border border-orange-500/45 text-orange-100 font-semibold cursor-pointer disabled:opacity-50"
            >
              {savingFilters ? 'Saving...' : 'Save Risk Filters'}
            </button>
          </div>
        </div>
      )}

      <div className="p-4 space-y-3">
        {errorMsg && (
          <div className="rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-[11px] text-rose-100">
            {errorMsg}
          </div>
        )}

        {/* Compact Summary Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <div className="rounded-lg bg-[#080E1B] border border-slate-800 px-3 py-2">
            <div className="text-[10px] text-slate-400 uppercase font-semibold">Total Closed Trades</div>
            <div className="text-sm font-bold text-white font-mono tabular-nums mt-0.5">
              {data ? `${data.totalTradesAll} (${data.totalWinsAll}W / ${data.totalLossesAll}L)` : '—'}
            </div>
          </div>
          <div className="rounded-lg bg-[#080E1B] border border-slate-800 px-3 py-2">
            <div className="text-[10px] text-slate-400 uppercase font-semibold">Overall Win Rate</div>
            <div className="text-sm font-bold text-emerald-300 font-mono tabular-nums mt-0.5">
              {data ? `${data.overallWinRatePct.toFixed(1)}%` : '—'}
            </div>
          </div>
          <div className="rounded-lg bg-[#080E1B] border border-slate-800 px-3 py-2">
            <div className="text-[10px] text-slate-400 uppercase font-semibold">Cumulative Net P&amp;L</div>
            <div
              className={`text-sm font-bold font-mono tabular-nums mt-0.5 ${
                (data?.overallNetPnl || 0) >= 0 ? 'text-emerald-300' : 'text-rose-300'
              }`}
            >
              {data ? formatInr(data.overallNetPnl) : '—'}
            </div>
          </div>
          <div className="rounded-lg bg-[#080E1B] border border-slate-800 px-3 py-2">
            <div className="text-[10px] text-slate-400 uppercase font-semibold">Recommended / Paused</div>
            <div className="text-sm font-bold font-mono tabular-nums mt-0.5 text-slate-100">
              {data ? (
                <>
                  <span className="text-emerald-300">{data.recommendedCount}</span>
                  <span className="text-slate-500 mx-1">/</span>
                  <span className="text-amber-300">{data.pausedCount}</span>
                </>
              ) : (
                '—'
              )}
            </div>
          </div>
        </div>

        {/* Engine-by-Engine Table */}
        <div className="overflow-x-auto rounded-lg border border-slate-800">
          <table className="w-full text-left border-collapse text-[11px]">
            <thead>
              <tr className="bg-[#080E1B] border-b border-slate-800 text-slate-400">
                <th className="py-2 px-3 font-semibold whitespace-nowrap">Trading Engine / Rule</th>
                <th className="py-2 px-2.5 font-semibold text-right whitespace-nowrap">Total Trades</th>
                <th className="py-2 px-2.5 font-semibold text-right whitespace-nowrap">Wins</th>
                <th className="py-2 px-2.5 font-semibold text-right whitespace-nowrap">Losses</th>
                <th className="py-2 px-2.5 font-semibold text-right whitespace-nowrap">Success %</th>
                <th className="py-2 px-2.5 font-semibold text-right whitespace-nowrap">Net P&amp;L</th>
                <th className="py-2 px-3 font-semibold whitespace-nowrap">Recommendation</th>
                <th className="py-2 px-3 font-semibold whitespace-nowrap">Mode</th>
                {isAdmin && <th className="py-2 px-3 font-semibold text-right whitespace-nowrap">Action</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {loading && !data ? (
                <tr>
                  <td colSpan={isAdmin ? 9 : 8} className="py-5 px-3 text-center text-slate-500">
                    Loading engine performance history...
                  </td>
                </tr>
              ) : (data?.engines || []).length === 0 ? (
                <tr>
                  <td colSpan={isAdmin ? 9 : 8} className="py-5 px-3 text-center text-slate-500">
                    No trading engines registered yet.
                  </td>
                </tr>
              ) : (
                (data?.engines || []).map((eng) => {
                  const isTop = eng.isTopPerformer;
                  return (
                    <tr
                      key={eng.engineKey}
                      className={
                        isTop
                          ? 'bg-emerald-500/[0.06] hover:bg-emerald-500/[0.1]'
                          : 'hover:bg-[#0F182B]/50'
                      }
                    >
                      <td className="py-2 px-3">
                        <div className="flex items-center gap-1.5 font-semibold text-slate-100 whitespace-nowrap">
                          {isTop ? (
                            <Award size={13} className="text-emerald-400 shrink-0" />
                          ) : (
                            <Activity size={12} className="text-slate-500 shrink-0" />
                          )}
                          <span>{eng.displayName}</span>
                          <span className="text-[9px] font-mono text-slate-500 px-1 py-0.5 rounded bg-slate-900 border border-slate-800">
                            {eng.segment}
                          </span>
                        </div>
                        {eng.cooldownActive && (
                          <div className="text-[10px] text-amber-300 mt-0.5">
                            Cooldown: {eng.cooldownRemainingMin}m left ({eng.consecutiveLosses} consec. SL)
                          </div>
                        )}
                      </td>
                      <td className="py-2 px-2.5 text-right font-mono tabular-nums text-slate-200">
                        {eng.totalTrades}
                      </td>
                      <td className="py-2 px-2.5 text-right font-mono tabular-nums text-emerald-300">
                        {eng.totalWins}
                      </td>
                      <td className="py-2 px-2.5 text-right font-mono tabular-nums text-rose-300">
                        {eng.totalLosses}
                      </td>
                      <td className="py-2 px-2.5 text-right font-mono tabular-nums font-bold text-white">
                        {eng.totalTrades > 0 ? `${eng.winRatePct.toFixed(1)}%` : '—'}
                      </td>
                      <td
                        className={`py-2 px-2.5 text-right font-mono tabular-nums font-semibold whitespace-nowrap ${
                          eng.netPnl > 0
                            ? 'text-emerald-300'
                            : eng.netPnl < 0
                            ? 'text-rose-300'
                            : 'text-slate-400'
                        }`}
                      >
                        {formatInr(eng.netPnl)}
                      </td>
                      <td className="py-2 px-3 whitespace-nowrap">
                        <span
                          className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${recBadgeClass(
                            eng.recommendationStatus
                          )}`}
                          title={
                            eng.last20TradesCount > 0
                              ? `Last ${eng.last20TradesCount} trades: ${eng.last20WinRatePct}% WR · PF ${eng.last20ProfitFactor ?? '—'}`
                              : 'No closed trades yet'
                          }
                        >
                          {eng.recommendationStatus}
                        </span>
                      </td>
                      <td className="py-2 px-3 whitespace-nowrap">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${
                            eng.executionMode === 'LIVE'
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : 'bg-amber-500/20 text-amber-300'
                          }`}
                          title={eng.autoPausedReason || undefined}
                        >
                          {eng.executionMode}
                          {eng.autoPaused ? ' (AUTO)' : ''}
                        </span>
                      </td>
                      {isAdmin && (
                        <td className="py-2 px-3 text-right whitespace-nowrap">
                          {eng.executionMode === 'LIVE' ? (
                            <button
                              type="button"
                              disabled={busyKey === eng.engineKey}
                              onClick={() => handleSetEngineMode(eng.engineKey, 'PAPER')}
                              className="px-2 py-1 rounded bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-amber-200 text-[10px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                            >
                              <PauseCircle size={11} />
                              <span>Pause</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={busyKey === eng.engineKey}
                              onClick={() => handleSetEngineMode(eng.engineKey, 'LIVE')}
                              className="px-2 py-1 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-200 text-[10px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                            >
                              <PlayCircle size={11} />
                              <span>Re-enable LIVE</span>
                            </button>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
};
