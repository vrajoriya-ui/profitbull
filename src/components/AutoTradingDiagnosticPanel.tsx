import React, { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import type { AutoTradingDiagnosticField, AutoTradingDiagnosticReport } from '../types/scanner';
import { authFetch, safeJsonResponse } from '../utils/authClient';

interface AutoTradingDiagnosticPanelProps {
  diagnostic?: AutoTradingDiagnosticReport | null;
  onRefreshParent?: () => void;
}

const DIAGNOSTIC_ROWS: Array<{
  key: keyof AutoTradingDiagnosticReport['fields'];
  label: string;
}> = [
  { key: 'scannerStatus', label: 'Scanner Status' },
  { key: 'signalGenerated', label: 'Signal Generated' },
  { key: 'autoExecutionFunctionTriggered', label: 'Auto Execution Function Triggered' },
  { key: 'angelOneApiRequestSent', label: 'Angel One API Request Sent' },
  { key: 'angelOneApiResponse', label: 'Angel One API Response' },
  { key: 'orderId', label: 'Order ID' },
  { key: 'orderBookStatus', label: 'Order Book Status' },
  { key: 'tradeBookExecution', label: 'Trade Book Execution' },
  { key: 'stopLossAutomation', label: 'Stop Loss Automation' },
  { key: 'targetAutomation', label: 'Target Automation' },
  { key: 'automaticExitStatus', label: 'Automatic Exit Status' },
];

function getFieldStatusBadge(status: AutoTradingDiagnosticField['status']) {
  switch (status) {
    case 'PASS':
      return {
        textClass: 'text-emerald-400',
        Icon: CheckCircle2,
      };
    case 'FAIL':
      return {
        textClass: 'text-rose-400',
        Icon: XCircle,
      };
    case 'WARN':
      return {
        textClass: 'text-amber-300',
        Icon: AlertTriangle,
      };
    case 'IDLE':
    default:
      return {
        textClass: 'text-slate-400',
        Icon: Clock,
      };
  }
}

export const AutoTradingDiagnosticPanel: React.FC<AutoTradingDiagnosticPanelProps> = ({
  diagnostic: initialDiagnostic,
  onRefreshParent,
}) => {
  const [liveDiagnostic, setLiveDiagnostic] = useState<AutoTradingDiagnosticReport | null>(null);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [isSyncingOrderBook, setIsSyncingOrderBook] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);

  const report = liveDiagnostic || initialDiagnostic || null;

  const handleRefreshDiagnostic = async () => {
    setIsRefreshing(true);
    setErrorMsg(null);
    try {
      const res = await authFetch('/api/algo/auto-trading-diagnostic?refreshBooks=1');
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success || !json?.diagnostic) {
        setErrorMsg(json?.error || 'Failed to refresh execution diagnostic.');
        return;
      }
      setLiveDiagnostic(json.diagnostic as AutoTradingDiagnosticReport);
      if (onRefreshParent) onRefreshParent();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to run read-only diagnostic check.');
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleSyncOrderBook = async () => {
    setIsSyncingOrderBook(true);
    setErrorMsg(null);
    setSyncNotice(null);
    try {
      const syncRes = await authFetch('/api/algo/angel/reconcile-orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const syncJson = await safeJsonResponse(syncRes);
      if (!syncRes.ok || syncJson?.success === false) {
        setErrorMsg(syncJson?.error || 'Order Book synchronization failed.');
      } else {
        setSyncNotice(
          syncJson?.message ||
            `Order Book synced (${syncJson?.syncedCount ?? 0} updated, ${syncJson?.importedCount ?? 0} imported, ${syncJson?.closedCount ?? 0} closed).`
        );
      }

      const diagRes = await authFetch('/api/algo/auto-trading-diagnostic?refreshBooks=1');
      const diagJson = await safeJsonResponse(diagRes);
      if (diagRes.ok && diagJson?.success && diagJson?.diagnostic) {
        setLiveDiagnostic(diagJson.diagnostic as AutoTradingDiagnosticReport);
      }
      if (onRefreshParent) onRefreshParent();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to synchronize Angel One Order Book.');
    } finally {
      setIsSyncingOrderBook(false);
    }
  };

  if (!report) {
    return null;
  }

  const isConfirmedActive = report.isConfirmedAutoTradingActive === true;

  return (
    <section className="rounded-2xl bg-[#0c1426] border border-slate-800/80 overflow-hidden">
      {/* Diagnostic Header */}
      <div className="px-5 py-4 border-b border-slate-800/80 flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <h3 className="text-sm font-bold text-white tracking-tight flex items-center gap-2">
              {isConfirmedActive ? (
                <ShieldCheck size={16} className="text-emerald-400 shrink-0" />
              ) : (
                <ShieldAlert size={16} className="text-amber-400 shrink-0" />
              )}
              <span>Auto Trading Execution Diagnostic</span>
            </h3>
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md border text-[11px] font-mono font-bold ${
                isConfirmedActive
                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                  : report.verdict === 'PAPER TRADING MODE'
                  ? 'bg-slate-800 border-slate-700 text-slate-200'
                  : 'bg-rose-500/15 border-rose-500/40 text-rose-300'
              }`}
            >
              <Activity size={12} />
              <span>{report.verdict}</span>
            </span>
          </div>
          <p className="text-xs text-slate-400 max-w-3xl">{report.summary}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-mono text-slate-500 hidden lg:inline">
            Read-Only Audit (Zero Live Test Orders)
          </span>
          <button
            type="button"
            onClick={handleSyncOrderBook}
            disabled={isSyncingOrderBook || isRefreshing}
            className="min-h-[34px] px-3 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/40 text-cyan-200 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors disabled:opacity-50"
          >
            <RefreshCw size={12} className={isSyncingOrderBook ? 'animate-spin text-cyan-300' : ''} />
            <span>{isSyncingOrderBook ? 'Syncing Order Book...' : 'Sync Order Book Status'}</span>
          </button>
          <button
            type="button"
            onClick={handleRefreshDiagnostic}
            disabled={isRefreshing || isSyncingOrderBook}
            className="min-h-[34px] px-3 py-1.5 rounded-lg bg-[#080f1f] hover:bg-slate-900 border border-slate-700 text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors disabled:opacity-50"
          >
            <RefreshCw size={12} className={isRefreshing ? 'animate-spin text-cyan-400' : ''} />
            <span>{isRefreshing ? 'Verifying...' : 'Run Audit Check'}</span>
          </button>
        </div>
      </div>

      {syncNotice && (
        <div className="px-5 py-2.5 bg-emerald-950/45 border-b border-emerald-500/35 text-emerald-200 text-xs flex items-center justify-between gap-2">
          <span>{syncNotice}</span>
          <button
            type="button"
            onClick={() => setSyncNotice(null)}
            className="text-[11px] font-mono opacity-80 hover:opacity-100 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {errorMsg && (
        <div className="px-5 py-2.5 bg-rose-950/50 border-b border-rose-500/40 text-rose-200 text-xs">
          {errorMsg}
        </div>
      )}

      {/* 11-Field Execution Audit Table */}
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="bg-[#080f1f] border-b border-slate-800/80 text-slate-400 uppercase tracking-wider text-[10px] font-mono">
              <th className="py-2.5 px-5 font-semibold w-64">Audit Checkpoint</th>
              <th className="py-2.5 px-4 font-semibold w-72">Current Status</th>
              <th className="py-2.5 px-5 font-semibold">Verification Detail</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70">
            {DIAGNOSTIC_ROWS.map(({ key, label }) => {
              const field = report.fields[key];
              const { textClass, Icon } = getFieldStatusBadge(field.status);
              return (
                <tr key={key} className="hover:bg-slate-900/35 transition-colors">
                  <td className="py-2.5 px-5 font-medium text-slate-200 whitespace-nowrap">
                    {label}
                  </td>
                  <td className="py-2.5 px-4 font-mono font-semibold whitespace-nowrap">
                    <span className={`inline-flex items-center gap-1.5 ${textClass}`}>
                      <Icon size={13} className="shrink-0" />
                      <span>{field.value}</span>
                    </span>
                  </td>
                  <td className="py-2.5 px-5 text-slate-400">{field.detail}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Blockers / Requirements Footer */}
      {report.manualBlockers.length > 0 && (
        <div className="px-5 py-3.5 bg-[#080f1f] border-t border-slate-800/80 space-y-1.5">
          <div className="text-[11px] font-mono font-semibold uppercase tracking-wider text-amber-300">
            Active Execution Blockers ({report.manualBlockers.length})
          </div>
          <ul className="space-y-1 text-xs text-slate-300 list-disc list-inside">
            {report.manualBlockers.map((blocker, idx) => (
              <li key={idx}>{blocker}</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
};
