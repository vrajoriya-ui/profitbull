import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Flame,
  Lock,
  Play,
  RefreshCw,
  RotateCcw,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Target,
  TrendingDown,
  TrendingUp,
  XCircle,
} from 'lucide-react';
import { authFetch, safeJsonResponse } from '../utils/authClient';
import type {
  PrecisionDashboardData,
  PrecisionExitStage,
  PrecisionSignalEvaluation,
  PrecisionTradePosition,
  PrecisionTradingConfig,
} from '../types/scanner';
import { ControlledBySettingsBanner } from './admin/ControlledBySettingsBanner';

interface PrecisionTradingPanelProps {
  isAdmin?: boolean;
  compact?: boolean;
  onNotify?: (type: 'success' | 'error', text: string) => void;
  onOpenFullSection?: () => void;
  onOpenMasterControl?: () => void;
  onTradeChanged?: () => void;
}

function fmtInr(val: number, signed = false): string {
  const num = Number(val || 0);
  const abs = Math.abs(num).toLocaleString('en-IN', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });
  if (signed) {
    if (num > 0) return `+₹${abs}`;
    if (num < 0) return `-₹${abs}`;
  }
  return `₹${abs}`;
}

function stageIndex(stage: PrecisionExitStage): number {
  switch (stage) {
    case 'STAGE_1_BREAKEVEN_PLUS_2':
      return 1;
    case 'STAGE_2_PARTIAL_50PCT_BOOKED':
      return 2;
    case 'STAGE_3_5M_EMA9_RUNNER':
      return 3;
    case 'INITIAL_ATR_SL':
    default:
      return 0;
  }
}

function stageLabel(stage: PrecisionExitStage): string {
  switch (stage) {
    case 'STAGE_1_BREAKEVEN_PLUS_2':
      return 'Stage 1 · Breakeven + Charges (1:1)';
    case 'STAGE_2_PARTIAL_50PCT_BOOKED':
      return 'Stage 2 · 50% Booked (1:1.5)';
    case 'STAGE_3_5M_EMA9_RUNNER':
      return 'Stage 3 · 9-EMA / 1.0× ATR Chandelier';
    case 'INITIAL_ATR_SL':
    default:
      return 'Initial · 1.5× ATR(14) SL';
  }
}

