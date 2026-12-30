import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  History,
  Lock,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  TrendingDown,
  XCircle,
} from 'lucide-react';
import { authFetch, safeJsonResponse } from '../../utils/authClient';
import { ConfirmDialogState, formatInr, ToggleSwitch } from './AdminConsoleShared';

type ProposalConfidence = 'HIGH' | 'MEDIUM' | 'LOW';
type ProposalItemStatus = 'PENDING' | 'APPROVED' | 'REJECTED';
type ProposalParentStatus =
  | 'PENDING_APPROVAL'
  | 'APPROVED'
  | 'REJECTED'
  | 'PARTIALLY_APPROVED';

interface ProposedRuleChange {
  changeId: string;
  ruleId: string;
  engineKey: string;
  engineName: string;
  symbol: string;
  field: string;
  oldValue: string | number | boolean;
  proposedValue: string | number | boolean;
  reason: string;
  confidenceLevel: ProposalConfidence;
  status: ProposalItemStatus;
  reviewedBy?: string | null;
  reviewedAt?: string | null;
}

interface WeeklyRuleProposal {
  id: string;
  weekStart: string;
  weekEnd: string;
  createdAt: string;
  manualRun: boolean;
  triggeredBy: string;
  totalTrades: number;
  totalWins: number;
  totalLosses: number;
  netPnL: number;
  winRate: number;
  insufficientData: boolean;
  noticeMessage: string | null;
  topLossPatterns: string[];
  proposedChanges: ProposedRuleChange[];
  status: ProposalParentStatus;
  previousRuleSnapshot: {
    capturedAt: string;
    capturedBy: string;
  } | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  appliedAt: string | null;
  rolledBack: boolean;
  rolledBackAt: string | null;
  rolledBackBy: string | null;
  storageBackend?: 'FIRESTORE' | 'LOCAL_MIRROR';
}

interface WeeklyAnalysisSettings {
  weekendAutoAnalysisEnabled: boolean;
  lastScheduledRunDateIst: string | null;
  updatedBy: string;
  updatedAt: string;
}

interface WeeklyLossAnalysisSectionProps {
  onNotify: (tone: 'success' | 'error', text: string) => void;
  onConfirm: (dialog: ConfirmDialogState) => void;
}

function formatRuleValue(val: string | number | boolean): string {
  if (typeof val === 'boolean') return val ? 'ON' : 'OFF';
  return String(val);
}

function formatStatusLabel(status: ProposalParentStatus, rolledBack: boolean): string {
  if (rolledBack) return 'Rolled Back';
  if (status === 'PENDING_APPROVAL') return 'Pending Approval';
  if (status === 'PARTIALLY_APPROVED') return 'Partially Approved';
  if (status === 'APPROVED') return 'Approved';
  return 'Rejected';
}

function formatShortDate(iso: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
  });
}

function getFieldReadableLabel(field: string): string {
  switch (field) {
    case 'blockOpeningEndIst':
      return 'Opening No-Trade End (IST)';
    case 'blockLunchChopEnabled':
      return 'Lunch-Hour Chop Pause';
    case 'requireTrendConfirmation':
      return 'Strict ADX/VWAP Trend Gate';
    case 'consecutiveLossCooldownCount':
      return 'Cooldown Loss Trigger Count';
    case 'consecutiveLossCooldownMin':
      return 'Consecutive SL Cooldown (min)';
    case 'slippageGuardPct':
      return 'Max Slippage Guard (%)';
    case 'breakevenTriggerPct':
      return 'Breakeven Auto-Lock Trigger (%)';
    case 'engineExecutionMode':
      return 'Engine Execution Mode';
    default:
      return field;
  }
}

