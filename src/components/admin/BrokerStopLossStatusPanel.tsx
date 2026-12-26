import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, RefreshCw, ShieldCheck } from 'lucide-react';
import { authFetch, safeJsonResponse } from '../../utils/authClient';

export type BrokerSlStatusType =
  | 'ACTIVE_ON_BROKER'
  | 'MODIFIED'
  | 'MISSING_ALERT'
  | 'EMERGENCY_EXITED'
  | 'SL_HIT'
  | 'CLOSED'
  | 'PAPER_LOCAL'
  | 'PENDING_ENTRY';

interface ActiveTradeSlRow {
  tradeId: string;
  engine: string;
  tradingsymbol: string;
  exchange: 'NFO' | 'BFO' | 'MCX';
  clientCode: string | null;
  subscriberEmail: string;
  side: 'BUY' | 'SELL';
  quantity: number;
  lots: number;
  executionMode: 'BROKER_LIVE' | 'PAPER_TRADING';
  entryPrice: number;
  currentSL: number;
  slOrderId: string | null;
  brokerSLStatus: BrokerSlStatusType;
  exitInProgress: boolean;
  lastSlError: string | null;
  status: 'OPEN' | 'CLOSED' | 'EMERGENCY_EXITED' | 'SL_HIT';
  updatedAtIso: string;
}

interface BrokerSlAlertRow {
  alertId: string;
  severity: 'CRITICAL' | 'WARNING' | 'INFO';
  eventType: string;
  tradeId: string;
  engine: string;
  tradingsymbol: string;
  slOrderId: string | null;
  emergencyExitOrderId: string | null;
  message: string;
  createdAtIso: string;
}

interface BrokerSlSummaryResponse {
  success: boolean;
  activeTrades: ActiveTradeSlRow[];
  recentClosedAlerts: ActiveTradeSlRow[];
  alerts: BrokerSlAlertRow[];
  counts: {
    totalOpen: number;
    activeOnBroker: number;
    modified: number;
    missingAlert: number;
    emergencyExited: number;
    paperLocal: number;
  };
  generatedAtIso: string;
}

function statusBadgeClass(status: BrokerSlStatusType): string {
  switch (status) {
    case 'ACTIVE_ON_BROKER':
      return 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300';
    case 'MODIFIED':
      return 'border-sky-500/40 bg-sky-500/15 text-sky-300';
    case 'MISSING_ALERT':
      return 'border-rose-500/50 bg-rose-500/20 text-rose-300';
    case 'EMERGENCY_EXITED':
      return 'border-amber-500/50 bg-amber-500/20 text-amber-300';
    case 'SL_HIT':
      return 'border-purple-500/40 bg-purple-500/15 text-purple-300';
    default:
      return 'border-slate-600/60 bg-slate-800/70 text-slate-300';
  }
}

export const BrokerStopLossStatusPanel: React.FC = () => {
  const [data, setData] = useState<BrokerSlSummaryResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await authFetch('/api/admin/broker-sl/status');
      const json = await safeJsonResponse<BrokerSlSummaryResponse>(res);
      if (!res.ok || !json?.success) {
        setError((json as any)?.error || `HTTP ${res.status}`);
        return;
      }
      setData(json);
    } catch (err: any) {
      setError(err?.message || 'Unable to load broker SL status.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const id = window.setInterval(() => {
      void load();
    }, 15000);
    return () => window.clearInterval(id);
  }, [load]);

  const rows = [
    ...(data?.activeTrades || []),
    ...(data?.recentClosedAlerts || []),
  ].slice(0, 20);
  const criticalAlerts = (data?.alerts || []).filter(
    (a) => a.severity === 'CRITICAL' || a.severity === 'WARNING'
  ).slice(0, 5);

  return (
    <div className="rounded-xl border border-slate-700/80 bg-slate-900/75 p-4 text-slate-100">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
        <div className="flex items-center gap-2">
          <ShieldCheck size={16} className="text-emerald-400" />
          <h3 className="text-sm font-semibold tracking-tight text-white">
            Broker-Side Stop-Loss &amp; Trailing SL Guard
          </h3>
          {data?.counts && (
            <span className="rounded border border-slate-700 bg-slate-800/80 px-2 py-0.5 text-[11px] font-medium text-slate-300">
              {data.counts.activeOnBroker + data.counts.modified} Live on Broker
              {data.counts.missingAlert > 0 ? ` · ${data.counts.missingAlert} Missing` : ''}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:bg-slate-700 disabled:opacity-50"
        >
          <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
          Refresh
        </button>
      </div>

      {error && (
        <div className="mb-3 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
          {error}
        </div>
      )}

      {criticalAlerts.length > 0 && (
        <div className="mb-3 space-y-1.5">
          {criticalAlerts.map((a) => (
            <div
              key={a.alertId}
              className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-100"
            >
              <AlertTriangle size={14} className="mt-0.5 shrink-0 text-amber-300" />
              <div className="min-w-0">
                <span className="font-semibold">{a.tradingsymbol}</span>{' '}
                <span className="text-amber-200/80">({a.engine})</span>: {a.message}
              </div>
            </div>
          ))}
        </div>
      )}

      {rows.length === 0 ? (
        <div className="rounded-lg border border-slate-800 bg-slate-950/40 px-3 py-4 text-center text-xs text-slate-400">
          No active trades tracked yet. Live entries automatically place broker-side STOPLOSS_LIMIT orders and persist slOrderId here.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 text-[11px] uppercase tracking-wider text-slate-400">
              <tr>
                <th className="py-2 pr-3">Symbol / Engine</th>
                <th className="py-2 pr-3">Account</th>
                <th className="py-2 pr-3 text-right">entryPrice</th>
                <th className="py-2 pr-3 text-right">currentSL</th>
                <th className="py-2 pr-3">slOrderId</th>
                <th className="py-2">brokerSLStatus</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {rows.map((row) => (
                <tr key={row.tradeId} className="hover:bg-slate-800/40">
                  <td className="py-2 pr-3">
                    <div className="font-medium text-white">{row.tradingsymbol}</div>
                    <div className="text-[10px] text-slate-400">
                      {row.exchange} · {row.engine} · {row.quantity} qty
                    </div>
                  </td>
                  <td className="py-2 pr-3 text-slate-300">
                    {row.clientCode || row.subscriberEmail || 'ADMIN'}
                  </td>
                  <td className="py-2 pr-3 text-right font-mono text-slate-200">
                    ₹{row.entryPrice.toFixed(2)}
                  </td>
                  <td className="py-2 pr-3 text-right font-mono text-amber-300">
                    ₹{row.currentSL.toFixed(2)}
                  </td>
                  <td className="py-2 pr-3 font-mono text-[11px] text-slate-300">
                    {row.slOrderId || '—'}
                  </td>
                  <td className="py-2">
                    <span
                      className={`inline-block rounded border px-2 py-0.5 text-[10px] font-semibold tracking-wide ${statusBadgeClass(
                        row.brokerSLStatus
                      )}`}
                    >
                      {row.brokerSLStatus}
                    </span>
                    {row.lastSlError && (
                      <div className="mt-0.5 max-w-[220px] truncate text-[10px] text-rose-300" title={row.lastSlError}>
                        {row.lastSlError}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