export const PrecisionTradingPanel: React.FC<PrecisionTradingPanelProps> = ({
  isAdmin = false,
  compact = false,
  onNotify,
  onOpenFullSection,
  onOpenMasterControl,
  onTradeChanged,
}) => {
  const [data, setData] = useState<PrecisionDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busySymbol, setBusySymbol] = useState<string | null>(null);
  const [closingId, setClosingId] = useState<string | null>(null);
  const [simRunning, setSimRunning] = useState(false);
  const [simTimeline, setSimTimeline] = useState<
    Array<{
      step: string;
      premium: number;
      activeStopLoss: number;
      exitStage: string;
      events: string[];
    }>
  >([]);
  const [expandedSymbol, setExpandedSymbol] = useState<string | null>(null);
  const [showConfigEditor, setShowConfigEditor] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [resettingLock, setResettingLock] = useState(false);
  const [localBanner, setLocalBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );
  const [draftCfg, setDraftCfg] = useState<Partial<PrecisionTradingConfig>>({});

  const pushMsg = useCallback(
    (type: 'success' | 'error', text: string) => {
      setLocalBanner({ type, text });
      onNotify?.(type, text);
    },
    [onNotify]
  );

  const loadDashboard = useCallback(async (forceRefresh = false) => {
    if (forceRefresh) setRefreshing(true);
    try {
      const url = forceRefresh
        ? '/api/precision-engine/dashboard?refresh=true'
        : '/api/precision-engine/dashboard';
      const res = await authFetch(url);
      const json = await safeJsonResponse(res);
      if (res.ok && json?.success && json.dashboard) {
        setData(json.dashboard);
        setDraftCfg(json.dashboard.config);
      }
    } catch {
      // keep previous snapshot
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadDashboard(false);
    const id = window.setInterval(() => loadDashboard(false), 15_000);
    return () => window.clearInterval(id);
  }, [loadDashboard]);

  const handleExecute = async (symbol: string) => {
    setBusySymbol(symbol);
    setLocalBanner(null);
    try {
      const res = await authFetch('/api/precision-engine/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        pushMsg('error', json?.error || `Execution blocked for ${symbol}.`);
        return;
      }
      if (json.dashboard) setData(json.dashboard);
      pushMsg(
        'success',
        `Executed ${json.position?.tradingsymbol || symbol} (${json.position?.initialLots || 1} lot @ ₹${json.position?.entryPrice}).`
      );
      onTradeChanged?.();
    } catch (err: any) {
      pushMsg('error', err?.message || 'Execution failed.');
    } finally {
      setBusySymbol(null);
    }
  };

  const handleClose = async (tradeId: string) => {
    setClosingId(tradeId);
    setLocalBanner(null);
    try {
      const res = await authFetch('/api/precision-engine/close', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tradeId }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        pushMsg('error', json?.error || 'Failed to close position.');
        return;
      }
      if (json.dashboard) setData(json.dashboard);
      pushMsg('success', `Position closed cleanly.`);
      onTradeChanged?.();
    } catch (err: any) {
      pushMsg('error', err?.message || 'Close request failed.');
    } finally {
      setClosingId(null);
    }
  };

  const handleRunPaperSimulation = async () => {
    setSimRunning(true);
    setLocalBanner(null);
    try {
      const res = await authFetch('/api/precision-engine/simulate-paper-stages', {
        method: 'POST',
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        pushMsg('error', json?.error || 'Paper 3-stage simulation failed.');
        return;
      }
      if (json.dashboard) setData(json.dashboard);
      if (Array.isArray(json.simulation?.stageTimeline)) {
        setSimTimeline(json.simulation.stageTimeline);
      }
      pushMsg(
        'success',
        `Paper 3-Stage Exit Simulation passed: Net Simulated PnL ${fmtInr(json.simulation?.trade?.totalPnl || 0, true)}.`
      );
    } catch (err: any) {
      pushMsg('error', err?.message || 'Paper simulation failed.');
    } finally {
      setSimRunning(false);
    }
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingConfig(true);
    setLocalBanner(null);
    try {
      const res = await authFetch('/api/admin/precision-engine/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(draftCfg),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        pushMsg('error', json?.error || 'Failed to update precision rules.');
        return;
      }
      if (json.dashboard) {
        setData(json.dashboard);
        setDraftCfg(json.dashboard.config);
      }
      pushMsg('success', 'Precision Auto-Trading ruleset updated & saved permanently.');
      setShowConfigEditor(false);
    } catch (err: any) {
      pushMsg('error', err?.message || 'Unable to save ruleset.');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleResetDailyLock = async () => {
    setResettingLock(true);
    setLocalBanner(null);
    try {
      const res = await authFetch('/api/admin/precision-engine/reset-daily-lock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        pushMsg('error', json?.error || 'Failed to reset daily circuit breaker lock.');
        return;
      }
      if (json.dashboard) setData(json.dashboard);
      pushMsg('success', 'Daily circuit breaker lock & SL cooldowns reset for today.');
    } catch (err: any) {
      pushMsg('error', err?.message || 'Failed to reset lock.');
    } finally {
      setResettingLock(false);
    }
  };

  if (loading && !data) {
    return (
      <div className="rounded-xl bg-[#0B1221] border border-slate-800/90 p-5 flex items-center gap-2 text-xs text-slate-400">
        <RefreshCw size={14} className="animate-spin text-emerald-400" />
        <span>Loading Precision Rules Engine (15m/5m MTF + 3-Stage Exit)...</span>
      </div>
    );
  }

  if (!data) return null;

  const {
    config,
    sessionWindow,
    guardrails,
    liveSafety,
    evaluations,
    openPositions,
    closedToday,
    recentAlerts,
    foSkippedDiagnostics = [],
  } = data;
  const foCfg = config.fo_entry_confluence;

  const sessionTone =
    sessionWindow.code === 'MORNING_ACTIVE' || sessionWindow.code === 'AFTERNOON_ACTIVE'
      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
      : sessionWindow.code === 'SQUARE_OFF_CUTOFF'
      ? 'bg-rose-500/15 text-rose-300 border-rose-500/35'
      : 'bg-amber-500/15 text-amber-300 border-amber-500/35';

  return (
    <div className="space-y-4">
      {!compact && (
        <ControlledBySettingsBanner
          moduleName="Precision Rules Engine"
          summaryText={`Auto-Execute: ${config.auto_trading_enabled ? 'ON' : 'OFF'} · Min Score ${config.min_signal_score} · Max Concurrent ${config.max_concurrent_trades ?? 2}`}
        />
      )}
    <section className="rounded-xl bg-[#0B1221] border border-slate-800/90 overflow-hidden space-y-0">
      {/* Header Bar */}
      <div className="px-5 py-3.5 bg-[#0F182B]/80 border-b border-slate-800/90 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-lg bg-gradient-to-br from-emerald-500/20 to-sky-500/20 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
            <Target size={18} />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-sm sm:text-base font-bold text-white truncate">
                Precision Auto-Trading Rules Engine
              </h2>
              <span
                className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold border ${
                  config.trading_mode === 'LIVE'
                    ? 'bg-rose-500/15 text-rose-300 border-rose-500/40'
                    : 'bg-sky-500/15 text-sky-300 border-sky-500/35'
                }`}
              >
                {config.trading_mode}
              </span>
              <span className={`px-2 py-0.5 rounded text-[10px] font-semibold border ${sessionTone}`}>
                {sessionWindow.label}
              </span>
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Candle Close · Spot vs VWAP · ADX&gt;{config.adx_min_threshold} · Body≥{config.breakout_body_atr_multiplier ?? 1.2}×ATR · Δ {config.target_delta_min ?? 0.50}–{config.target_delta_max ?? 0.60} · Spread≤{config.max_bid_ask_spread_pct ?? 1.5}% · {config.sl_atr_multiplier}×ATR SL · 1:{config.partial_book_50pct_at_rr} 50% Book · 9-EMA/Chandelier · {config.time_exit_candles ?? 8}-Candle Time Exit
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => loadDashboard(true)}
            disabled={refreshing}
            className="px-2.5 py-1.5 rounded-lg bg-slate-800/90 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-slate-200 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw size={12} className={refreshing ? 'animate-spin' : ''} />
            <span>Scan Now</span>
          </button>

          {!compact && (
            <button
              type="button"
              onClick={handleRunPaperSimulation}
              disabled={simRunning}
              className="px-2.5 py-1.5 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/35 text-xs font-semibold text-sky-300 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Play size={12} />
              <span>{simRunning ? 'Simulating...' : 'Test 3-Stage Paper Exit'}</span>
            </button>
          )}

          {isAdmin && (
            <button
              type="button"
              onClick={() => {
                if (onOpenMasterControl) {
                  onOpenMasterControl();
                } else if (typeof window !== 'undefined') {
                  window.dispatchEvent(new CustomEvent('profitbull:open-settings-console'));
                }
              }}
              title="Edit all strategy & risk parameters in the centralized Settings Console"
              className="px-2.5 py-1.5 rounded-lg bg-orange-500/15 hover:bg-orange-500/25 border border-orange-500/35 text-xs font-semibold text-orange-300 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <Sliders size={12} />
              <span>Settings Console</span>
            </button>
          )}

          {compact && onOpenFullSection && (
            <button
              type="button"
              onClick={onOpenFullSection}
              className="px-2.5 py-1.5 rounded-lg bg-orange-500 hover:bg-orange-400 text-slate-950 text-xs font-bold cursor-pointer"
            >
              Open Full Engine
            </button>
          )}
        </div>
      </div>

      {/* Inline Feedback Banner */}
      {localBanner && (
        <div
          className={`px-5 py-2.5 text-xs flex items-center justify-between gap-2 border-b ${
            localBanner.type === 'success'
              ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300'
              : 'bg-rose-500/10 border-rose-500/25 text-rose-300'
          }`}
        >
          <span>{localBanner.text}</span>
          <button
            type="button"
            onClick={() => setLocalBanner(null)}
            className="text-[11px] opacity-75 hover:opacity-100 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Safety / Circuit Breaker Lock Warning */}
      {(guardrails.autoTradingLocked || liveSafety.blockingReasons.length > 0) && (
        <div className="px-5 py-2.5 bg-rose-500/10 border-b border-rose-500/30 flex flex-wrap items-center justify-between gap-2 text-xs text-rose-200">
          <div className="flex items-center gap-2">
            <ShieldAlert size={15} className="text-rose-400 shrink-0" />
            <span>
              {guardrails.autoTradingLocked
                ? `CIRCUIT BREAKER ACTIVE: ${guardrails.lockReason}`
                : liveSafety.blockingReasons.join(' ')}
            </span>
          </div>
          {isAdmin && guardrails.autoTradingLocked && (
            <button
              type="button"
              onClick={handleResetDailyLock}
              disabled={resettingLock}
              className="px-2.5 py-1 rounded-md bg-rose-500/25 hover:bg-rose-500/35 border border-rose-400/40 text-[11px] font-semibold text-rose-100 inline-flex items-center gap-1 cursor-pointer"
            >
              <RotateCcw size={11} />
              <span>{resettingLock ? 'Resetting...' : 'Reset Daily Lock'}</span>
            </button>
          )}
        </div>
      )}

      {/* Guardrails & Session Telemetry Strip */}
      <div className="p-4 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 border-b border-slate-800/80">
        <div className="rounded-lg bg-[#0D1526] border border-slate-800/90 p-3">
          <div className="text-[10px] uppercase tracking-wider text-slate-400">Daily Trades Cap</div>
          <div className="mt-1 flex items-baseline justify-between">
            <span
              className={`font-mono text-base font-bold tabular-nums ${
                guardrails.tradeCapReached ? 'text-amber-400' : 'text-white'
              }`}
            >
              {guardrails.tradesCompleted} / {config.max_trades_per_day}
            </span>
            <span className="text-[10px] text-slate-400">
              {guardrails.tradeCapReached ? 'Cap Hit' : 'Active'}
            </span>
          </div>
        </div>

        <div className="rounded-lg bg-[#0D1526] border border-slate-800/90 p-3">
          <div className="text-[10px] uppercase tracking-wider text-slate-400">Consecutive SL</div>
          <div className="mt-1 flex items-baseline justify-between">
            <span
              className={`font-mono text-base font-bold tabular-nums ${
                guardrails.consecutiveLossLocked
                  ? 'text-rose-400'
                  : guardrails.consecutiveLosses > 0
                  ? 'text-amber-400'
                  : 'text-emerald-400'
              }`}
            >
              {guardrails.consecutiveLosses} / {config.max_consecutive_losses}
            </span>
            <span className="text-[10px] text-slate-400">
              {config.cooldown_after_2_losses_min ?? 60}m Pause
            </span>
          </div>
        </div>

        <div className="rounded-lg bg-[#0D1526] border border-slate-800/90 p-3">
          <div className="text-[10px] uppercase tracking-wider text-slate-400">
            Daily MTM vs -₹{config.daily_max_loss_inr}
          </div>
          <div className="mt-1 flex items-baseline justify-between">
            <span
              className={`font-mono text-base font-bold tabular-nums ${
                guardrails.dailyMtmPnl > 0
                  ? 'text-emerald-400'
                  : guardrails.dailyMtmPnl < 0
                  ? 'text-rose-400'
                  : 'text-white'
              }`}
            >
              {fmtInr(guardrails.dailyMtmPnl, true)}
            </span>
            <span className="text-[10px] text-slate-400">
              {config.risk_per_trade_pct ?? 1}% / ≤₹{config.max_risk_per_trade_inr}
            </span>
          </div>
        </div>

        <div className="rounded-lg bg-[#0D1526] border border-slate-800/90 p-3">
          <div className="text-[10px] uppercase tracking-wider text-slate-400 flex items-center gap-1">
            <Lock size={10} className="text-emerald-400" />
            <span>Peak Profit Lock</span>
          </div>
          <div className="mt-1 font-mono text-xs font-bold text-white tabular-nums">
            +{config.daily_profit_lock_trigger_pct ?? 3}% → Protect {config.daily_profit_lock_protect_pct ?? 50}%
          </div>
          <div className="text-[10px] mt-0.5 text-slate-400">
            {guardrails.profitLockTriggered
              ? 'Peak Floor Hit · Locked'
              : guardrails.profitLockArmed
              ? `ARMED (Floor ₹${(guardrails.profitLockFloorInr || config.daily_profit_floor_inr).toFixed(0)})`
              : `Arms ≥₹${config.daily_profit_lock_trigger_inr}`}
          </div>
        </div>

        <div className="rounded-lg bg-[#0D1526] border border-slate-800/90 p-3">
          <div className="text-[10px] uppercase tracking-wider text-slate-400 flex items-center gap-1">
            <Clock size={10} className="text-sky-400" />
            <span>Session Window</span>
          </div>
          <div className="mt-1 text-xs font-semibold text-white truncate">
            {sessionWindow.activeWindowLabel}
          </div>
          <div className="text-[10px] text-slate-400 mt-0.5 truncate">
            {sessionWindow.strikeRuleLabel}
          </div>
        </div>

        <div className="rounded-lg bg-[#0D1526] border border-slate-800/90 p-3">
          <div className="text-[10px] uppercase tracking-wider text-slate-400 flex items-center gap-1">
            <ShieldCheck size={10} className="text-emerald-400" />
            <span>Live Guard</span>
          </div>
          <div className="mt-1 flex items-center gap-2 text-[11px] font-mono">
            <span className={liveSafety.staticIpVerified ? 'text-emerald-400' : 'text-amber-400'}>
              IP: {liveSafety.staticIpVerified ? 'OK' : 'PEND'}
            </span>
            <span className="text-slate-600">|</span>
            <span
              className={liveSafety.smartApiAuthenticated ? 'text-emerald-400' : 'text-amber-400'}
            >
              API: {liveSafety.smartApiAuthenticated ? 'OK' : 'OFF'}
            </span>
          </div>
          <div className="text-[10px] text-slate-400 mt-0.5">
            {guardrails.activeCooldowns.length > 0
              ? `${guardrails.activeCooldowns.length} SL Cooldown(s)`
              : `Auto SqOff ${config.auto_square_off_time} IST`}
          </div>
        </div>
      </div>

      {/* Centralized Settings Console Read-Only Summary (No Duplicate Controls) */}
      {isAdmin && !compact && (
        <div className="px-5 py-2.5 bg-[#0A1120] border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono tabular-nums">
            <span className="font-sans text-slate-300 font-semibold inline-flex items-center gap-1.5">
              <Settings size={12} className="text-orange-400" />
              <span>Synced from Settings Console:</span>
            </span>
            <span>Max Risk ₹{config.max_risk_per_trade_inr}</span>
            <span>Daily Loss ₹{config.daily_max_loss_inr}</span>
            <span>Target Floor ₹{config.daily_profit_lock_trigger_inr}</span>
            <span>Min Score {config.min_signal_score}</span>
            <span>ADX ≥ {config.adx_min_threshold}</span>
          </div>
          <button
            type="button"
            onClick={() => {
              if (onOpenMasterControl) {
                onOpenMasterControl();
              } else if (typeof window !== 'undefined') {
                window.dispatchEvent(new CustomEvent('profitbull:open-settings-console'));
              }
            }}
            className="text-orange-300 hover:text-orange-200 font-semibold whitespace-nowrap cursor-pointer"
          >
            Modify in Settings Console →
          </button>
        </div>
      )}

      {/* Multi-Timeframe Scanner Matrix */}
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="bg-[#0F182B]/60 border-b border-slate-800/90 text-slate-400 font-semibold">
              <th className="py-2.5 px-4">Index / Spot</th>
              <th className="py-2.5 px-3">15m Trend</th>
              <th className="py-2.5 px-3">5m Stack &amp; ST(10,2)</th>
              <th className="py-2.5 px-3 text-right">ADX(14)</th>
              <th className="py-2.5 px-3 text-right">RSI(14)</th>
              <th className="py-2.5 px-3 text-right">Vol Ratio</th>
              <th className="py-2.5 px-3">Strike / Spread</th>
              <th className="py-2.5 px-3 text-right">Score</th>
              <th className="py-2.5 px-4 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70">
            {evaluations.map((ev: PrecisionSignalEvaluation) => {
              const ind = ev.indicators;
              const isExpanded = expandedSymbol === ev.symbol;
              const adxMin = foCfg?.enabled ? foCfg.adx_min_threshold : config.adx_min_threshold;
              const adxOk =
                ind.adx14_5m >= adxMin &&
                (!foCfg?.enabled || !foCfg.require_adx_rising || ind.adxRising !== false);
              const rsiCeMin = foCfg?.enabled ? foCfg.rsi_ce_min : config.rsi_bullish_min;
              const rsiCeMax = foCfg?.enabled ? foCfg.rsi_ce_max : config.rsi_bullish_max;
              const rsiPeMin = foCfg?.enabled ? foCfg.rsi_pe_min : config.rsi_bearish_min;
              const rsiPeMax = foCfg?.enabled ? foCfg.rsi_pe_max : config.rsi_bearish_max;
              const rsiBullOk = ind.rsi14_5m >= rsiCeMin && ind.rsi14_5m <= rsiCeMax;
              const rsiBearOk = ind.rsi14_5m >= rsiPeMin && ind.rsi14_5m <= rsiPeMax;
              const rsiOk = rsiBullOk || rsiBearOk;
              const displayVolRatio = ind.volumeRatio20 ?? ind.volumeRatio10;
              const requiredVolMult = foCfg?.enabled
                ? foCfg.volume_surge_multiplier
                : config.volume_surge_multiplier;

              return (
                <React.Fragment key={ev.symbol}>
                  <tr className="hover:bg-[#0F182B]/70 transition-colors">
                    <td className="py-2.5 px-4">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedSymbol(isExpanded ? null : ev.symbol)
                        }
                        className="flex items-center gap-1.5 text-left cursor-pointer"
                      >
                        {isExpanded ? (
                          <ChevronUp size={13} className="text-slate-400" />
                        ) : (
                          <ChevronDown size={13} className="text-slate-400" />
                        )}
                        <div>
                          <div className="font-bold text-white">{ev.symbol}</div>
                          <div className="font-mono text-[11px] text-slate-400 tabular-nums">
                            {ind.spotPrice > 0 ? ind.spotPrice.toLocaleString('en-IN') : '—'}
                          </div>
                        </div>
                      </button>
                    </td>

                    <td className="py-2.5 px-3">
                      <span
                        className={`inline-flex items-center gap-1 font-semibold ${
                          ind.trend15m === 'BULLISH'
                            ? 'text-emerald-400'
                            : ind.trend15m === 'BEARISH'
                            ? 'text-rose-400'
                            : 'text-slate-400'
                        }`}
                      >
                        {ind.trend15m === 'BULLISH' && <TrendingUp size={12} />}
                        {ind.trend15m === 'BEARISH' && <TrendingDown size={12} />}
                        <span>{ind.trend15m}</span>
                      </span>
                      <div className="text-[10px] font-mono text-slate-500">
                        EMA21 {ind.ema21_15m || '—'} · VWAP {ind.vwap_15m || '—'}
                      </div>
                    </td>

                    <td className="py-2.5 px-3">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`font-semibold ${
                            ind.emaStack5m === 'BULLISH'
                              ? 'text-emerald-400'
                              : ind.emaStack5m === 'BEARISH'
                              ? 'text-rose-400'
                              : 'text-slate-400'
                          }`}
                        >
                          {ind.emaStack5m}
                        </span>
                        <span className="text-slate-600">·</span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                            ind.supertrend10_2 === 'GREEN'
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : ind.supertrend10_2 === 'RED'
                              ? 'bg-rose-500/15 text-rose-300'
                              : 'bg-slate-800 text-slate-400'
                          }`}
                        >
                          ST {ind.supertrend10_2}
                        </span>
                      </div>
                      <div className="text-[10px] font-mono text-slate-500">
                        EMA9 {ind.ema9_5m || '—'} · ATR14 {ind.atr14_5m || '—'}
                        {typeof ind.extensionAtr === 'number' && ind.extensionAtr > 0
                          ? ` · Ext ${ind.extensionAtr.toFixed(1)}×`
                          : ''}
                      </div>
                    </td>

                    <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                      <span className={adxOk ? 'text-emerald-400 font-bold' : 'text-rose-400'}>
                        {ind.adx14_5m.toFixed(1)}
                        {ind.adxRising !== undefined ? (ind.adxRising ? '↑' : '↓') : ''}
                      </span>
                      <div className="text-[10px] text-slate-500">
                        {adxOk
                          ? 'Rising'
                          : ind.adx14_5m < adxMin
                            ? `Chop <${adxMin}`
                            : 'Flat/Fall'}
                      </div>
                    </td>

                    <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                      <span className={rsiOk ? 'text-emerald-400 font-bold' : 'text-amber-400'}>
                        {ind.rsi14_5m.toFixed(1)}
                      </span>
                      <div className="text-[10px] text-slate-500">
                        {ind.rsi14_5m > rsiCeMax
                          ? `OB >${rsiCeMax}`
                          : ind.rsi14_5m < rsiPeMin
                          ? `OS <${rsiPeMin}`
                          : rsiOk
                          ? 'In Zone'
                          : 'Neutral'}
                      </div>
                    </td>

                    <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                      <span
                        className={
                          displayVolRatio >= requiredVolMult
                            ? 'text-emerald-400 font-bold'
                            : 'text-slate-300'
                        }
                      >
                        {displayVolRatio.toFixed(2)}x
                      </span>
                      <div className="text-[10px] text-slate-500">
                        Body {(ind.candleBodyAtrRatio ?? 0).toFixed(2)}×ATR
                      </div>
                    </td>

                    <td className="py-2.5 px-3">
                      {ev.selectedStrike ? (
                        <div>
                          <div className="font-mono font-semibold text-white">
                            {ev.selectedStrike.strikePrice} {ev.selectedStrike.optionType}{' '}
                            <span className="text-[10px] text-sky-400">
                              (Δ {(ev.selectedStrike.estimatedDelta ?? 0.52).toFixed(2)})
                            </span>
                          </div>
                          <div className="text-[10px] font-mono text-slate-400">
                            LTP ₹{ev.selectedStrike.ltp} · Sprd{' '}
                            <span
                              className={
                                (ev.selectedStrike.bidAskSpreadPct ?? 0) <= (config.max_bid_ask_spread_pct ?? 1.5)
                                  ? 'text-emerald-400'
                                  : 'text-rose-400'
                              }
                            >
                              {(ev.selectedStrike.bidAskSpreadPct ?? 0).toFixed(2)}%
                            </span>
                            {ev.selectedStrike.rolledToNextWeekExpiry ? ' · Next-Wk' : ''}
                          </div>
                        </div>
                      ) : (
                        <span className="text-slate-500 text-[11px]">No Live Chain</span>
                      )}
                    </td>

                    <td className="py-2.5 px-3 text-right">
                      <div
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded font-mono font-bold tabular-nums ${
                          ev.signalScore >= config.min_signal_score && ev.qualified
                            ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                            : ev.signalScore >= 60
                            ? 'bg-amber-500/15 text-amber-300'
                            : 'bg-slate-800 text-slate-400'
                        }`}
                      >
                        {ev.signalScore}/100
                      </div>
                    </td>

                    <td className="py-2.5 px-4 text-right">
                      {ev.qualified && sessionWindow.entriesAllowed && !guardrails.autoTradingLocked ? (
                        <button
                          type="button"
                          onClick={() => handleExecute(ev.symbol)}
                          disabled={busySymbol === ev.symbol}
                          className="px-3 py-1 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-[11px] cursor-pointer disabled:opacity-50"
                        >
                          {busySymbol === ev.symbol
                            ? 'Placing...'
                            : ev.direction === 'BUY_CE'
                            ? 'BUY CE'
                            : 'BUY PE'}
                        </button>
                      ) : (
                        <span className="text-[11px] font-medium text-slate-500">
                          {ev.cooldownActiveUntil
                            ? '30m Cooldown'
                            : ev.qualified
                            ? 'Window Closed'
                            : 'NO TRADE'}
                        </span>
                      )}
                    </td>
                  </tr>

                  {isExpanded && (
                    <tr className="bg-[#080E1B]">
                      <td colSpan={9} className="px-5 py-3">
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                          {ev.ruleChecks.map((chk) => (
                            <div
                              key={chk.key}
                              className={`p-2 rounded-lg border text-[11px] ${
                                chk.passed
                                  ? 'bg-emerald-500/5 border-emerald-500/25 text-emerald-200'
                                  : 'bg-rose-500/5 border-rose-500/25 text-rose-200'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-1 font-semibold">
                                <span className="flex items-center gap-1">
                                  {chk.passed ? (
                                    <CheckCircle2 size={12} className="text-emerald-400 shrink-0" />
                                  ) : (
                                    <XCircle size={12} className="text-rose-400 shrink-0" />
                                  )}
                                  <span>{chk.label}</span>
                                </span>
                                <span className="font-mono text-[10px]">
                                  +{chk.scoreEarned}/{chk.weight}
                                </span>
                              </div>
                              <div className="text-[10px] text-slate-400 mt-1">{chk.detail}</div>
                            </div>
                          ))}
                        </div>
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Active Positions & 3-Stage Exit Progress */}
      {(openPositions.length > 0 || !compact) && (
        <div className="p-4 border-t border-slate-800/80 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs font-bold text-white">
              <Flame size={14} className="text-orange-400" />
              <span>
                Active Precision Positions &amp; 3-Stage Trailing Exit ({openPositions.length})
              </span>
            </div>
            <span className="text-[11px] text-slate-400">
              1:1 → BE + charges · 1:{config.partial_book_50pct_at_rr} → Book 50% · Runner → 9-EMA / {config.chandelier_atr_multiplier ?? 1}×ATR Chandelier · {config.time_exit_candles ?? 8}-Candle Time Exit
            </span>
          </div>

          {openPositions.length === 0 ? (
            <div className="rounded-lg bg-[#0D1526] border border-slate-800/80 px-4 py-4 text-xs text-slate-400">
              No open Precision positions right now. Entries trigger only when all 8 multi-timeframe gates align with Signal Score ≥ {config.min_signal_score} inside active IST sessions.
            </div>
          ) : (
            <div className="space-y-2.5">
              {openPositions.map((pos: PrecisionTradePosition) => {
                const curStage = stageIndex(pos.exitStage);
                return (
                  <div
                    key={pos.id}
                    className="rounded-lg bg-[#0D1526] border border-slate-800 p-3.5 space-y-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-bold text-sm text-white">
                            {pos.tradingsymbol}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 text-[10px] font-mono">
                            Score {pos.signalScore}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 text-[10px] font-semibold">
                            {stageLabel(pos.exitStage)}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-400 font-mono mt-0.5">
                          Entry ₹{pos.entryPrice} · LTP ₹{pos.currentPremium} · Active SL{' '}
                          <span className="text-amber-300 font-semibold">₹{pos.activeStopLoss}</span> · Rem Qty{' '}
                          {pos.remainingQuantity} ({pos.remainingLots} lots)
                          {pos.bookedPartialQuantity > 0 &&
                            ` · Booked 50%: ${pos.bookedPartialQuantity} qty (${fmtInr(pos.realizedPartialPnl, true)})`}
                        </div>
                      </div>

                      <div className="flex items-center gap-3">
                        <div className="text-right font-mono">
                          <div
                            className={`text-sm font-bold ${
                              pos.totalPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {fmtInr(pos.totalPnl, true)}
                          </div>
                          <div className="text-[10px] text-slate-400">
                            5m EMA9: {pos.currentEma9_5m ?? '—'}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleClose(pos.id)}
                          disabled={closingId === pos.id}
                          className="px-2.5 py-1.5 rounded-md bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-200 text-xs font-semibold cursor-pointer disabled:opacity-50"
                        >
                          {closingId === pos.id ? 'Exiting...' : 'Exit'}
                        </button>
                      </div>
                    </div>

                    {/* 3-Stage Progress Stepper */}
                    <div className="grid grid-cols-4 gap-1.5 text-[10px]">
                      {[
                        { idx: 0, title: `Init ${config.sl_atr_multiplier}× ATR SL`, sub: `SL ₹${pos.initialStopLoss}` },
                        {
                          idx: 1,
                          title: 'Stage 1 (1:1)',
                          sub: `≥₹${pos.stage1TriggerPrice} → BE + Charges`,
                        },
                        {
                          idx: 2,
                          title: `Stage 2 (1:${config.partial_book_50pct_at_rr})`,
                          sub: `≥₹${pos.stage2TriggerPrice} → 50% Book`,
                        },
                        {
                          idx: 3,
                          title: 'Stage 3 Runner',
                          sub: `9-EMA / ${config.chandelier_atr_multiplier ?? 1}×ATR`,
                        },
                      ].map((s) => (
                        <div
                          key={s.idx}
                          className={`rounded px-2 py-1.5 border ${
                            curStage >= s.idx
                              ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-200'
                              : 'bg-slate-900/70 border-slate-800 text-slate-500'
                          }`}
                        >
                          <div className="font-semibold">{s.title}</div>
                          <div className="font-mono opacity-80">{s.sub}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Paper 3-Stage Simulation Timeline (shown after clicking Test 3-Stage Paper Exit) */}
      {simTimeline.length > 0 && !compact && (
        <div className="p-4 border-t border-slate-800/80 bg-[#080F1E] space-y-2">
          <div className="flex items-center justify-between">
            <div className="text-xs font-bold text-sky-300 flex items-center gap-1.5">
              <Activity size={13} />
              <span>Paper Mode 3-Stage Exit Verification Timeline</span>
            </div>
            <button
              type="button"
              onClick={() => setSimTimeline([])}
              className="text-[11px] text-slate-400 hover:text-white cursor-pointer"
            >
              Hide
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-5 gap-2">
            {simTimeline.map((item, i) => (
              <div
                key={i}
                className="rounded-lg bg-[#0D1526] border border-sky-500/25 p-2.5 text-[11px] space-y-1"
              >
                <div className="font-bold text-white">{item.step}</div>
                <div className="font-mono text-[10px] text-sky-300">
                  LTP ₹{item.premium} · SL ₹{item.activeStopLoss}
                </div>
                <div className="text-[10px] text-slate-400 leading-snug">
                  {item.events.join(' ')}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Recent Closed Trades & Guardrail Alerts (Full View Only) */}
      {!compact && (closedToday.length > 0 || recentAlerts.length > 0) && (
        <div className="p-4 border-t border-slate-800/80 grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="space-y-2">
            <div className="text-xs font-bold text-white">
              Closed Today ({closedToday.length})
            </div>
            {closedToday.length === 0 ? (
              <div className="text-xs text-slate-500">No closed Precision trades yet today.</div>
            ) : (
              <div className="space-y-1.5 max-h-48 overflow-y-auto">
                {closedToday.slice(0, 8).map((tr) => (
                  <div
                    key={tr.id}
                    className="rounded-lg bg-[#0D1526] border border-slate-800/80 px-3 py-2 flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-mono font-semibold text-white truncate">
                        {tr.tradingsymbol}{' '}
                        {tr.isSimulation && (
                          <span className="text-[10px] text-sky-400">(SIM)</span>
                        )}
                      </div>
                      <div className="text-[10px] text-slate-400 truncate">
                        {tr.exitReason || tr.status}
                      </div>
                    </div>
                    <div
                      className={`font-mono font-bold shrink-0 ${
                        tr.totalPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {fmtInr(tr.totalPnl, true)}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-2">
            <div className="text-xs font-bold text-white flex items-center gap-1.5">
              <AlertTriangle size={13} className="text-amber-400" />
              <span>Guardrail &amp; Exit Stage Log ({recentAlerts.length})</span>
            </div>
            <div className="space-y-1.5 max-h-48 overflow-y-auto">
              {recentAlerts.slice(0, 8).map((al) => (
                <div
                  key={al.id}
                  className="rounded-lg bg-[#0D1526] border border-slate-800/80 px-3 py-2 text-[11px]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`font-semibold ${
                        al.severity === 'CRITICAL'
                          ? 'text-rose-400'
                          : al.severity === 'WARNING'
                          ? 'text-amber-300'
                          : 'text-emerald-300'
                      }`}
                    >
                      [{al.category}] {al.message}
                    </span>
                  </div>
                  {al.details && (
                    <div className="text-[10px] text-slate-500 mt-0.5 truncate">{al.details}</div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* F&O Entry Trade Diagnostics (Skipped Signals Audit Log) */}
      {!compact && (
        <div className="p-4 border-t border-slate-800/80 bg-[#080E1B]/80 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-bold text-white flex items-center gap-1.5">
              <Activity size={13} className="text-sky-400" />
              <span>
                F&amp;O Entry Trade Diagnostics — Skipped Signals Audit ({foSkippedDiagnostics.length})
              </span>
            </div>
            <span className="text-[10px] font-mono text-slate-400">
              3-Pillar Confluence: Body ≥ {foCfg?.breakout_body_atr_min ?? 1.3}×ATR · Ext ≤{' '}
              {foCfg?.max_extension_atr ?? 2.0}×ATR · Vol ≥ {foCfg?.volume_surge_multiplier ?? 1.8}×(
              {foCfg?.volume_lookback_candles ?? 20}) · ADX ≥ {foCfg?.adx_min_threshold ?? 20}↑ · RSI CE{' '}
              {foCfg?.rsi_ce_min ?? 58}–{foCfg?.rsi_ce_max ?? 72} / PE {foCfg?.rsi_pe_min ?? 28}–
              {foCfg?.rsi_pe_max ?? 42}
            </span>
          </div>

          {foSkippedDiagnostics.length === 0 ? (
            <div className="rounded-lg bg-[#0D1526] border border-slate-800/80 px-3 py-3 text-[11px] text-slate-400">
              No skipped F&amp;O signals logged yet. Click &ldquo;Scan Now&rdquo; or wait for the next 5m candle evaluation to inspect exact pass/fail reasons for NIFTY, BANKNIFTY, SENSEX, and NSE F&amp;O Options.
            </div>
          ) : (
            <div className="space-y-1.5 max-h-64 overflow-y-auto pr-1">
              {foSkippedDiagnostics.slice(0, 25).map((diag) => (
                <div
                  key={diag.id}
                  className="rounded-lg bg-[#0D1526] border border-slate-800/90 px-3 py-2 text-[11px] space-y-1"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono font-bold text-white">{diag.symbol}</span>
                      <span className="px-1.5 py-0.5 rounded bg-slate-800 text-[10px] font-mono text-slate-300">
                        {diag.exchange}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-bold ${
                          diag.direction === 'CE'
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : 'bg-rose-500/15 text-rose-300'
                        }`}
                      >
                        {diag.direction}
                      </span>
                      {diag.failedPillars.map((pillar) => (
                        <span
                          key={pillar}
                          className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-[10px] font-mono text-amber-300"
                        >
                          {pillar.replace('_', ' ')}
                        </span>
                      ))}
                    </div>
                    <span className="font-mono text-[10px] text-slate-500">{diag.istTime}</span>
                  </div>
                  <div className="text-rose-200 font-medium">{diag.primaryReason}</div>
                  {diag.allReasons.length > 1 && (
                    <div className="text-[10px] text-slate-400">
                      Also: {diag.allReasons.slice(1, 3).join(' · ')}
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] font-mono text-slate-400">
                    <span>Spot {diag.metrics.spotPrice}</span>
                    <span>VWAP {diag.metrics.vwap}</span>
                    <span>Body {diag.metrics.bodyAtrRatio}×ATR</span>
                    <span>Ext {diag.metrics.extensionAtr}×ATR</span>
                    <span>Vol {diag.metrics.volumeRatio20}×</span>
                    <span>
                      ADX {diag.metrics.adx14} (prev {diag.metrics.adx14Prev})
                    </span>
                    <span>RSI {diag.metrics.rsi14}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
    </div>
  );
};
