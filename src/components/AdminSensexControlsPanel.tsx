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
  const [explicitLiveAuth, setExplicitLiveAuth] = useState<boolean>(false);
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
      setExplicitLiveAuth(Boolean(json.config?.liveModeAuthorized));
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
      const res = await authFetch('/api/admin/sensex/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...config,
          explicitLiveAuthorization: explicitLiveAuth,
        }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Failed to save SENSEX Options settings.');
      }
      setConfig(json.config);
      setDashboard(json.dashboard);
      setAuditLogs(Array.isArray(json.auditLogs) ? json.auditLogs : []);
      const msg = `SENSEX Options settings saved (${json.config.executionMode === 'LIVE' ? 'LIVE BFO' : 'PAPER TRADING'} · ${json.config.directionMode} · ${json.config.strikePreference}).`;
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

      {/* Main Configuration Form */}
      <form
        onSubmit={handleSave}
        className="rounded-xl bg-[#0D1322] border border-slate-800/80 p-5 space-y-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-800/70">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Sliders size={16} strokeWidth={PB_ICON_STROKE} className="text-orange-400" />
            <span>Strategy, Risk &amp; Execution Parameters</span>
          </div>
          <div className="flex flex-wrap items-center gap-4 text-xs">
            <label className="inline-flex items-center gap-2 cursor-pointer text-slate-200 font-medium">
              <input
                type="checkbox"
                checked={config.enabled}
                onChange={(e) => setConfig({ ...config, enabled: e.target.checked })}
                className="accent-emerald-500 w-4 h-4"
              />
              <span>Enable SENSEX Trading</span>
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer text-slate-200 font-medium">
              <input
                type="checkbox"
                checked={config.autoTradingEnabled}
                onChange={(e) => setConfig({ ...config, autoTradingEnabled: e.target.checked })}
                className="accent-orange-500 w-4 h-4"
              />
              <span>Enable Auto Trading</span>
            </label>
          </div>
        </div>

        {/* Row 1: Direction, Strike, Order Type, Expiry */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
          <div>
            <label className="block text-[11px] text-slate-400 mb-1.5">Option Direction</label>
            <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-[#070B14] border border-slate-800">
              {(
                [
                  { id: 'BOTH', label: 'Both' },
                  { id: 'CE_ONLY', label: 'CE Only' },
                  { id: 'PE_ONLY', label: 'PE Only' },
                ] as Array<{ id: SensexOptionDirectionMode; label: string }>
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setConfig({ ...config, directionMode: opt.id })}
                  className={`py-1.5 rounded-md font-medium cursor-pointer transition-colors ${
                    config.directionMode === opt.id
                      ? 'bg-orange-500 text-slate-950 font-semibold'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-[11px] text-slate-400 mb-1.5">Strike Selection</label>
            <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-[#070B14] border border-slate-800">
              {(['ATM', 'ITM', 'OTM'] as SensexStrikePreference[]).map((pref) => (
                <button
                  key={pref}
                  type="button"
                  onClick={() => setConfig({ ...config, strikePreference: pref })}
                  className={`py-1.5 rounded-md font-medium cursor-pointer transition-colors ${
                    config.strikePreference === pref
                      ? 'bg-slate-800 text-white font-semibold'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {pref}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-[11px] text-slate-400 mb-1.5">Order Type</label>
            <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[#070B14] border border-slate-800">
              {(['MARKET', 'LIMIT'] as SensexOrderType[]).map((ot) => (
                <button
                  key={ot}
                  type="button"
                  onClick={() => setConfig({ ...config, orderType: ot })}
                  className={`py-1.5 rounded-md font-medium cursor-pointer transition-colors ${
                    config.orderType === ot
                      ? 'bg-slate-800 text-white font-semibold'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {ot}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-[11px] text-slate-400 mb-1.5">Preferred Expiry</label>
            <select
              value={config.preferredExpiryKind}
              onChange={(e) =>
                setConfig({
                  ...config,
                  preferredExpiryKind: e.target.value as SensexAdminConfig['preferredExpiryKind'],
                })
              }
              className="w-full h-9 px-3 rounded-lg bg-[#070B14] border border-slate-800 text-slate-100 focus:outline-none focus:border-orange-500"
            >
              <option value="NEAREST">Nearest Available</option>
              <option value="WEEKLY">Weekly Expiry</option>
              <option value="MONTHLY">Monthly Expiry</option>
            </select>
          </div>
        </div>

        {/* Row 2: Lots, Risk, RR, SL, Target */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4 text-xs font-mono tabular-nums">
          <div>
            <label className="block font-sans text-[11px] text-slate-400 mb-1">
              Lot Quantity (1 lot = {activeLotSize})
            </label>
            <input
              type="number"
              min={1}
              max={50}
              value={config.lotQuantity}
              onChange={(e) => setConfig({ ...config, lotQuantity: Number(e.target.value) || 1 })}
              className="w-full h-9 px-3 rounded-lg bg-[#070B14] border border-slate-800 text-white focus:outline-none focus:border-orange-500"
            />
          </div>

          <div>
            <label className="block font-sans text-[11px] text-slate-400 mb-1">
              Risk Per Trade (₹)
            </label>
            <input
              type="number"
              min={250}
              max={100000}
              step={100}
              value={config.riskPerTradeInr}
              onChange={(e) =>
                setConfig({ ...config, riskPerTradeInr: Number(e.target.value) || 1000 })
              }
              className="w-full h-9 px-3 rounded-lg bg-[#070B14] border border-slate-800 text-white focus:outline-none focus:border-orange-500"
            />
          </div>

          <div>
            <label className="block font-sans text-[11px] text-slate-400 mb-1">
              Risk : Reward (1 : X)
            </label>
            <input
              type="number"
              min={1}
              max={5}
              step={0.5}
              value={config.riskRewardRatio}
              onChange={(e) => {
                const rr = Number(e.target.value) || 2;
                setConfig({
                  ...config,
                  riskRewardRatio: rr,
                  targetPct: Number((config.stopLossPct * rr).toFixed(1)),
                });
              }}
              className="w-full h-9 px-3 rounded-lg bg-[#070B14] border border-slate-800 text-white focus:outline-none focus:border-orange-500"
            />
          </div>

          <div>
            <label className="block font-sans text-[11px] text-slate-400 mb-1">Stop-Loss (%)</label>
            <input
              type="number"
              min={5}
              max={50}
              step={1}
              value={config.stopLossPct}
              onChange={(e) => {
                const sl = Number(e.target.value) || 15;
                setConfig({
                  ...config,
                  stopLossPct: sl,
                  targetPct: Number((sl * config.riskRewardRatio).toFixed(1)),
                });
              }}
              className="w-full h-9 px-3 rounded-lg bg-[#070B14] border border-slate-800 text-white focus:outline-none focus:border-orange-500"
            />
          </div>

          <div>
            <label className="block font-sans text-[11px] text-slate-400 mb-1">Target (%)</label>
            <input
              type="number"
              min={10}
              max={150}
              step={1}
              value={config.targetPct}
              onChange={(e) => setConfig({ ...config, targetPct: Number(e.target.value) || 30 })}
              className="w-full h-9 px-3 rounded-lg bg-[#070B14] border border-slate-800 text-white focus:outline-none focus:border-orange-500"
            />
          </div>
        </div>

        {/* Row 3: Daily Limits & Trading Time Window */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4 text-xs font-mono tabular-nums">
          <div>
            <label className="block font-sans text-[11px] text-slate-400 mb-1">
              Max Daily Loss (₹)
            </label>
            <input
              type="number"
              min={500}
              max={500000}
              step={500}
              value={config.maxDailyLossInr}
              onChange={(e) =>
                setConfig({ ...config, maxDailyLossInr: Number(e.target.value) || 3000 })
              }
              className="w-full h-9 px-3 rounded-lg bg-[#070B14] border border-slate-800 text-white focus:outline-none focus:border-orange-500"
            />
          </div>

          <div>
            <label className="block font-sans text-[11px] text-slate-400 mb-1">
              Max Daily Trades
            </label>
            <input
              type="number"
              min={1}
              max={20}
              value={config.maxDailyTrades}
              onChange={(e) =>
                setConfig({ ...config, maxDailyTrades: Number(e.target.value) || 3 })
              }
              className="w-full h-9 px-3 rounded-lg bg-[#070B14] border border-slate-800 text-white focus:outline-none focus:border-orange-500"
            />
          </div>

          <div>
            <label className="block font-sans text-[11px] text-slate-400 mb-1">
              Max Open Positions
            </label>
            <input
              type="number"
              min={1}
              max={10}
              value={config.maxOpenPositions}
              onChange={(e) =>
                setConfig({ ...config, maxOpenPositions: Number(e.target.value) || 2 })
              }
              className="w-full h-9 px-3 rounded-lg bg-[#070B14] border border-slate-800 text-white focus:outline-none focus:border-orange-500"
            />
          </div>

          <div>
            <label className="block font-sans text-[11px] text-slate-400 mb-1">Start (IST)</label>
            <input
              type="time"
              value={config.tradingStartTime}
              onChange={(e) => setConfig({ ...config, tradingStartTime: e.target.value })}
              className="w-full h-9 px-3 rounded-lg bg-[#070B14] border border-slate-800 text-white focus:outline-none focus:border-orange-500"
            />
          </div>

          <div>
            <label className="block font-sans text-[11px] text-slate-400 mb-1">End (IST)</label>
            <input
              type="time"
              value={config.tradingEndTime}
              onChange={(e) => setConfig({ ...config, tradingEndTime: e.target.value })}
              className="w-full h-9 px-3 rounded-lg bg-[#070B14] border border-slate-800 text-white focus:outline-none focus:border-orange-500"
            />
          </div>

          <div>
            <label className="block font-sans text-[11px] text-slate-400 mb-1">
              Square-Off (IST)
            </label>
            <input
              type="time"
              value={config.mandatorySquareOffTime}
              onChange={(e) => setConfig({ ...config, mandatorySquareOffTime: e.target.value })}
              className="w-full h-9 px-3 rounded-lg bg-[#070B14] border border-slate-800 text-white focus:outline-none focus:border-orange-500"
            />
          </div>
        </div>

        {/* Trailing SL & Execution Mode Gate */}
        <div className="pt-4 border-t border-slate-800/70 grid grid-cols-1 lg:grid-cols-2 gap-5 text-xs">
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-4">
              <label className="inline-flex items-center gap-2 cursor-pointer text-slate-200 font-medium">
                <input
                  type="checkbox"
                  checked={config.trailingStopLossEnabled}
                  onChange={(e) =>
                    setConfig({ ...config, trailingStopLossEnabled: e.target.checked })
                  }
                  className="accent-emerald-500 w-4 h-4"
                />
                <span>Trailing Stop-Loss Automation</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer text-slate-200 font-medium">
                <input
                  type="checkbox"
                  checked={config.useRiskBasedLots}
                  onChange={(e) => setConfig({ ...config, useRiskBasedLots: e.target.checked })}
                  className="accent-orange-500 w-4 h-4"
                />
                <span>Auto-size lots from Risk per Trade</span>
              </label>
            </div>
            <div className="grid grid-cols-3 gap-3 font-mono tabular-nums">
              <div>
                <label className="block font-sans text-[11px] text-slate-400 mb-1">Min Volume</label>
                <input
                  type="number"
                  min={100}
                  step={500}
                  value={config.minVolume}
                  onChange={(e) => setConfig({ ...config, minVolume: Number(e.target.value) || 2500 })}
                  className="w-full h-8 px-2.5 rounded-lg bg-[#070B14] border border-slate-800 text-white"
                />
              </div>
              <div>
                <label className="block font-sans text-[11px] text-slate-400 mb-1">Min OI</label>
                <input
                  type="number"
                  min={100}
                  step={500}
                  value={config.minOpenInterest}
                  onChange={(e) =>
                    setConfig({ ...config, minOpenInterest: Number(e.target.value) || 1500 })
                  }
                  className="w-full h-8 px-2.5 rounded-lg bg-[#070B14] border border-slate-800 text-white"
                />
              </div>
              <div>
                <label className="block font-sans text-[11px] text-slate-400 mb-1">Max Spread %</label>
                <input
                  type="number"
                  min={0.1}
                  max={10}
                  step={0.1}
                  value={config.maxSpreadPct}
                  onChange={(e) =>
                    setConfig({ ...config, maxSpreadPct: Number(e.target.value) || 1.5 })
                  }
                  className="w-full h-8 px-2.5 rounded-lg bg-[#070B14] border border-slate-800 text-white"
                />
              </div>
            </div>
          </div>

          {/* Paper Trading First -> LIVE Authorization Gate */}
          <div className="space-y-3 border-t lg:border-t-0 lg:border-l border-slate-800/70 pt-4 lg:pt-0 lg:pl-5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-white inline-flex items-center gap-1.5">
                {config.executionMode === 'LIVE' ? (
                  <ShieldCheck size={15} className="text-emerald-400" />
                ) : (
                  <ShieldAlert size={15} className="text-amber-400" />
                )}
                <span>Execution Mode Gate</span>
              </span>
              <div className="inline-flex p-0.5 rounded-lg bg-[#070B14] border border-slate-800">
                <button
                  type="button"
                  onClick={() => setConfig({ ...config, executionMode: 'PAPER_TRADING' })}
                  className={`px-3 py-1 rounded-md font-medium cursor-pointer ${
                    config.executionMode === 'PAPER_TRADING'
                      ? 'bg-amber-400 text-slate-950 font-semibold'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Paper Trading
                </button>
                <button
                  type="button"
                  onClick={() => setConfig({ ...config, executionMode: 'LIVE' })}
                  className={`px-3 py-1 rounded-md font-medium cursor-pointer ${
                    config.executionMode === 'LIVE'
                      ? 'bg-emerald-500 text-slate-950 font-semibold'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Live BFO
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px]">
              <span className={liveSafety?.paperValidationPassed ? 'text-emerald-400' : 'text-amber-300'}>
                <CheckCircle2 size={12} className="inline mr-1" />
                Paper Validation: {liveSafety?.paperValidationPassed ? 'Passed' : 'Required First'}
              </span>
              <span className={liveSafety?.staticIpVerified ? 'text-emerald-400' : 'text-rose-400'}>
                Static IP: {liveSafety?.staticIpVerified ? 'Verified' : 'Blocked'}
              </span>
              <span className={liveSafety?.brokerAuthenticated ? 'text-emerald-400' : 'text-slate-400'}>
                Broker API: {liveSafety?.brokerAuthenticated ? 'Connected' : 'Disconnected'}
              </span>
            </div>

            <label className="inline-flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={explicitLiveAuth}
                onChange={(e) => setExplicitLiveAuth(e.target.checked)}
                className="accent-emerald-500 w-3.5 h-3.5"
              />
              <span>Explicit Admin Authorization to permit LIVE Angel One BFO SENSEX orders</span>
            </label>
          </div>
        </div>

        <div className="pt-3 border-t border-slate-800/70 flex items-center justify-between gap-3">
          <span className="text-[11px] text-slate-500">
            Last updated by {config.updatedBy} · No overnight positions permitted
          </span>
          <button
            type="submit"
            disabled={saving}
            className="h-9 px-4 rounded-lg bg-orange-500 hover:bg-orange-400 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Save size={14} strokeWidth={2} />
            <span>{saving ? 'Saving...' : 'Save SENSEX Settings'}</span>
          </button>
        </div>
      </form>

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
