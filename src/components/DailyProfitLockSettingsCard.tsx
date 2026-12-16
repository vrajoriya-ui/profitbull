import React, { useCallback, useEffect, useState } from 'react';
import { Lock, RefreshCw, ShieldCheck, SlidersHorizontal, Target } from 'lucide-react';
import { IconBadge, PB_ICON_STROKE } from './ui/PremiumIcon';
import { authFetch, safeJsonResponse } from '../utils/authClient';
import {
  AdminGlobalTradingRules,
  DEFAULT_GLOBAL_TRADING_RULES,
  DEFAULT_SUBSCRIBER_PROFIT_LOCK_CONFIG,
  EffectiveProfitLockParameters,
  IntradayProfitLockState,
  ProfitLockTrailingMode,
  SubscriberTradingProfitLockConfig,
} from '../types/profitLockTsl';
import { saveSubscriberProfitLockConfigToFirestore } from '../services/profitLockFirestoreService';
import { getCurrentFirebaseAdminUser } from '../services/firebaseConfigService';

interface DailyProfitLockSettingsCardProps {
  compact?: boolean;
  onConfigSaved?: () => void;
}

interface ProfitLockApiResponse {
  success: boolean;
  subscriberId?: string;
  userConfig?: SubscriberTradingProfitLockConfig;
  globalConfig?: AdminGlobalTradingRules;
  effective?: EffectiveProfitLockParameters;
  intradayState?: IntradayProfitLockState;
  error?: string;
}

function fmtInr(val: number, signed = false): string {
  const abs = Math.abs(val).toLocaleString('en-IN', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });
  if (signed) {
    if (val > 0) return `+₹${abs}`;
    if (val < 0) return `-₹${abs}`;
    return `₹${abs}`;
  }
  return `₹${abs}`;
}