export const WeeklyLossAnalysisSection: React.FC<WeeklyLossAnalysisSectionProps> = ({
  onNotify,
  onConfirm,
}) => {
  const [expanded, setExpanded] = useState<boolean>(true);
  const [loading, setLoading] = useState<boolean>(true);
  const [running, setRunning] = useState<boolean>(false);
  const [savingToggle, setSavingToggle] = useState<boolean>(false);
  const [busyChangeId, setBusyChangeId] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);

  const [proposals, setProposals] = useState<WeeklyRuleProposal[]>([]);
  const [settings, setSettings] = useState<WeeklyAnalysisSettings>({
    weekendAutoAnalysisEnabled: true,
    lastScheduledRunDateIst: null,
    updatedBy: 'system',
    updatedAt: '',
  });
  const [pendingItemsCount, setPendingItemsCount] = useState<number>(0);

  const loadData = useCallback(async () => {
    setErrorText(null);
    try {
      const res = await authFetch('/api/admin/weekly-loss-analysis');
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Unable to load weekly loss-trade proposals.');
      }
      setProposals(Array.isArray(json.proposals) ? json.proposals : []);
      setPendingItemsCount(Number(json.pendingItemsCount || 0));
      if (json.settings) {
        setSettings(json.settings);
      }
    } catch (err: any) {
      setErrorText(err?.message || 'Failed to load weekly analysis data.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const latestProposal = proposals[0] || null;

  const pendingChanges = useMemo(() => {
    const items: Array<{ proposal: WeeklyRuleProposal; change: ProposedRuleChange }> = [];
    for (const p of proposals) {
      for (const c of p.proposedChanges || []) {
        if (c.status === 'PENDING') {
          items.push({ proposal: p, change: c });
        }
      }
    }
    return items;
  }, [proposals]);

  const mostRecentRollbackEligibleId = useMemo(() => {
    for (const p of proposals) {
      if (
        !p.rolledBack &&
        p.previousRuleSnapshot &&
        (p.status === 'APPROVED' || p.status === 'PARTIALLY_APPROVED')
      ) {
        return p.id;
      }
    }
    return null;
  }, [proposals]);

  const handleRunNow = async () => {
    setRunning(true);
    setErrorText(null);
    try {
      const res = await authFetch('/api/admin/weekly-loss-analysis/run', {
        method: 'POST',
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Weekly loss-trade analysis failed.');
      }
      const created: WeeklyRuleProposal = json.proposal;
      setExpanded(true);
      await loadData();
      onNotify(
        'success',
        created.insufficientData
          ? 'Weekly stats updated. Insufficient closed trades (< 3) for rule proposals.'
          : `Weekly analysis completed (${created.proposedChanges.length} pending proposal${
              created.proposedChanges.length === 1 ? '' : 's'
            }). Live rules unchanged.`
      );
    } catch (err: any) {
      const msg = err?.message || 'Failed to run weekly analysis.';
      setErrorText(msg);
      onNotify('error', msg);
    } finally {
      setRunning(false);
    }
  };

  const handleToggleWeekendAuto = async (nextVal: boolean) => {
    setSavingToggle(true);
    try {
      const res = await authFetch('/api/admin/weekly-loss-analysis/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ weekendAutoAnalysisEnabled: nextVal }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Failed to update weekend auto-analysis preference.');
      }
      setSettings(json.settings);
      onNotify(
        'success',
        `Weekend Auto-Analysis turned ${nextVal ? 'ON (analysis only)' : 'OFF'}.`
      );
    } catch (err: any) {
      onNotify('error', err?.message || 'Failed to save toggle.');
    } finally {
      setSavingToggle(false);
    }
  };

  const executeDecision = async (
    proposalId: string,
    changeId: string,
    action: 'APPROVE' | 'REJECT'
  ) => {
    setBusyChangeId(changeId);
    try {
      const res = await authFetch(`/api/admin/weekly-loss-analysis/${proposalId}/decision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ changeId, action }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Failed to apply decision.');
      }
      await loadData();
      onNotify(
        'success',
        action === 'APPROVE'
          ? 'Rule change approved & applied. Snapshot saved for 1-click rollback.'
          : 'Proposal rejected. Live rules were not modified.'
      );
    } catch (err: any) {
      onNotify('error', err?.message || 'Decision failed.');
    } finally {
      setBusyChangeId(null);
    }
  };

  const handleRequestApprove = (proposal: WeeklyRuleProposal, change: ProposedRuleChange) => {
    onConfirm({
      title: 'Approve & Apply Rule Change?',
      message: `${change.engineName} (${change.symbol})\n${getFieldReadableLabel(
        change.field
      )}: ${formatRuleValue(change.oldValue)} -> ${formatRuleValue(
        change.proposedValue
      )}\n\nA full snapshot of your current live rules will be saved first for 1-click rollback. Global upward-only TSL, uncapped upside, daily hard square-off, and kill-switch remain untouched.`,
      confirmLabel: 'Approve & Apply',
      tone: 'primary',
      onConfirm: () => executeDecision(proposal.id, change.changeId, 'APPROVE'),
    });
  };

  const handleRequestRollback = (proposal: WeeklyRuleProposal) => {
    onConfirm({
      title: 'Rollback Live Rules?',
      message: `Restore the live rule configuration from the snapshot saved before applying changes in proposal ${proposal.weekStart} to ${proposal.weekEnd}?`,
      confirmLabel: 'Rollback Rules',
      tone: 'danger',
      onConfirm: async () => {
        try {
          const res = await authFetch(`/api/admin/weekly-loss-analysis/${proposal.id}/rollback`, {
            method: 'POST',
          });
          const json = await safeJsonResponse(res);
          if (!res.ok || !json?.success) {
            throw new Error(json?.error || 'Failed to roll back rules.');
          }
          await loadData();
          onNotify('success', 'Live rules restored from previousRuleSnapshot.');
        } catch (err: any) {
          onNotify('error', err?.message || 'Rollback failed.');
        }
      },
    });
  };

  return (
    <section
      aria-label="Weekly Self-Analysis and Rule Proposals"
      className="rounded-xl bg-[#131A26] border border-[#1E293B] overflow-hidden"
    >
      {/* Header Row */}
      <div className="px-4 sm:px-5 py-3.5 bg-[#0B0F19]/60 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          className="flex items-center gap-2.5 text-left min-w-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50 rounded-md"
        >
          <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-400 shrink-0">
            <TrendingDown className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-white">
                Weekly Self-Analysis & Rule Proposals
              </h3>
              {pendingItemsCount > 0 && (
                <span className="inline-flex items-center rounded-full bg-amber-500/15 border border-amber-500/40 px-2 py-0.5 text-[11px] font-semibold text-amber-300 tabular-nums">
                  {pendingItemsCount} Pending
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-400">
              Analysis only · Admin approval required before any rule change goes live
            </p>
          </div>
          <span className="ml-1 text-slate-400 shrink-0">
            {expanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </span>
        </button>

        {/* Action Bar */}
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2 text-xs text-slate-300">
            <span className="whitespace-nowrap">Weekend Auto-Analysis</span>
            <ToggleSwitch
              checked={settings.weekendAutoAnalysisEnabled}
              disabled={savingToggle}
              label="Toggle Weekend Auto-Analysis"
              onChange={handleToggleWeekendAuto}
            />
          </div>
          <button
            type="button"
            disabled={running}
            onClick={handleRunNow}
            className="inline-flex items-center gap-1.5 min-h-[36px] px-3.5 py-1.5 rounded-lg bg-[#10B981] hover:bg-emerald-400 disabled:opacity-60 text-slate-950 text-xs font-semibold whitespace-nowrap cursor-pointer transition-colors"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${running ? 'animate-spin' : ''}`} />
            {running ? 'Analyzing…' : 'Run Weekly Analysis Now'}
          </button>
        </div>
      </div>

      {expanded && (
        <div className="p-4 sm:p-5 space-y-5">
          {errorText && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200 flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-rose-400 shrink-0" />
              <span>{errorText}</span>
            </div>
          )}

          {/* Immutable Protection Assurance */}
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
            <Lock className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
            <span>
              Protected immutable rules: upward-only Trailing SL, uncapped upside, daily hard
              square-off, and daily loss kill-switch cannot be altered by proposals.
            </span>
          </div>

          {loading ? (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              {[0, 1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="h-16 rounded-lg bg-[#0B0F19] border border-[#1E293B] animate-pulse"
                />
              ))}
            </div>
          ) : !latestProposal ? (
            <div className="rounded-lg bg-[#0B0F19]/60 border border-[#1E293B] p-6 text-center space-y-2">
              <ShieldCheck className="h-6 w-6 text-slate-500 mx-auto" />
              <p className="text-sm font-medium text-slate-200">No weekly analysis reports yet</p>
              <p className="text-xs text-slate-400">
                Click <strong className="text-slate-200">Run Weekly Analysis Now</strong> to review
                the past 7 days of closed trades without modifying any live rules.
              </p>
            </div>
          ) : (
            <>
              {/* Latest Analysis Summary Card */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-slate-200">
                    Latest 7-Day Window: {formatShortDate(latestProposal.weekStart)} –{' '}
                    {formatShortDate(latestProposal.weekEnd)}
                  </span>
                  <span className="text-[11px] text-slate-400 tabular-nums">
                    {latestProposal.manualRun ? 'Manual Run' : 'Weekend Scheduler'} ·{' '}
                    {latestProposal.storageBackend === 'FIRESTORE'
                      ? 'Synced to Firestore'
                      : 'Local Mirror'}
                  </span>
                </div>

                {/* 4 Compact KPI Tiles */}
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                  <div className="rounded-lg bg-[#0B0F19] border border-[#1E293B] px-3.5 py-3">
                    <div className="text-[11px] text-slate-400">Total Trades</div>
                    <div className="mt-1 font-mono text-lg font-bold text-white tabular-nums">
                      {Number.isFinite(Number(latestProposal?.totalTrades))
                        ? Number(latestProposal.totalTrades)
                        : 0}
                    </div>
                  </div>
                  <div className="rounded-lg bg-[#0B0F19] border border-[#1E293B] px-3.5 py-3">
                    <div className="text-[11px] text-slate-400">Win Rate %</div>
                    <div
                      className={`mt-1 font-mono text-lg font-bold tabular-nums ${
                        (Number.isFinite(Number(latestProposal?.winRate))
                          ? Number(latestProposal.winRate)
                          : 0) >= 50
                          ? 'text-emerald-400'
                          : 'text-amber-400'
                      }`}
                    >
                      {(Number.isFinite(Number(latestProposal?.winRate))
                        ? Number(latestProposal.winRate)
                        : 0
                      ).toFixed(1)}
                      %
                    </div>
                  </div>
                  <div className="rounded-lg bg-[#0B0F19] border border-[#1E293B] px-3.5 py-3">
                    <div className="text-[11px] text-slate-400">Losing Trades</div>
                    <div className="mt-1 font-mono text-lg font-bold text-rose-400 tabular-nums">
                      {Number.isFinite(Number(latestProposal?.totalLosses))
                        ? Number(latestProposal.totalLosses)
                        : 0}
                    </div>
                  </div>
                  <div className="rounded-lg bg-[#0B0F19] border border-[#1E293B] px-3.5 py-3">
                    <div className="text-[11px] text-slate-400">7-Day Net PnL</div>
                    <div
                      className={`mt-1 font-mono text-lg font-bold tabular-nums ${
                        (Number.isFinite(Number(latestProposal?.netPnL))
                          ? Number(latestProposal.netPnL)
                          : 0) >= 0
                          ? 'text-emerald-400'
                          : 'text-rose-400'
                      }`}
                    >
                      {formatInr(
                        Number.isFinite(Number(latestProposal?.netPnL))
                          ? Number(latestProposal.netPnL)
                          : 0
                      )}
                    </div>
                  </div>
                </div>

                {/* Insufficient sample notice OR Top Loss Patterns */}
                {latestProposal.insufficientData && latestProposal.noticeMessage && (
                  <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
                    {latestProposal.noticeMessage}
                  </div>
                )}

                <div className="rounded-lg bg-[#0B0F19]/60 border border-[#1E293B] px-4 py-3">
                  <div className="text-xs font-semibold text-slate-200 mb-2">Top Loss Patterns</div>
                  <ul className="space-y-1.5 text-xs text-slate-300 list-disc pl-4">
                    {(latestProposal.topLossPatterns || []).map((pattern, idx) => (
                      <li key={idx} className="leading-snug">
                        {pattern}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>

              {/* Pending Rule Proposals List */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="text-xs font-semibold text-slate-200">
                    Pending Rule Proposals ({pendingChanges.length})
                  </h4>
                </div>

                {pendingChanges.length === 0 ? (
                  <div className="rounded-lg bg-[#0B0F19]/40 border border-[#1E293B] px-4 py-3 text-xs text-slate-400">
                    No pending rule changes awaiting approval.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {pendingChanges.map(({ proposal, change }) => {
                      const isBusy = busyChangeId === change.changeId;
                      return (
                        <div
                          key={change.changeId}
                          className="rounded-lg bg-[#0B0F19] border border-[#1E293B] p-4 space-y-3"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2 text-xs">
                                <span className="font-semibold text-white">
                                  {change.engineName}
                                </span>
                                <span aria-hidden="true" className="text-slate-600">
                                  ·
                                </span>
                                <span className="font-mono text-slate-300">{change.symbol}</span>
                              </div>
                              <div className="text-[11px] text-slate-400 mt-0.5">
                                {getFieldReadableLabel(change.field)}
                              </div>
                            </div>

                            <span
                              className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border ${
                                change.confidenceLevel === 'HIGH'
                                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                                  : change.confidenceLevel === 'MEDIUM'
                                  ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                                  : 'bg-slate-800 border-slate-600 text-slate-300'
                              }`}
                            >
                              {change.confidenceLevel} confidence
                            </span>
                          </div>

                          {/* Exact Diff: Old Value -> Proposed Value */}
                          <div className="flex flex-wrap items-center gap-2 text-xs font-mono tabular-nums">
                            <span className="rounded bg-amber-500/10 border border-amber-500/35 px-2.5 py-1 text-amber-300">
                              {formatRuleValue(change.oldValue)}
                            </span>
                            <ArrowRight className="h-3.5 w-3.5 text-slate-500" />
                            <span className="rounded bg-emerald-500/10 border border-emerald-500/35 px-2.5 py-1 text-emerald-300 font-semibold">
                              {formatRuleValue(change.proposedValue)}
                            </span>
                          </div>

                          <p className="text-xs text-slate-300 leading-relaxed">{change.reason}</p>

                          <div className="flex flex-wrap items-center gap-2 pt-1">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleRequestApprove(proposal, change)}
                              className="inline-flex items-center gap-1.5 min-h-[34px] px-3.5 py-1.5 rounded-lg bg-[#10B981] hover:bg-emerald-400 disabled:opacity-60 text-slate-950 text-xs font-semibold cursor-pointer transition-colors"
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              Approve & Apply
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                executeDecision(proposal.id, change.changeId, 'REJECT')
                              }
                              className="inline-flex items-center gap-1.5 min-h-[34px] px-3.5 py-1.5 rounded-lg bg-[#131A26] hover:bg-slate-800 border border-[#1E293B] disabled:opacity-60 text-slate-200 text-xs font-semibold cursor-pointer transition-colors"
                            >
                              <XCircle className="h-3.5 w-3.5 text-rose-400" />
                              Reject
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Proposal History & 1-Click Rollback */}
              <div className="space-y-2.5 pt-2 border-t border-[#1E293B]">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
                  <History className="h-3.5 w-3.5 text-slate-400" />
                  <span>Proposal History & Rollback</span>
                </div>

                <div className="overflow-x-auto rounded-lg border border-[#1E293B]">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[#0B0F19] text-[11px] text-slate-400 border-b border-[#1E293B]">
                      <tr>
                        <th className="px-3.5 py-2 font-medium">Week Range</th>
                        <th className="px-3.5 py-2 font-medium">Status</th>
                        <th className="px-3.5 py-2 font-medium text-right">Changes Applied</th>
                        <th className="px-3.5 py-2 font-medium text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#1E293B] bg-[#0B0F19]/40">
                      {proposals.slice(0, 8).map((p) => {
                        const appliedCount = (p.proposedChanges || []).filter(
                          (c) => c.status === 'APPROVED'
                        ).length;
                        const canRollback = p.id === mostRecentRollbackEligibleId;
                        return (
                          <tr key={p.id} className="hover:bg-[#131A26]/70">
                            <td className="px-3.5 py-2.5 font-mono text-slate-200 tabular-nums whitespace-nowrap">
                              {formatShortDate(p.weekStart)} – {formatShortDate(p.weekEnd)}
                            </td>
                            <td className="px-3.5 py-2.5 whitespace-nowrap">
                              <span
                                className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                                  p.rolledBack
                                    ? 'bg-slate-800 border-slate-600 text-slate-300'
                                    : p.status === 'APPROVED'
                                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                                    : p.status === 'PARTIALLY_APPROVED'
                                    ? 'bg-sky-500/15 border-sky-500/40 text-sky-300'
                                    : p.status === 'REJECTED'
                                    ? 'bg-rose-500/15 border-rose-500/40 text-rose-300'
                                    : 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                                }`}
                              >
                                {formatStatusLabel(p.status, p.rolledBack)}
                              </span>
                            </td>
                            <td className="px-3.5 py-2.5 text-right font-mono tabular-nums text-slate-300">
                              {appliedCount} / {(p.proposedChanges || []).length}
                            </td>
                            <td className="px-3.5 py-2.5 text-right whitespace-nowrap">
                              {canRollback ? (
                                <button
                                  type="button"
                                  onClick={() => handleRequestRollback(p)}
                                  className="inline-flex items-center gap-1 min-h-[30px] px-2.5 py-1 rounded-md border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 text-[11px] font-semibold cursor-pointer transition-colors"
                                >
                                  <RotateCcw className="h-3 w-3" />
                                  Rollback Rules
                                </button>
                              ) : (
                                <span className="text-[11px] text-slate-500">
                                  {p.rolledBack ? 'Restored' : '—'}
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
};
