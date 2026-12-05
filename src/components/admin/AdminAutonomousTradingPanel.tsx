import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertOctagon,
  CheckCircle2,
  Cloud,
  Cpu,
  Pause,
  Play,
  Power,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  XCircle,
} from 'lucide-react';
import type { AutonomousTradingDaemonStatus } from '../../types/scanner';
import { authFetch, safeJsonResponse } from '../../utils/authClient';
import { ConfirmDialogState, formatDateTimeShort, formatInrCompact } from './AdminConsoleShared';

interface AdminAutonomousTradingPanelProps {
  onNotify: (type: 'success' | 'error', text: string) => void;
  onConfirm: (dialog: ConfirmDialogState) => void;
}

function formatUptime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m ${rem}s`;
  return `${rem}s`;
}

export const AdminAutonomousTradingPanel: React.FC<AdminAutonomousTradingPanelProps> = ({
  onNotify,
  onConfirm,
}) => {
  const [status, setStatus] = useState<AutonomousTradingDaemonStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [squareOffOnEmergency, setSquareOffOnEmergency] = useState(true);
  const [emergencyReason, setEmergencyReason] = useState('');

  const fetchStatus = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await authFetch('/api/admin/autonomous-trading/status');
      const data = await safeJsonResponse(res);
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || 'Failed to load 24/7 autonomous trading status.');
      }
      setStatus(data.status as AutonomousTradingDaemonStatus);
    } catch (err: any) {
      if (!silent) {
        onNotify('error', err?.message || 'Unable to load 24/7 Auto Trading daemon status.');
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    void fetchStatus(false);
    const id = setInterval(() => {
      void fetchStatus(true);
    }, 10_000);
    return () => clearInterval(id);
  }, [fetchStatus]);

  const sendControl = useCallback(
    async (
      action: string,
      payload: Record<string, unknown> = {},
      successMessage?: string
    ) => {
      setBusyAction(action);
      try {
        const res = await authFetch('/api/admin/autonomous-trading/control', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action, ...payload }),
        });
        const data = await safeJsonResponse(res);
        if (!res.ok || !data?.success) {
          throw new Error(data?.error || `Control action ${action} failed.`);
        }
        setStatus(data.status as AutonomousTradingDaemonStatus);
        onNotify('success', successMessage || `Autonomous Auto Trading action "${action}" completed.`);
      } catch (err: any) {
        onNotify('error', err?.message || `Action ${action} failed.`);
      } finally {
        setBusyAction(null);
      }
    },
    [onNotify]
  );

  const handleEmergencyStopClick = () => {
    onConfirm({
      title: 'Confirm Emergency STOP ALL TRADING',
      message: squareOffOnEmergency
        ? 'This immediately halts the 24/7 backend Auto Trading daemon, disables F&O, SENSEX, and High Volume Options auto-execution, cancels pending broker orders, and squares off ALL currently open positions across accounts.'
        : 'This immediately halts the 24/7 backend Auto Trading daemon and blocks all new entries across F&O, SENSEX, and High Volume Options. Existing open positions will NOT be squared off automatically.',
      confirmLabel: 'Activate STOP ALL TRADING',
      tone: 'danger',
      onConfirm: async () => {
        await sendControl(
          'EMERGENCY_STOP_ALL',
          {
            reason: emergencyReason.trim() || 'Admin triggered Emergency STOP ALL TRADING',
            squareOffOpenPositions: squareOffOnEmergency,
          },
          'Emergency STOP ALL TRADING activated. All autonomous trading is now halted.'
        );
        setEmergencyReason('');
      },
    });
  };

  const handleSwitchMode = (targetMode: 'PAPER_TRADING' | 'LIVE') => {
    if (targetMode === 'LIVE') {
      onConfirm({
        title: 'Switch 24/7 Backend Engine to LIVE Auto Trading?',
        message:
          'When enabled in LIVE mode, the backend server will automatically place real Angel One SmartAPI orders during market hours even when Admin and all Subscribers are logged out. Static Outbound IP, SmartAPI Auth, and Paper Verification must all pass.',
        confirmLabel: 'Enable LIVE Auto Trading',
        tone: 'warning',
        onConfirm: async () => {
          await sendControl(
            'SET_MODE',
            { mode: 'LIVE' },
            '24/7 Autonomous Backend switched to LIVE Auto Trading mode.'
          );
        },
      });
      return;
    }
    void sendControl(
      'SET_MODE',
      { mode: 'PAPER_TRADING' },
      '24/7 Autonomous Backend switched to safe PAPER TRADING mode.'
    );
  };

  if (loading && !status) {
    return (
      <div className="flex items-center justify-center gap-2 py-16 text-xs text-slate-400">
        <RefreshCw size={15} className="animate-spin text-emerald-400" />
        <span>Loading 24/7 Autonomous Backend Auto Trading status...</span>
      </div>
    );
  }

  if (!status) {
    return (
      <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-5 text-xs text-rose-200 flex items-center justify-between">
        <span>Unable to load 24/7 Autonomous Auto Trading daemon status.</span>
        <button
          type="button"
          onClick={() => void fetchStatus(false)}
          className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-white font-semibold cursor-pointer"
        >
          Retry
        </button>
      </div>
    );
  }

  const stateTone =
    status.state === 'RUNNING'
      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
      : status.state === 'PAUSED'
      ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
      : status.state === 'EMERGENCY_STOPPED' || status.state === 'SAFETY_HALTED'
      ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
      : 'bg-slate-800 text-slate-300 border-slate-700';

  const totalOpenPositions =
    status.engines.foOpenPositions +
    status.engines.sensexOpenPositions +
    status.engines.highVolumeOpenPositions;

  return (
    <div className="space-y-5 pb-fade-in">
      {/* Header Bar */}
      <div className="rounded-2xl border border-slate-800/90 bg-[#0B1221] p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-lg font-bold text-white tracking-tight">
              24/7 Backend Auto Trading Engine
            </h2>
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md border text-[11px] font-bold font-mono ${stateTone}`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  status.state === 'RUNNING'
                    ? 'bg-emerald-400 animate-pulse'
                    : status.state === 'PAUSED'
                    ? 'bg-amber-400'
                    : 'bg-rose-400'
                }`}
              />
              {status.state.replace('_', ' ')}
            </span>
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md border border-sky-500/30 bg-sky-500/10 text-sky-300 text-[11px] font-semibold">
              <Cpu size={12} />
              Login-Independent Backend
            </span>
          </div>
          <p className="text-xs text-slate-400 max-w-3xl">
            Runs continuously on the Google Cloud backend across NIFTY, BANK NIFTY, SENSEX, and F&amp;O
            stock options. Logging out of Admin or Subscriber dashboards—or closing the website or mobile
            app—never stops or pauses automated scanning, order execution, target booking, or trailing SL
            management.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <span className="text-[11px] font-mono text-slate-400 bg-[#0F182B] border border-slate-800 px-3 py-1.5 rounded-lg">
            {status.istTime} · {status.isMarketHours ? 'MARKET OPEN' : 'STANDBY HOURS'}
          </span>
          <button
            type="button"
            onClick={() => void fetchStatus(false)}
            disabled={busyAction !== null}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-[#0F182B] hover:bg-slate-800 text-xs font-semibold text-slate-200 cursor-pointer disabled:opacity-50 transition-colors"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
            Refresh
          </button>
        </div>
      </div>

      {/* Emergency Stop Active Banner */}
      {status.emergencyStopActive && (
        <div className="rounded-2xl border border-rose-500/40 bg-rose-500/10 p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-start gap-3">
            <AlertOctagon size={18} className="text-rose-400 shrink-0 mt-0.5" />
            <div className="text-xs">
              <p className="font-bold text-rose-200">
                EMERGENCY STOP ALL TRADING IS ACTIVE
              </p>
              <p className="text-rose-300/90 mt-0.5">
                Triggered by <span className="font-mono">{status.emergencyStoppedBy || 'Admin'}</span> at{' '}
                <span className="font-mono">{formatDateTimeShort(status.emergencyStoppedAt)}</span>
                {status.emergencyStopReason ? ` — ${status.emergencyStopReason}` : ''}. All autonomous
                order placement is blocked until cleared.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() =>
              void sendControl(
                'CLEAR_EMERGENCY_STOP',
                {},
                'Emergency Stop cleared. Daemon is now PAUSED until you click Resume.'
              )
            }
            className="px-3.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 border border-rose-400/40 text-xs font-semibold text-white cursor-pointer shrink-0 disabled:opacity-50 transition-colors"
          >
            {busyAction === 'CLEAR_EMERGENCY_STOP' ? 'Clearing...' : 'Clear Emergency Stop'}
          </button>
        </div>
      )}

      {/* Safety Blocked Banner */}
      {!status.emergencyStopActive && status.safetyBlockedReason && (
        <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs text-amber-200 flex items-start gap-2.5">
          <ShieldAlert size={16} className="text-amber-400 shrink-0 mt-0.5" />
          <div>
            <span className="font-bold">Live Order Placement Fail-Closed Halt: </span>
            <span>{status.safetyBlockedReason}</span>
          </div>
        </div>
      )}

      {/* 4 Core KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
        <div className="rounded-xl border border-slate-800/90 bg-[#0B1221] p-4">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Active Dashboard Logins
          </p>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="text-2xl font-bold font-mono tabular-nums text-white">
              {status.activeDashboardSessionsCount}
            </span>
            <span className="text-[11px] font-semibold text-emerald-400">
              Runs even at 0 logins
            </span>
          </div>
          <p className="mt-1.5 text-[11px] text-slate-400">
            Admin &amp; Subscriber sessions control UI access only.
          </p>
        </div>

        <div className="rounded-xl border border-slate-800/90 bg-[#0B1221] p-4">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Backend Cycles &amp; Uptime
          </p>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="text-2xl font-bold font-mono tabular-nums text-white">
              {status.totalCycles.toLocaleString('en-IN')}
            </span>
            <span className="text-[11px] font-mono text-slate-300">
              Up {formatUptime(status.uptimeSeconds)}
            </span>
          </div>
          <p className="mt-1.5 text-[11px] text-slate-400 font-mono">
            Last scan: {formatDateTimeShort(status.lastScanAt)}
          </p>
        </div>

        <div className="rounded-xl border border-slate-800/90 bg-[#0B1221] p-4">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Managed Open Positions
          </p>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="text-2xl font-bold font-mono tabular-nums text-white">
              {totalOpenPositions}
            </span>
            <span className="text-[11px] font-mono text-emerald-400">
              Target {formatInrCompact(status.engines.foDailyProfitTargetInr)}/day
            </span>
          </div>
          <p className="mt-1.5 text-[11px] text-slate-400 font-mono">
            F&amp;O: {status.engines.foOpenPositions} · SENSEX: {status.engines.sensexOpenPositions} ·
            HighVol: {status.engines.highVolumeOpenPositions}
          </p>
        </div>

        <div className="rounded-xl border border-slate-800/90 bg-[#0B1221] p-4">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Execution Mode &amp; Paper Check
          </p>
          <div className="mt-2 flex items-baseline justify-between">
            <span
              className={`text-lg font-bold font-mono ${
                status.executionMode === 'LIVE' ? 'text-emerald-400' : 'text-sky-400'
              }`}
            >
              {status.executionMode === 'LIVE' ? 'LIVE AUTO' : 'PAPER TRADING'}
            </span>
            <span
              className={`text-[11px] font-semibold ${
                status.paperVerified ? 'text-emerald-400' : 'text-amber-400'
              }`}
            >
              {status.paperVerified
                ? `${status.paperVerifiedCycles} verified`
                : 'Unverified'}
            </span>
          </div>
          <p className="mt-1.5 text-[11px] text-slate-400">
            {status.paperVerified
              ? `Verified ${formatDateTimeShort(status.paperVerifiedAt)}`
              : 'Test in Paper Trading before enabling LIVE.'}
          </p>
        </div>
      </div>

      {/* Remote Admin Control Deck + Emergency Stop */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        <div className="xl:col-span-7 rounded-2xl border border-slate-800/90 bg-[#0B1221] p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-white">Remote Auto Trading Controls</h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Enable, disable, pause, resume, switch Paper/Live mode, or trigger immediate reconciliation.
              </p>
            </div>
            <span className="text-[11px] font-mono text-slate-400">
              Scan every {status.scanIntervalSec}s
            </span>
          </div>

          <div className="flex flex-wrap gap-2.5">
            {!status.enabled ? (
              <button
                type="button"
                disabled={busyAction !== null || status.emergencyStopActive}
                onClick={() =>
                  void sendControl('ENABLE', {}, '24/7 Backend Auto Trading enabled.')
                }
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-45 transition-colors"
              >
                <Power size={14} />
                {busyAction === 'ENABLE' ? 'Enabling...' : 'Enable 24/7 Auto Trading'}
              </button>
            ) : (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() =>
                  void sendControl('DISABLE', {}, '24/7 Backend Auto Trading disabled.')
                }
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-700 bg-[#0F182B] hover:bg-slate-800 text-xs font-semibold text-slate-200 cursor-pointer disabled:opacity-45 transition-colors"
              >
                <Power size={14} />
                {busyAction === 'DISABLE' ? 'Disabling...' : 'Disable Engine'}
              </button>
            )}

            {status.enabled && !status.paused ? (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() =>
                  void sendControl(
                    'PAUSE',
                    {},
                    'Autonomous entries paused. Open positions remain monitored.'
                  )
                }
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-xs font-semibold text-amber-200 cursor-pointer disabled:opacity-45 transition-colors"
              >
                <Pause size={14} />
                {busyAction === 'PAUSE' ? 'Pausing...' : 'Pause Trading'}
              </button>
            ) : (
              <button
                type="button"
                disabled={busyAction !== null || status.emergencyStopActive}
                onClick={() =>
                  void sendControl('RESUME', {}, '24/7 Backend Auto Trading resumed.')
                }
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-xs font-semibold text-emerald-200 cursor-pointer disabled:opacity-45 transition-colors"
              >
                <Play size={14} />
                {busyAction === 'RESUME' ? 'Resuming...' : 'Resume Trading'}
              </button>
            )}

            <button
              type="button"
              disabled={busyAction !== null || status.emergencyStopActive}
              onClick={() =>
                void sendControl(
                  'RUN_PAPER_TEST',
                  {},
                  'Autonomous Paper Trading verification cycle completed.'
                )
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/35 text-xs font-semibold text-sky-200 cursor-pointer disabled:opacity-45 transition-colors"
            >
              <Activity size={14} />
              {busyAction === 'RUN_PAPER_TEST' ? 'Testing...' : 'Run Paper Verification Cycle'}
            </button>

            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() =>
                void sendControl(
                  'RECONCILE_NOW',
                  {},
                  'Position reconciliation & SmartAPI connectivity recovery completed.'
                )
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-700 bg-[#0F182B] hover:bg-slate-800 text-xs font-semibold text-slate-200 cursor-pointer disabled:opacity-45 transition-colors"
            >
              <RotateCcw size={14} />
              {busyAction === 'RECONCILE_NOW' ? 'Reconciling...' : 'Reconcile & Recover Now'}
            </button>
          </div>

          {/* Paper Trading vs LIVE Auto Trading Selector */}
          <div className="pt-3 border-t border-slate-800/80 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <p className="text-xs font-semibold text-white">Autonomous Execution Mode</p>
              <p className="text-[11px] text-slate-400">
                Always verify with PAPER TRADING before activating LIVE Auto Trading.
              </p>
            </div>
            <div className="inline-flex rounded-lg border border-slate-800 bg-[#080E1C] p-1 gap-1 shrink-0">
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => handleSwitchMode('PAPER_TRADING')}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer transition-colors ${
                  status.executionMode === 'PAPER_TRADING'
                    ? 'bg-sky-600 text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                Paper Trading
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => handleSwitchMode('LIVE')}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer transition-colors ${
                  status.executionMode === 'LIVE'
                    ? 'bg-emerald-600 text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                Live Auto Trading
              </button>
            </div>
          </div>

          {status.lastCycleSummary && (
            <div className="rounded-lg border border-slate-800 bg-[#080E1C] px-3.5 py-2.5 text-[11px] font-mono text-slate-300">
              {status.lastCycleSummary}
            </div>
          )}
        </div>

        {/* Emergency STOP ALL TRADING Control */}
        <div className="xl:col-span-5 rounded-2xl border border-rose-500/35 bg-[#140B14] p-5 flex flex-col justify-between gap-4">
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-rose-300">
              <AlertOctagon size={18} className="text-rose-400" />
              <h3 className="text-sm font-bold text-white">Emergency STOP ALL TRADING</h3>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Immediately halts the 24/7 backend engine across F&amp;O, SENSEX Options, and High Volume
              Options, blocks new order placement, and optionally squares off all open positions.
            </p>
          </div>

          <div className="space-y-3">
            <input
              type="text"
              value={emergencyReason}
              onChange={(e) => setEmergencyReason(e.target.value)}
              placeholder="Optional reason (e.g., High volatility event)"
              maxLength={200}
              className="w-full rounded-lg border border-rose-500/30 bg-[#0B1221] px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-rose-400"
            />
            <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={squareOffOnEmergency}
                onChange={(e) => setSquareOffOnEmergency(e.target.checked)}
                className="rounded border-slate-600 bg-slate-900 accent-rose-500"
              />
              Square off all open positions &amp; cancel pending broker orders
            </label>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={handleEmergencyStopClick}
              className="w-full min-h-[42px] rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold tracking-wide uppercase flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 transition-colors shadow-lg shadow-rose-950/60"
            >
              <AlertOctagon size={15} />
              {busyAction === 'EMERGENCY_STOP_ALL'
                ? 'Activating Emergency Stop...'
                : 'EMERGENCY STOP ALL TRADING'}
            </button>
          </div>
        </div>
      </div>

      {/* Safety Gates + Cloud Run Readiness + Connected Engines */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        {/* Pre-Flight Safety Gates */}
        <div className="xl:col-span-7 rounded-2xl border border-slate-800/90 bg-[#0B1221] p-5 space-y-3.5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <ShieldCheck size={16} className="text-emerald-400" />
              Pre-Flight Security &amp; Safety Checks
            </h3>
            <span className="text-[11px] text-slate-400">Fail-closed on LIVE orders</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {status.safetyGates.map((gate) => (
              <div
                key={gate.key}
                className={`rounded-xl border p-3 text-xs ${
                  gate.passed
                    ? 'border-emerald-500/25 bg-emerald-500/5'
                    : 'border-amber-500/30 bg-amber-500/5'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-white">{gate.label}</span>
                  {gate.passed ? (
                    <CheckCircle2 size={14} className="text-emerald-400 shrink-0" />
                  ) : (
                    <XCircle size={14} className="text-amber-400 shrink-0" />
                  )}
                </div>
                <p className="mt-1 text-[11px] text-slate-400 leading-relaxed">{gate.detail}</p>
              </div>
            ))}
          </div>
        </div>

        {/* Cloud Run 24/7 Architecture + Per-Engine Summary */}
        <div className="xl:col-span-5 space-y-4">
          <div className="rounded-2xl border border-slate-800/90 bg-[#0B1221] p-5 space-y-3">
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <Cloud size={16} className="text-sky-400" />
              Google Cloud Run 24/7 Architecture
            </h3>
            <div className="space-y-2 text-xs">
              <div className="flex items-center justify-between py-1 border-b border-slate-800/70">
                <span className="text-slate-400">Min Instances / CPU Always On</span>
                <span className="font-mono text-emerald-300">
                  minScale={status.cloudReadiness.recommendedMinInstances} · cpu-throttling=false
                </span>
              </div>
              <div className="flex items-center justify-between py-1 border-b border-slate-800/70">
                <span className="text-slate-400">Cloud Scheduler Recovery Secret</span>
                <span
                  className={`font-mono font-semibold ${
                    status.cloudReadiness.schedulerEndpointConfigured
                      ? 'text-emerald-400'
                      : 'text-amber-400'
                  }`}
                >
                  {status.cloudReadiness.schedulerEndpointConfigured ? 'CONFIGURED' : 'SET IN ENV'}
                </span>
              </div>
              <div className="flex items-center justify-between py-1 border-b border-slate-800/70">
                <span className="text-slate-400">Static Outbound IP</span>
                <span
                  className={`font-mono font-semibold ${
                    status.cloudReadiness.staticIpVerified ? 'text-emerald-400' : 'text-amber-400'
                  }`}
                >
                  {status.cloudReadiness.staticIpVerified ? 'VERIFIED' : 'PENDING'}
                </span>
              </div>
              <div className="flex items-center justify-between py-1">
                <span className="text-slate-400">Last Reconciliation</span>
                <span className="font-mono text-slate-300">
                  {formatDateTimeShort(status.lastReconciliationAt)}
                </span>
              </div>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-800/90 bg-[#0B1221] p-5 space-y-2.5">
            <h3 className="text-sm font-bold text-white">Supervised Trading Engines</h3>
            <div className="space-y-2 text-xs">
              <div className="flex items-center justify-between rounded-lg bg-[#0F182B] px-3 py-2">
                <span className="text-slate-200 font-medium">NIFTY / BANK NIFTY / F&amp;O Stocks</span>
                <span className="font-mono text-[11px] text-slate-300">
                  {status.engines.foAutoEnabled ? 'AUTO ON' : 'AUTO OFF'} · {status.engines.foExecutionMode}
                </span>
              </div>
              <div className="flex items-center justify-between rounded-lg bg-[#0F182B] px-3 py-2">
                <span className="text-slate-200 font-medium">BSE SENSEX Options</span>
                <span className="font-mono text-[11px] text-slate-300">
                  {status.engines.sensexAutoEnabled ? 'AUTO ON' : 'AUTO OFF'} ·{' '}
                  {status.engines.sensexExecutionMode}
                </span>
              </div>
              <div className="flex items-center justify-between rounded-lg bg-[#0F182B] px-3 py-2">
                <span className="text-slate-200 font-medium">High Vol Options &amp; Trail SL</span>
                <span className="font-mono text-[11px] text-slate-300">
                  {status.engines.highVolumeAutoEnabled ? 'AUTO ON' : 'AUTO OFF'} ·{' '}
                  {status.engines.highVolumeExecutionMode}
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Autonomous Execution & Recovery Audit Log */}
      <div className="rounded-2xl border border-slate-800/90 bg-[#0B1221] overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-800/80 flex items-center justify-between">
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <Terminal size={15} className="text-slate-400" />
            Backend Execution &amp; Recovery History
          </h3>
          <span className="text-[11px] font-mono text-slate-400">
            Last {status.recentLogs.length} events
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#0F182B] text-[11px] uppercase tracking-wider text-slate-400 border-b border-slate-800">
              <tr>
                <th className="px-4 py-2.5 font-semibold">Time</th>
                <th className="px-4 py-2.5 font-semibold">Source</th>
                <th className="px-4 py-2.5 font-semibold">Event</th>
                <th className="px-4 py-2.5 font-semibold">Mode</th>
                <th className="px-4 py-2.5 font-semibold">Summary</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {status.recentLogs.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-center text-slate-400">
                    No autonomous execution logs recorded yet.
                  </td>
                </tr>
              ) : (
                status.recentLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-900/50">
                    <td className="px-4 py-2.5 font-mono text-[11px] text-slate-400 whitespace-nowrap">
                      {formatDateTimeShort(log.timestamp)}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[11px] text-slate-300 whitespace-nowrap">
                      {log.triggerSource}
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      <span
                        className={`inline-block px-2 py-0.5 rounded text-[10px] font-bold font-mono ${
                          log.eventType === 'EMERGENCY_STOP' || log.eventType === 'ERROR'
                            ? 'bg-rose-500/15 text-rose-300'
                            : log.eventType === 'SAFETY_BLOCK'
                            ? 'bg-amber-500/15 text-amber-300'
                            : log.eventType === 'ORDER_DISPATCH'
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : 'bg-slate-800 text-slate-300'
                        }`}
                      >
                        {log.eventType}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[11px] text-slate-400 whitespace-nowrap">
                      {log.mode}
                    </td>
                    <td className="px-4 py-2.5 text-slate-200">
                      <div>{log.message}</div>
                      {log.details && (
                        <div className="text-[11px] font-mono text-slate-400 mt-0.5 break-all">
                          {log.details}
                        </div>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