export const DailyProfitLockSettingsCard: React.FC<DailyProfitLockSettingsCardProps> = ({
  compact = false,
  onConfigSaved,
}) => {
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [userConfig, setUserConfig] = useState<SubscriberTradingProfitLockConfig>({
    userId: 'current',
    ...DEFAULT_SUBSCRIBER_PROFIT_LOCK_CONFIG,
  });
  const [globalConfig, setGlobalConfig] = useState<AdminGlobalTradingRules>(
    DEFAULT_GLOBAL_TRADING_RULES
  );
  const [effective, setEffective] = useState<EffectiveProfitLockParameters | null>(null);
  const [intradayState, setIntradayState] = useState<IntradayProfitLockState | null>(null);

  // Form fields
  const [dailyTargetInput, setDailyTargetInput] = useState<string>('5000');
  const [slippageBufferInput, setSlippageBufferInput] = useState<string>('100');
  const [trailingMode, setTrailingMode] = useState<ProfitLockTrailingMode>('STEP');
  const [stepTriggerInput, setStepTriggerInput] = useState<string>('1000');
  const [stepFloorInput, setStepFloorInput] = useState<string>('500');
  const [trailingBufferInput, setTrailingBufferInput] = useState<string>('1000');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const hydrateFromPayload = useCallback((json: ProfitLockApiResponse) => {
    const uCfg: SubscriberTradingProfitLockConfig = json.userConfig ?? {
      userId: json.subscriberId || 'current',
      ...DEFAULT_SUBSCRIBER_PROFIT_LOCK_CONFIG,
    };
    const gCfg = json.globalConfig ?? DEFAULT_GLOBAL_TRADING_RULES;
    const eff = json.effective ?? null;
    setUserConfig(uCfg);
    setGlobalConfig(gCfg);
    setEffective(eff);
    setIntradayState(json.intradayState ?? null);

    const displayedTarget =
      uCfg.adminEnforcedTarget && uCfg.adminOverrideTargetAmount != null
        ? uCfg.adminOverrideTargetAmount
        : uCfg.dailyTargetAmount ?? gCfg.defaultDailyTargetAmount ?? 5000;

    setDailyTargetInput(String(displayedTarget));
    setSlippageBufferInput(String(uCfg.slippageBuffer ?? gCfg.defaultSlippageBuffer ?? 100));
    setTrailingMode(uCfg.trailingMode === 'FIXED_BUFFER' ? 'FIXED_BUFFER' : 'STEP');
    setStepTriggerInput(
      String(uCfg.stepTriggerIncrement ?? gCfg.defaultStepTriggerIncrement ?? 1000)
    );
    setStepFloorInput(String(uCfg.stepFloorIncrement ?? gCfg.defaultStepFloorIncrement ?? 500));
    setTrailingBufferInput(String(uCfg.trailingBuffer ?? gCfg.defaultTrailingBuffer ?? 1000));
  }, []);

  const loadConfig = useCallback(async () => {
    setLoading(true);
    try {
      const res = await authFetch('/api/profit-lock/config');
      const json = (await safeJsonResponse(res)) as ProfitLockApiResponse | null;
      if (res.ok && json?.success) {
        hydrateFromPayload(json);
      }
    } catch {
      // Non-fatal; keep defaults
    } finally {
      setLoading(false);
    }
  }, [hydrateFromPayload]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const isAdminEnforced = Boolean(
    userConfig.adminEnforcedTarget && userConfig.adminOverrideTargetAmount != null
  );

  const effectiveDailyTarget =
    effective?.effectiveDailyTarget ??
    (isAdminEnforced && userConfig.adminOverrideTargetAmount != null
      ? userConfig.adminOverrideTargetAmount
      : Number(dailyTargetInput) || globalConfig.defaultDailyTargetAmount || 5000);

  const previewSlippage = Math.max(0, Number(slippageBufferInput) || 0);
  const previewInitialFloor = effectiveDailyTarget + previewSlippage;
  const previewStepTrigger = Math.max(50, Number(stepTriggerInput) || 1000);
  const previewStepFloor = Math.max(50, Number(stepFloorInput) || 500);
  const previewTrailingBuffer = Math.max(50, Number(trailingBufferInput) || 1000);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    const parsedTarget = Number(dailyTargetInput);
    const parsedSlippage = Number(slippageBufferInput);
    const parsedStepTrigger = Number(stepTriggerInput);
    const parsedStepFloor = Number(stepFloorInput);
    const parsedTrailingBuffer = Number(trailingBufferInput);

    if (!isAdminEnforced && (!Number.isFinite(parsedTarget) || parsedTarget < 100 || parsedTarget > 10000000)) {
      setFeedback({ type: 'error', text: 'Daily target must be between ₹100 and ₹1,00,00,000.' });
      return;
    }
    if (!Number.isFinite(parsedSlippage) || parsedSlippage < 0 || parsedSlippage > 50000) {
      setFeedback({ type: 'error', text: 'Slippage buffer must be between ₹0 and ₹50,000.' });
      return;
    }
    if (trailingMode === 'STEP') {
      if (!Number.isFinite(parsedStepTrigger) || parsedStepTrigger < 50) {
        setFeedback({ type: 'error', text: 'Step trigger increment must be at least ₹50.' });
        return;
      }
      if (!Number.isFinite(parsedStepFloor) || parsedStepFloor < 50) {
        setFeedback({ type: 'error', text: 'Step floor raise must be at least ₹50.' });
        return;
      }
    } else if (!Number.isFinite(parsedTrailingBuffer) || parsedTrailingBuffer < 50) {
      setFeedback({ type: 'error', text: 'Fixed trailing buffer must be at least ₹50.' });
      return;
    }

    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        slippageBuffer: parsedSlippage,
        trailingMode,
        stepTriggerIncrement: parsedStepTrigger,
        stepFloorIncrement: parsedStepFloor,
        trailingBuffer: parsedTrailingBuffer,
      };
      if (!isAdminEnforced) {
        payload.dailyTargetAmount = parsedTarget;
      }

      const res = await authFetch('/api/profit-lock/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = (await safeJsonResponse(res)) as ProfitLockApiResponse | null;
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Failed to save Daily Profit Lock settings.');
      }

      hydrateFromPayload(json);

      // Best-effort Firestore mirror when signed in with Firebase Auth
      const fbUser = getCurrentFirebaseAdminUser();
      if (fbUser && fbUser.emailVerified && json.userConfig) {
        saveSubscriberProfitLockConfigToFirestore(fbUser.uid, json.userConfig, false).catch(() => {});
      }

      setFeedback({
        type: 'success',
        text: `Saved! Effective Target ₹${(json.effective?.effectiveDailyTarget ?? effectiveDailyTarget).toLocaleString('en-IN')} · Initial Floor ₹${((json.effective?.effectiveDailyTarget ?? effectiveDailyTarget) + parsedSlippage).toLocaleString('en-IN')} (${trailingMode === 'FIXED_BUFFER' ? 'Fixed-Buffer Trail' : 'Step-Trail'}).`,
      });
      onConfigSaved?.();
    } catch (err: any) {
      setFeedback({
        type: 'error',
        text: err?.message || 'Unable to save Daily Profit Lock configuration.',
      });
    } finally {
      setSaving(false);
    }
  };

  const lockStatusLabel = intradayState?.sessionLockedOut
    ? 'Locked Out (Floor Hit)'
    : intradayState?.isProfitLocked
    ? 'Profit Locked · Trailing'
    : 'Standby';

  return (
    <form
      onSubmit={handleSubmit}
      className={`rounded-xl bg-[#0D1322] border border-slate-800/80 ${
        compact ? 'p-4 space-y-3.5' : 'p-5 space-y-4'
      }`}
    >
      {/* Card Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <IconBadge
            icon={intradayState?.isProfitLocked ? ShieldCheck : Target}
            tone={intradayState?.sessionLockedOut ? 'orange' : intradayState?.isProfitLocked ? 'green' : 'orange'}
            size="sm"
            className="mt-0.5"
          />
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-display text-sm font-semibold text-white">
                Daily Profit Lock &amp; Trailing Stop-Loss
              </h3>
              {isAdminEnforced && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/40 text-[10px] font-semibold text-amber-300">
                  <Lock size={10} />
                  <span>Managed by Admin</span>
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Locks in your minimum daily profit at target + slippage buffer and trails upward monotonically with unlimited upside.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void loadConfig()}
          disabled={loading}
          aria-label="Refresh Profit Lock state"
          className="p-1.5 rounded-lg border border-slate-800 bg-[#070B14] text-slate-400 hover:text-white cursor-pointer disabled:opacity-50"
        >
          <RefreshCw size={13} strokeWidth={PB_ICON_STROKE} className={loading ? 'animate-spin' : ''} />
        </button>
      </div>

      {/* Live Intraday State Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 px-3.5 py-2.5 rounded-lg bg-[#070B14] border border-slate-800/80 text-xs">
        <div>
          <div className="text-[10px] text-slate-500">Profit Lock Status</div>
          <div
            className={`font-semibold mt-0.5 ${
              intradayState?.sessionLockedOut
                ? 'text-amber-400'
                : intradayState?.isProfitLocked
                ? 'text-emerald-400'
                : 'text-slate-300'
            }`}
          >
            {lockStatusLabel}
          </div>
        </div>
        <div>
          <div className="text-[10px] text-slate-500">Effective Target</div>
          <div className="font-mono font-semibold text-white tabular-nums mt-0.5">
            {fmtInr(effectiveDailyTarget)}
          </div>
        </div>
        <div>
          <div className="text-[10px] text-slate-500">Peak MTM</div>
          <div className="font-mono font-semibold text-emerald-400 tabular-nums mt-0.5">
            {fmtInr(intradayState?.peakMTM ?? 0, true)}
          </div>
        </div>
        <div>
          <div className="text-[10px] text-slate-500">Active Profit Floor</div>
          <div className="font-mono font-semibold text-emerald-400 tabular-nums mt-0.5">
            {intradayState?.activeProfitFloor != null
              ? fmtInr(intradayState.activeProfitFloor)
              : `${fmtInr(previewInitialFloor)} (arm)`}
          </div>
        </div>
      </div>

      {/* Target & Slippage Inputs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="flex items-center justify-between text-[11px] font-medium text-slate-300 mb-1">
            <span>Daily Minimum Profit Target (₹)</span>
            {isAdminEnforced && (
              <span className="text-[10px] font-semibold text-amber-300">Managed by Admin</span>
            )}
          </label>
          <div
            className={`flex items-center rounded-lg border overflow-hidden ${
              isAdminEnforced
                ? 'border-amber-500/35 bg-slate-900/70'
                : 'border-slate-700 bg-[#070B14] focus-within:border-orange-500'
            }`}
          >
            <span className="px-2.5 text-xs font-semibold text-slate-400">₹</span>
            <input
              type="number"
              min={100}
              max={10000000}
              step={100}
              readOnly={isAdminEnforced}
              disabled={isAdminEnforced}
              value={dailyTargetInput}
              onChange={(e) => setDailyTargetInput(e.target.value)}
              className="w-full h-9 pr-3 text-xs font-mono font-semibold text-white tabular-nums bg-transparent focus:outline-none disabled:text-amber-200 disabled:cursor-not-allowed"
              required
            />
          </div>
        </div>

        <div>
          <label className="block text-[11px] font-medium text-slate-300 mb-1">
            Slippage Buffer (₹)
          </label>
          <div className="flex items-center rounded-lg border border-slate-700 bg-[#070B14] focus-within:border-orange-500 overflow-hidden">
            <span className="px-2.5 text-xs font-semibold text-slate-400">+₹</span>
            <input
              type="number"
              min={0}
              max={50000}
              step={25}
              value={slippageBufferInput}
              onChange={(e) => setSlippageBufferInput(e.target.value)}
              className="w-full h-9 pr-3 text-xs font-mono font-semibold text-white tabular-nums bg-transparent focus:outline-none"
              required
            />
          </div>
        </div>
      </div>

      {/* Trailing Mode Selector */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-slate-300 inline-flex items-center gap-1.5">
            <SlidersHorizontal size={12} className="text-slate-400" />
            <span>Dynamic Trailing Mode</span>
          </span>
          <div className="inline-flex items-center p-0.5 rounded-lg bg-[#070B14] border border-slate-800 text-[11px]">
            <button
              type="button"
              onClick={() => setTrailingMode('STEP')}
              className={`px-2.5 py-1 rounded-md font-semibold cursor-pointer transition-colors ${
                trailingMode === 'STEP'
                  ? 'bg-emerald-500 text-slate-950'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Step-Trail
            </button>
            <button
              type="button"
              onClick={() => setTrailingMode('FIXED_BUFFER')}
              className={`px-2.5 py-1 rounded-md font-semibold cursor-pointer transition-colors ${
                trailingMode === 'FIXED_BUFFER'
                  ? 'bg-emerald-500 text-slate-950'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Fixed-Buffer Trail
            </button>
          </div>
        </div>

        {trailingMode === 'STEP' ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-medium text-slate-400 mb-1">
                Every MTM Step Trigger (+₹)
              </label>
              <div className="flex items-center rounded-lg border border-slate-700 bg-[#070B14] focus-within:border-emerald-500 overflow-hidden">
                <span className="px-2.5 text-xs font-semibold text-slate-400">₹</span>
                <input
                  type="number"
                  min={50}
                  max={500000}
                  step={50}
                  value={stepTriggerInput}
                  onChange={(e) => setStepTriggerInput(e.target.value)}
                  className="w-full h-9 pr-3 text-xs font-mono font-semibold text-white tabular-nums bg-transparent focus:outline-none"
                  required
                />
              </div>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-400 mb-1">
                Raise Profit Floor By (+₹)
              </label>
              <div className="flex items-center rounded-lg border border-slate-700 bg-[#070B14] focus-within:border-emerald-500 overflow-hidden">
                <span className="px-2.5 text-xs font-semibold text-slate-400">₹</span>
                <input
                  type="number"
                  min={50}
                  max={500000}
                  step={50}
                  value={stepFloorInput}
                  onChange={(e) => setStepFloorInput(e.target.value)}
                  className="w-full h-9 pr-3 text-xs font-mono font-semibold text-white tabular-nums bg-transparent focus:outline-none"
                  required
                />
              </div>
            </div>
          </div>
        ) : (
          <div>
            <label className="block text-[11px] font-medium text-slate-400 mb-1">
              Fixed Trailing Buffer Below Peak MTM (₹)
            </label>
            <div className="flex items-center rounded-lg border border-slate-700 bg-[#070B14] focus-within:border-emerald-500 overflow-hidden">
              <span className="px-2.5 text-xs font-semibold text-slate-400">₹</span>
              <input
                type="number"
                min={50}
                max={500000}
                step={50}
                value={trailingBufferInput}
                onChange={(e) => setTrailingBufferInput(e.target.value)}
                className="w-full h-9 pr-3 text-xs font-mono font-semibold text-white tabular-nums bg-transparent focus:outline-none"
                required
              />
            </div>
          </div>
        )}
      </div>

      {/* Live Rule Preview & Save Button */}
      <div className="pt-2 border-t border-slate-800/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <p className="text-[11px] text-slate-400 leading-relaxed">
          Arms at <span className="font-mono text-white">{fmtInr(effectiveDailyTarget)}</span> → initial floor{' '}
          <span className="font-mono text-emerald-400">{fmtInr(previewInitialFloor)}</span>.{' '}
          {trailingMode === 'STEP'
            ? `Raises floor +${fmtInr(previewStepFloor)} for every +${fmtInr(previewStepTrigger)} above target.`
            : `Trails Peak MTM − ${fmtInr(previewTrailingBuffer)} (never moves downward).`}
        </p>
        <button
          type="submit"
          disabled={saving || loading}
          className="h-9 px-4 rounded-lg bg-orange-500 hover:bg-orange-400 text-slate-950 text-xs font-bold whitespace-nowrap cursor-pointer disabled:opacity-50 shrink-0 transition-colors"
        >
          {saving ? 'Saving...' : 'Save Profit Lock Rules'}
        </button>
      </div>

      {feedback && (
        <div
          className={`text-xs font-medium px-3 py-2 rounded-lg border ${
            feedback.type === 'success'
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
              : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
          }`}
        >
          {feedback.text}
        </div>
      )}
    </form>
  );
};
