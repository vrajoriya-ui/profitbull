import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  FlaskConical,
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
  SensexSlMode,
} from '../types/scanner';
import { authFetch, safeJsonResponse } from '../utils/authClient';
import { SensexOptionsDashboard } from './SensexOptionsDashboard';
import { TradingModeBadge } from './TradingModeBadge';
import { ControlledBySettingsBanner } from './admin/ControlledBySettingsBanner';

interface AdminSensexControlsPanelProps {
  onNotify?: (type: 'success' | 'error', text: string) => void;
}

interface SensexDryRunPreview {
  dryRun: true;
  validated: boolean;
  exchange: 'BFO';
  lotSize: number;
  lots: number;
  quantity: number;
  ltp: number;
  bufferPoints: number;
  protectiveLimitPrice: number;
  requestPayload: Record<string, any>;
  simulatedResponse: Record<string, any>;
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
  const [runningDryRun, setRunningDryRun] = useState<boolean>(false);
  const [dryRunResult, setDryRunResult] = useState<SensexDryRunPreview | null>(null);
  const [expandedPayloadId, setExpandedPayloadId] = useState<string | null>(null);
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
      const msg = `SENSEX BFO scalping settings saved (${json.config.slMode === 'ATR_1X' ? '1.0x ATR SL' : `${json.config.fixedSlPoints} pts SL`} · Protective LIMIT +${json.config.limitBufferPoints} pts).`;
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

