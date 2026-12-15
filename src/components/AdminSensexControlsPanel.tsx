import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  History,
  RefreshCw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Zap,
} from 'lucide-react';
import { PB_ICON_STROKE } from './ui/PremiumIcon';
import type {
  SensexAdminConfig,
  SensexAuditLogEntry,
  SensexDashboardData,
  SensexOptionDirectionMode,
  SensexOrderType,
  SensexStrikePreference,
} from '../types/scanner';
import { authFetch, safeJsonResponse } from '../utils/authClient';
import { SensexOptionsDashboard } from './SensexOptionsDashboard';
import { TradingModeBadge } from './TradingModeBadge';

interface AdminSensexControlsPanelProps {
  onNotify?: (type: 'success' | 'error', text: string) => void;
}

export const AdminSensexControlsPanel: React.FC<AdminSensexControlsPanelProps> = ({
  onNotify,
}) => {
  const [config, setConfig] = useState<SensexAdminConfig | null>(null);
  const [dashboard, setDashboard] = useState<SensexDashboardData | null>(null);
  const [auditLogs, setAuditLogs] = useState<SensexAuditLogEntry[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [squaringOffAll, setSquaringOffAll] = useState<boolean>(false);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const loadAdminSensex = useCallback(async () => {
    setLoading(true);
    try {
      const res = await authFetch('/api/admin/sensex/config');
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Failed to load SENSEX Options admin configuration.');
      }
      setConfig(json.config);
      setDashboard(json.dashboard);
      setAuditLogs(Array.isArray(json.auditLogs) ? json.auditLogs : []);
    } catch (err: any) {
      setBanner({
        type: 'error',
        text: err?.message || 'Unable to load SENSEX Admin controls.',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAdminSensex();
  }, [loadAdminSensex]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!config) return;
    setSaving(true);
    setBanner(null);
    try {
      const { executionMode: _ignoredMode, ...safeConfig } = config;
      const res = await authFetch('/api/admin/sensex/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(safeConfig),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Failed to save SENSEX Options settings.');
      }
      setConfig(json.config);
      setDashboard(json.dashboard);
      setAuditLogs(Array.isArray(json.auditLogs) ? json.auditLogs : []);
      const msg = `SENSEX Options settings saved (${json.config.directionMode} · ${json.config.strikePreference}).`;
      setBanner({ type: 'success', text: msg });
      onNotify?.('success', msg);
    } catch (err: any) {
      const msg = err?.message || 'Unable to save SENSEX Options configuration.';
      setBanner({ type: 'error', text: msg });
      onNotify?.('error', msg);
    } finally {
      setSaving(false);
    }
  };

  const handleSquareOffAll = async () => {
    setSquaringOffAll(true);
    setBanner(null);
    try {
      const res = await authFetch('/api/admin/sensex/square-off-all', { method: 'POST' });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Square-off failed.');
      }
      if (json.dashboard) setDashboard(json.dashboard);
      if (Array.isArray(json.auditLogs)) setAuditLogs(json.auditLogs);
      const msg = `Squared off ${json.closedCount} open SENSEX position(s) across accounts.`;
      setBanner({ type: 'success', text: msg });
      onNotify?.('success', msg);
    } catch (err: any) {
      const msg = err?.message || 'Square-off failed.';
      setBanner({ type: 'error', text: msg });
      onNotify?.('error', msg);
    } finally {
      setSquaringOffAll(false);
    }
  };

  if (loading || !config) {
    return (
      <div className="rounded-xl bg-[#0D1322] border border-slate-800/80 p-8 flex items-center justify-center gap-2 text-xs text-slate-400">
        <RefreshCw size={15} strokeWidth={PB_ICON_STROKE} className="animate-spin text-orange-400" />
        <span>Loading BSE SENSEX Options Admin Controls...</span>
      </div>
    );
  }

  const liveSafety = dashboard?.liveSafety;
  const activeLotSize = dashboard?.contractMaster.activeLotSize || 20;

  return (
    <div className="space-y-6">
      {/* Header & Global Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-base font-bold text-white">
            BSE SENSEX Options · Admin Trading Controls
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Isolated BFO segment controls — changes here never affect NIFTY, BANK NIFTY, or F&amp;O Stock trading.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={loadAdminSensex}
            className="h-9 px-3 rounded-lg border border-slate-700 bg-[#0D1322] hover:bg-slate-800 text-xs font-medium text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw size={13} strokeWidth={PB_ICON_STROKE} />
            <span>Reload</span>
          </button>
          <button
            type="button"
            onClick={handleSquareOffAll}
            disabled={squaringOffAll}
            className="h-9 px-3.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
          >
            {squaringOffAll ? 'Squaring Off...' : 'Square-Off All SENSEX'}
          </button>
        </div>
      </div>

      {banner && (
        <div
          className={`rounded-xl px-4 py-2.5 border text-xs font-medium flex items-center justify-between gap-2 ${
            banner.type === 'success'
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
              : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
          }`}
        >
          <span>{banner.text}</span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="opacity-70 hover:opacity-100 px-1 cursor-pointer"
          >
            ×
          </button>
        </div>
      )}

      {/* Centralized Settings Console Summary (Single Source of Truth) */}
      <section className="rounded-xl bg-[#0D1322] border border-slate-800/80 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-800/70">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Sliders size={16} strokeWidth={PB_ICON_STROKE} className="text-orange-400" />
            <span>Active SENSEX Parameters (Synced from Settings Console)</span>
          </div>
          <div className="flex items-center gap-2">
            <TradingModeBadge mode={config.executionMode} compact />
            <button
              type="button"
              onClick={() => {
                if (typeof window !== 'undefined') {
                  window.dispatchEvent(new CustomEvent('profitbull:open-settings-console'));
                }
              }}
              title="Edit SENSEX & global strategy parameters in Settings Console"
              className="h-8 px-3 rounded-lg bg-orange-500/15 hover:bg-orange-500/25 border border-orange-500/40 text-orange-300 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors"
            >
              <Sliders size={13} />
              <span>Edit in Settings Console</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
          <div className="rounded-lg bg-[#080E1C] border border-slate-800/80 p-3">
            <div className="text-[11px] text-slate-400">Segment Status</div>
            <div className={`font-mono font-semibold mt-1 ${config.enabled ? 'text-emerald-400' : 'text-slate-400'}`}>
              {config.enabled ? 'ENABLED' : 'STANDBY'}
            </div>
          </div>
          <div className="rounded-lg bg-[#080E1C] border border-slate-800/80 p-3">
            <div className="text-[11px] text-slate-400">Risk / Trade</div>
            <div className="font-mono font-semibold text-white mt-1 tabular-nums">
              ₹{Number(config.riskPerTradeInr || 0).toLocaleString('en-IN')}
            </div>
          </div>
          <div className="rounded-lg bg-[#080E1C] border border-slate-800/80 p-3">
            <div className="text-[11px] text-slate-400">Daily Max Loss</div>
            <div className="font-mono font-semibold text-rose-300 mt-1 tabular-nums">
              ₹{Number(config.maxDailyLossInr || 0).toLocaleString('en-IN')}
            </div>
          </div>
          <div className="rounded-lg bg-[#080E1C] border border-slate-800/80 p-3">
            <div className="text-[11px] text-slate-400">Min R:R / Lots</div>
            <div className="font-mono font-semibold text-white mt-1 tabular-nums">
              1:{config.riskRewardRatio} · {config.lotQuantity}L ({activeLotSize} qty)
            </div>
          </div>
          <div className="rounded-lg bg-[#080E1C] border border-slate-800/80 p-3">
            <div className="text-[11px] text-slate-400">Profit-Protection TSL</div>
            <div className="font-mono font-semibold text-emerald-400 mt-1">
              {config.trailingStopLossEnabled ? 'ACTIVE' : 'FLOOR LOCK'}
            </div>
          </div>
          <div className="rounded-lg bg-[#080E1C] border border-slate-800/80 p-3">
            <div className="text-[11px] text-slate-400">Live Readiness</div>
            <div className="font-mono text-[11px] mt-1 flex items-center gap-2">
              <span className={liveSafety?.staticIpVerified ? 'text-emerald-400' : 'text-amber-400'}>
                IP:{liveSafety?.staticIpVerified ? 'OK' : 'PEND'}
              </span>
              <span className={liveSafety?.brokerAuthenticated ? 'text-emerald-400' : 'text-slate-400'}>
                API:{liveSafety?.brokerAuthenticated ? 'OK' : 'OFF'}
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* Live BSE SENSEX Scanner, Paper Trading & Backtesting Workbench */}
      <SensexOptionsDashboard onTradeChanged={loadAdminSensex} />

      {/* Immutable SENSEX Order & Execution Audit Log */}
      <section className="rounded-xl bg-[#0D1322] border border-slate-800/80 overflow-hidden">
        <div className="px-5 py-3 border-b border-slate-800/80 flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2">
            <History size={15} strokeWidth={PB_ICON_STROKE} className="text-slate-400" />
            <h3 className="font-display font-semibold text-white">
              SENSEX Order &amp; Risk Audit Log ({auditLogs.length})
            </h3>
          </div>
          <span className="text-[11px] text-slate-500">Server-side immutable log</span>
        </div>

        {auditLogs.length === 0 ? (
          <div className="px-5 py-5 text-xs text-slate-400">No SENSEX audit events recorded yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800/80 text-[11px] text-slate-400">
                <tr>
                  <th className="py-2 px-4 font-medium">Time</th>
                  <th className="py-2 px-3 font-medium">Event</th>
                  <th className="py-2 px-3 font-medium">Mode / Status</th>
                  <th className="py-2 px-3 font-medium">Contract / Order ID</th>
                  <th className="py-2 px-4 font-medium">Detail</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 font-mono">
                {auditLogs.slice(0, 20).map((log) => (
                  <tr key={log.id} className="hover:bg-slate-800/25">
                    <td className="py-2 px-4 text-slate-400 whitespace-nowrap tabular-nums">
                      {log.createdAt.slice(11, 19)}
                    </td>
                    <td className="py-2 px-3 text-slate-200 whitespace-nowrap">{log.eventType}</td>
                    <td className="py-2 px-3 whitespace-nowrap">
                      <span
                        className={
                          log.status === 'OK'
                            ? 'text-emerald-400'
                            : log.status === 'BLOCKED'
                            ? 'text-amber-300'
                            : 'text-rose-400'
                        }
                      >
                        {log.executionMode === 'LIVE' ? 'LIVE' : 'PAPER'} · {log.status}
                      </span>
                    </td>
                    <td className="py-2 px-3 text-slate-300 whitespace-nowrap">
                      {log.tradingsymbol || '—'}
                      {log.orderId ? ` · #${log.orderId}` : ''}
                    </td>
                    <td className="py-2 px-4 font-sans text-[11px] text-slate-400">{log.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