  const handleDryRunBfoOrder = async () => {
    if (!config) return;
    setRunningDryRun(true);
    setBanner(null);
    try {
      const res = await authFetch('/api/admin/sensex/dry-run-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          side: 'BUY',
          optionType: 'CE',
          lots: config.lotQuantity || 1,
          bufferPoints: config.limitBufferPoints || 1.5,
        }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success || !json?.dryRun) {
        throw new Error(json?.error || 'Dry-run BFO LIMIT simulation failed.');
      }
      setDryRunResult(json.dryRun);
      setBanner({
        type: 'success',
        text: `Dry-run validated BFO LIMIT order for ${json.dryRun.requestPayload.tradingsymbol} @ ₹${Number(json.dryRun.protectiveLimitPrice).toFixed(2)} (no live order sent).`,
      });
    } catch (err: any) {
      setBanner({
        type: 'error',
        text: err?.message || 'Unable to run BFO dry-run diagnostic.',
      });
    } finally {
      setRunningDryRun(false);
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
      <ControlledBySettingsBanner
        moduleName="SENSEX Options (BSE) Scalping"
        moduleEnabled={config.enabled}
        summaryText={`Auto-Execute: ${config.autoTradingEnabled ? 'ON' : 'OFF'} · ${config.slMode === 'ATR_1X' ? '1.0x ATR SL' : `${config.fixedSlPoints ?? 20}pt SL`} · LIMIT ±${Number(config.limitBufferPoints ?? 1.5).toFixed(2)}pt · ${config.scalpingTimeframe || '1m'} TF`}
      />

      {/* Header & Global Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-base font-bold text-white">
            BSE SENSEX Options · Live Monitoring &amp; Emergency Controls
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Read-only monitoring dashboard for BSE BFO scalping. Edit all SENSEX scalping parameters in Settings Console.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleDryRunBfoOrder}
            disabled={runningDryRun}
            className="h-9 px-3 rounded-lg border border-sky-500/40 bg-sky-500/10 hover:bg-sky-500/20 text-xs font-semibold text-sky-300 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <FlaskConical size={13} strokeWidth={PB_ICON_STROKE} />
            <span>{runningDryRun ? 'Simulating...' : 'Dry-Run BFO LIMIT'}</span>
          </button>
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

      {/* Safe Dry-Run BFO LIMIT Order Preview */}
      {dryRunResult && (
        <section className="rounded-xl bg-[#0D1322] border border-sky-500/30 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 font-semibold text-sky-300">
              <CheckCircle2 size={15} strokeWidth={PB_ICON_STROKE} />
              <span>
                Dry-Run BFO Protective LIMIT Order Payload ({dryRunResult.requestPayload.tradingsymbol})
              </span>
            </div>
            <button
              type="button"
              onClick={() => setDryRunResult(null)}
              className="text-slate-400 hover:text-slate-200 text-xs cursor-pointer"
            >
              Dismiss
            </button>
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 text-[11px] font-mono">
            <div className="rounded-lg bg-[#080E1C] border border-slate-800/80 p-3 overflow-x-auto">
              <div className="text-slate-400 font-sans mb-1.5 font-medium">
                SmartAPI Request Payload (exchange: &quot;BFO&quot;, ordertype: &quot;LIMIT&quot;)
              </div>
              <pre className="text-emerald-300 leading-relaxed whitespace-pre-wrap">
                {JSON.stringify(dryRunResult.requestPayload, null, 2)}
              </pre>
            </div>
            <div className="rounded-lg bg-[#080E1C] border border-slate-800/80 p-3 overflow-x-auto">
              <div className="text-slate-400 font-sans mb-1.5 font-medium">
                Simulated SmartAPI Response (Safe Dry-Run — No Live Broker Dispatch)
              </div>
              <pre className="text-sky-300 leading-relaxed whitespace-pre-wrap">
                {JSON.stringify(dryRunResult.simulatedResponse, null, 2)}
              </pre>
            </div>
          </div>
        </section>
      )}

      {/* Centralized Settings Console Summary + BFO Scalping Rules Form */}
      <section className="rounded-xl bg-[#0D1322] border border-slate-800/80 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-800/70">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Sliders size={16} strokeWidth={PB_ICON_STROKE} className="text-orange-400" />
            <span>Active SENSEX BFO Parameters &amp; Scalping Risk Controls</span>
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
              title="Edit global strategy parameters in Settings Console"
              className="h-8 px-3 rounded-lg bg-orange-500/15 hover:bg-orange-500/25 border border-orange-500/40 text-orange-300 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors"
            >
              <Sliders size={13} />
              <span>Settings Console</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
          <div className="rounded-lg bg-[#080E1C] border border-slate-800/80 p-3">
            <div className="text-[11px] text-slate-400">Segment / Routing</div>
            <div className={`font-mono font-semibold mt-1 ${config.enabled ? 'text-emerald-400' : 'text-slate-400'}`}>
              {config.enabled ? 'BFO · ENABLED' : 'BFO · STANDBY'}
            </div>
          </div>
          <div className="rounded-lg bg-[#080E1C] border border-slate-800/80 p-3">
            <div className="text-[11px] text-slate-400">Order Compliance</div>
            <div className="font-mono font-semibold text-sky-300 mt-1 tabular-nums">
              LIMIT (±{Number(config.limitBufferPoints ?? 1.5).toFixed(2)}pt)
            </div>
          </div>
          <div className="rounded-lg bg-[#080E1C] border border-slate-800/80 p-3">
            <div className="text-[11px] text-slate-400">Risk / Max Loss</div>
            <div className="font-mono font-semibold text-rose-300 mt-1 tabular-nums">
              ₹{Number(config.riskPerTradeInr || 0).toLocaleString('en-IN')} / ₹{Number(config.maxDailyLossInr || 0).toLocaleString('en-IN')}
            </div>
          </div>
          <div className="rounded-lg bg-[#080E1C] border border-slate-800/80 p-3">
            <div className="text-[11px] text-slate-400">Active Lot Size</div>
            <div className="font-mono font-semibold text-white mt-1 tabular-nums">
              {config.lotQuantity}L × {activeLotSize} = {config.lotQuantity * activeLotSize} qty
            </div>
          </div>
          <div className="rounded-lg bg-[#080E1C] border border-slate-800/80 p-3">
            <div className="text-[11px] text-slate-400">Monotonic TSL</div>
            <div className="font-mono font-semibold text-emerald-400 mt-1">
              +1R BE · +1.5R EMA9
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

        {/* Read-Only Synced Sensex BFO Scalping Parameters */}
        <div className="pt-3 border-t border-slate-800/70">
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3 text-xs font-mono tabular-nums">
            <div className="rounded-lg bg-[#080E1C] border border-slate-800/80 p-2.5">
              <div className="font-sans text-[11px] text-slate-400">SL Mode</div>
              <div className="text-slate-100 font-semibold mt-0.5">
                {config.slMode === 'ATR_1X' ? '1.0x ATR(14)' : 'Fixed Pts'}
              </div>
            </div>
            <div className="rounded-lg bg-[#080E1C] border border-slate-800/80 p-2.5">
              <div className="font-sans text-[11px] text-slate-400">Fixed SL</div>
              <div className="text-slate-100 font-semibold mt-0.5">
                {Number(config.fixedSlPoints ?? 20).toFixed(1)} pts
              </div>
            </div>
            <div className="rounded-lg bg-[#080E1C] border border-slate-800/80 p-2.5">
              <div className="font-sans text-[11px] text-slate-400">LIMIT Buffer</div>
              <div className="text-slate-100 font-semibold mt-0.5">
                ±{Number(config.limitBufferPoints ?? 1.5).toFixed(2)} pts
              </div>
            </div>
            <div className="rounded-lg bg-[#080E1C] border border-slate-800/80 p-2.5">
              <div className="font-sans text-[11px] text-slate-400">Max Spread</div>
              <div className="text-slate-100 font-semibold mt-0.5">
                {Number(config.maxSpreadPoints ?? 2.5).toFixed(2)} pts
              </div>
            </div>
            <div className="rounded-lg bg-[#080E1C] border border-slate-800/80 p-2.5">
              <div className="font-sans text-[11px] text-slate-400">SL Cooldown</div>
              <div className="text-slate-100 font-semibold mt-0.5">
                {config.postSlCooldownMinutes ?? 7} min
              </div>
            </div>
            <div className="rounded-lg bg-[#080E1C] border border-slate-800/80 p-2.5">
              <div className="font-sans text-[11px] text-slate-400">Scalping TF</div>
              <div className="text-slate-100 font-semibold mt-0.5">
                {config.scalpingTimeframe || '1m'} / 5m
              </div>
            </div>
            <div className="rounded-lg bg-[#080E1C] border border-slate-800/80 p-2.5">
              <div className="font-sans text-[11px] text-slate-400">ADX / Vol×</div>
              <div className="text-slate-100 font-semibold mt-0.5">
                ≥{config.adxMinThreshold ?? 18} / {Number(config.volumeMultiplierMin ?? 1.2).toFixed(1)}x
              </div>
            </div>
            <div className="rounded-lg bg-[#080E1C] border border-slate-800/80 p-2.5">
              <div className="font-sans text-[11px] text-slate-400">Partial Exit</div>
              <div className="text-slate-100 font-semibold mt-0.5">
                {config.partialExitEnabled ?? true ? '50% @1:1.5R' : 'Disabled'}
              </div>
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
              SENSEX BFO Order, Reason Tag &amp; SmartAPI Rejection Log ({auditLogs.length})
            </h3>
          </div>
          <span className="text-[11px] text-slate-500">
            Includes full BFO payload &amp; SmartAPI errorcode on skips/rejections
          </span>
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
                  <th className="py-2 px-3 font-medium">Reason Tag / Code</th>
                  <th className="py-2 px-3 font-medium">Mode / Status</th>
                  <th className="py-2 px-3 font-medium">Contract / Order ID</th>
                  <th className="py-2 px-4 font-medium">Detail &amp; Payload</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 font-mono">
                {auditLogs.slice(0, 25).map((log) => {
                  const hasPayload = Boolean(log.requestPayloadJson);
                  const isExpanded = expandedPayloadId === log.id;
                  return (
                    <tr key={log.id} className="hover:bg-slate-800/25 align-top">
                      <td className="py-2 px-4 text-slate-400 whitespace-nowrap tabular-nums">
                        {log.createdAt.slice(11, 19)}
                      </td>
                      <td className="py-2 px-3 text-slate-200 whitespace-nowrap">{log.eventType}</td>
                      <td className="py-2 px-3 whitespace-nowrap">
                        {log.reasonTag ? (
                          <span
                            className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                              log.reasonTag.startsWith('API_REJECTED') ||
                              log.reasonTag === 'TOKEN_MISSING_OR_EXPIRED'
                                ? 'bg-rose-500/15 text-rose-300 border border-rose-500/30'
                                : log.reasonTag.startsWith('SKIPPED_')
                                ? 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                                : 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                            }`}
                          >
                            {log.reasonTag}
                          </span>
                        ) : (
                          <span className="text-slate-600">—</span>
                        )}
                        {log.errorCode && (
                          <div className="text-[10px] text-rose-400 mt-0.5">Code: {log.errorCode}</div>
                        )}
                      </td>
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
                      <td className="py-2 px-4 font-sans text-[11px] text-slate-400 max-w-md">
                        <div>{log.detail}</div>
                        {hasPayload && (
                          <div className="mt-1">
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedPayloadId(isExpanded ? null : log.id)
                              }
                              className="text-[10px] font-mono text-sky-400 hover:text-sky-300 underline cursor-pointer"
                            >
                              {isExpanded ? 'Hide SmartAPI Payload' : 'View SmartAPI Payload'}
                            </button>
                            {isExpanded && (
                              <pre className="mt-1 p-2 rounded bg-[#080E1C] border border-slate-800 text-[10px] font-mono text-slate-300 overflow-x-auto whitespace-pre-wrap">
                                {log.requestPayloadJson}
                              </pre>
                            )}
                          </div>
                        )}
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

