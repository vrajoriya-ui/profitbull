import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Database,
  Lock,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import {
  AdminStrategyInputs,
  computeAutoStrategyParameters,
  DEFAULT_ADMIN_STRATEGY_INPUTS,
  getInstrumentPreset,
  STRATEGY_INSTRUMENT_PRESETS,
  StrategyInstrumentKey,
  validateAdminStrategyInputs,
} from '../../types/adminTradingStrategy';
import {
  ADMIN_STRATEGY_PATH,
  fetchAdminTradingStrategyFromFirestore,
  saveAdminTradingStrategyToFirestore,
} from '../../services/adminTradingStrategyService';
import { FIRESTORE_DATABASE_ID, firebaseAuth } from '../../services/firebaseConfigService';
import { authFetch, safeJsonResponse } from '../../utils/authClient';
import { formatDateTimeShort, formatInr, ToggleSwitch } from './AdminConsoleShared';

interface AdminStrategyControlPanelProps {
  onNotify?: (type: 'success' | 'error', text: string) => void;
}

const TARGET_PRESETS_INR = [2500, 5000, 10000, 25000] as const;

export const AdminStrategyControlPanel: React.FC<AdminStrategyControlPanelProps> = ({
  onNotify,
}) => {
  const [inputs, setInputs] = useState<AdminStrategyInputs>(DEFAULT_ADMIN_STRATEGY_INPUTS);
  const [savedSnapshot, setSavedSnapshot] = useState<AdminStrategyInputs>(
    DEFAULT_ADMIN_STRATEGY_INPUTS
  );
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [updatedBy, setUpdatedBy] = useState<string>('system');
  const [sourceLabel, setSourceLabel] = useState<'Firestore' | 'Server' | 'Defaults'>('Defaults');
  const [toast, setToast] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [showSchemaPreview, setShowSchemaPreview] = useState<boolean>(false);

  const showToast = useCallback((type: 'success' | 'error', message: string) => {
    setToast({ type, message });
    onNotify?.(type, message);
  }, [onNotify]);

  useEffect(() => {
    if (!toast || toast.type === 'error') return;
    const timer = window.setTimeout(() => setToast(null), 5000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const hydrateFromCloud = useCallback(async () => {
    setLoading(true);
    try {
      // 1. Hydrate directly from dedicated Firestore document (`admin_config/trading_strategy`)
      const cloudDoc = await fetchAdminTradingStrategyFromFirestore();
      if (cloudDoc) {
        setInputs(cloudDoc.admin_inputs);
        setSavedSnapshot(cloudDoc.admin_inputs);
        setUpdatedAt(cloudDoc.updated_at);
        setUpdatedBy(cloudDoc.updated_by || 'Admin');
        setSourceLabel('Firestore');

        // Keep backend engine store synchronized after page reload or container restart
        void authFetch('/api/admin/trading-strategy', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            admin_inputs: cloudDoc.admin_inputs,
            updated_at: cloudDoc.updated_at,
          }),
        }).catch(() => {});
        return;
      }

      // 2. Fallback to backend endpoint if Firestore document has not been created yet
      const res = await authFetch('/api/admin/trading-strategy').catch(() => null);
      if (res && res.ok) {
        const json = await safeJsonResponse(res).catch(() => null);
        if (json?.strategy?.admin_inputs) {
          setInputs(json.strategy.admin_inputs);
          setSavedSnapshot(json.strategy.admin_inputs);
          setUpdatedAt(json.strategy.updated_at || null);
          setUpdatedBy(json.strategy.updated_by || 'system');
          setSourceLabel(json.strategy.updated_at ? 'Server' : 'Defaults');
        }
      }
    } catch {
      // Non-fatal: keep defaults so Admin can configure and save immediately
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void hydrateFromCloud();
  }, [hydrateFromCloud]);

  const validation = useMemo(() => validateAdminStrategyInputs(inputs), [inputs]);

  const autoComputed = useMemo(() => {
    return computeAutoStrategyParameters(inputs);
  }, [inputs]);

  const hasUnsavedChanges = useMemo(() => {
    return JSON.stringify(inputs) !== JSON.stringify(savedSnapshot);
  }, [inputs, savedSnapshot]);

  const activePreset = useMemo(
    () => getInstrumentPreset(inputs.instrument),
    [inputs.instrument]
  );

  const rewardToRiskMultiple = useMemo(() => {
    const rr = Number(inputs.risk_reward_ratio);
    if (!Number.isFinite(rr) || rr <= 0) return '—';
    return `1:${(1 / rr).toFixed(2).replace(/\.00$/, '')}`;
  }, [inputs.risk_reward_ratio]);

  const updateField = <K extends keyof AdminStrategyInputs>(
    field: K,
    value: AdminStrategyInputs[K]
  ) => {
    setInputs((prev) => ({
      ...prev,
      [field]: value,
      monotonic_tsl_enforced: true,
    }));
  };

  const handleInstrumentChange = (nextKey: StrategyInstrumentKey) => {
    const preset = getInstrumentPreset(nextKey);
    setInputs((prev) => ({
      ...prev,
      instrument: nextKey,
      lot_size: preset.defaultLotSize,
      avg_target_points: preset.defaultAvgTargetPoints,
      monotonic_tsl_enforced: true,
    }));
  };

  const handleResetDefaults = () => {
    setInputs({ ...DEFAULT_ADMIN_STRATEGY_INPUTS });
  };

  const handleSaveAndApply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validation.valid) {
      const firstErr =
        Object.values(validation.errors)[0] || 'Please fix the highlighted validation errors.';
      showToast('error', firstErr);
      return;
    }

    setSaving(true);
    try {
      // Persist to dedicated Firestore document (`admin_config/trading_strategy`)
      const savedDoc = await saveAdminTradingStrategyToFirestore(inputs);

      // Apply validated strategy to the live backend store
      try {
        await authFetch('/api/admin/trading-strategy', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            admin_inputs: savedDoc.admin_inputs,
            updated_at: savedDoc.updated_at,
          }),
        });
      } catch {
        // Firestore persistence already succeeded; backend will re-hydrate on next sync
      }

      setInputs(savedDoc.admin_inputs);
      setSavedSnapshot(savedDoc.admin_inputs);
      setUpdatedAt(savedDoc.updated_at);
      setUpdatedBy(savedDoc.updated_by);
      setSourceLabel('Firestore');

      // Notify all Admin Settings tabs & lot displays immediately
      window.dispatchEvent(
        new CustomEvent('profitbull:trading-strategy-updated', {
          detail: savedDoc,
        })
      );

      showToast(
        'success',
        `Strategy saved to ${ADMIN_STRATEGY_PATH} (${savedDoc.admin_inputs.instrument} · Target ${formatInr(savedDoc.admin_inputs.daily_profit_target)} · ${savedDoc.auto_computed.calculated_lots} lots applied across Admin & all subscribers).`
      );
    } catch (err: any) {
      let code: string | null = err?.code != null ? String(err.code) : null;
      let message: string = err?.message || String(err || 'Unknown error');
      let email: string | null = firebaseAuth.currentUser?.email ?? null;
      let uid: string | null = firebaseAuth.currentUser?.uid ?? null;
      let databaseId: string = FIRESTORE_DATABASE_ID;
      try {
        const parsed = JSON.parse(message);
        if (parsed && typeof parsed === 'object') {
          if (parsed.code != null) code = String(parsed.code);
          if (typeof parsed.error === 'string') message = parsed.error;
          if (parsed.authInfo?.email !== undefined) email = parsed.authInfo.email;
          if (parsed.authInfo?.userId !== undefined) uid = parsed.authInfo.userId;
          if (typeof parsed.databaseId === 'string') databaseId = parsed.databaseId;
        }
      } catch {
        // Non-JSON error message
      }
      console.error('[AdminStrategyControlPanel] Save failed:', {
        code,
        message,
        email,
        uid,
        databaseId,
        path: ADMIN_STRATEGY_PATH,
      });
      const diag = `Save failed (${code || 'no-code'}): ${message} | email: ${email || 'none'} | uid: ${uid || 'none'} | db: ${databaseId}`;
      showToast('error', diag);
    } finally {
      setSaving(false);
    }
  };

  const liveFirestoreJsonPreview = useMemo(
    () =>
      JSON.stringify(
        {
          configKey: 'trading_strategy',
          admin_inputs: inputs,
          auto_computed: autoComputed,
          updated_by: updatedBy,
          updated_at: updatedAt || '<SERVER_TIMESTAMP>',
        },
        null,
        2
      ),
    [inputs, autoComputed, updatedBy, updatedAt]
  );

  return (
    <section
      aria-label="Admin Strategy Control Panel"
      className="rounded-xl bg-[#0A1120] border border-slate-800 overflow-hidden"
    >
      {/* Panel Header */}
      <div className="px-5 py-4 border-b border-slate-800/90 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <SlidersHorizontal size={17} className="text-orange-400 shrink-0" />
            <h2 className="text-base font-semibold text-white tracking-tight">
              Single-Point Admin Strategy Control Panel
            </h2>
          </div>
          <p className="mt-1 text-xs text-slate-400">
            Single Source of Truth for Trade Lots across Admin &amp; all synced subscribers. Set your
            Daily Profit Target (₹) — Gross Target, Auto Lot Size, Max Daily Loss, Stop-Loss Points,
            and Monotonic Trailing SL Triggers recalculate automatically.
          </p>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-400 font-mono tabular-nums">
            <span className="inline-flex items-center gap-1 text-slate-300">
              <Database size={11} className="text-emerald-400" />
              {ADMIN_STRATEGY_PATH}
            </span>
            <span aria-hidden="true">·</span>
            <span>Source: {sourceLabel}</span>
            <span aria-hidden="true">·</span>
            <span>
              Last updated: {updatedAt ? formatDateTimeShort(updatedAt) : 'Not saved yet'}
            </span>
            {hasUnsavedChanges && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-amber-400 font-sans font-medium">Unsaved changes</span>
              </>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void hydrateFromCloud()}
            disabled={loading || saving}
            className="px-3 py-2 rounded-lg border border-slate-700/80 bg-slate-900/70 hover:bg-slate-800 text-xs font-medium text-slate-200 inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
            Reload
          </button>
          <button
            type="button"
            onClick={handleResetDefaults}
            disabled={saving}
            className="px-3 py-2 rounded-lg border border-slate-700/80 bg-slate-900/70 hover:bg-slate-800 text-xs font-medium text-slate-300 inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <RotateCcw size={13} />
            Defaults
          </button>
        </div>
      </div>

      {/* Confirmation / Error Toast */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`mx-5 mt-4 rounded-lg px-4 py-3 border text-xs font-medium flex items-center justify-between gap-3 ${
            toast.type === 'success'
              ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-200'
              : 'bg-rose-500/10 border-rose-500/35 text-rose-200'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {toast.type === 'success' ? (
              <CheckCircle2 size={15} className="text-emerald-400 shrink-0" />
            ) : (
              <AlertTriangle size={15} className="text-rose-400 shrink-0" />
            )}
            <span className="break-words">{toast.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss message"
            className="p-1 rounded hover:bg-white/10 text-slate-300 hover:text-white cursor-pointer shrink-0"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Max Allowed Lots Cap Warning Banner */}
      {autoComputed.max_lots_cap_hit && (
        <div
          role="alert"
          className="mx-5 mt-4 rounded-lg px-4 py-3 border border-amber-500/40 bg-amber-500/10 text-amber-200 flex items-start gap-2.5 text-xs"
        >
          <AlertTriangle size={16} className="text-amber-400 shrink-0 mt-0.5" />
          <div className="min-w-0">
            <span className="font-semibold text-amber-300">
              Max Allowed Lots Safety Cap Reached ({autoComputed.calculated_lots} /{' '}
              {inputs.max_allowed_lots} lots):
            </span>{' '}
            Auto lot sizing has been clamped at your hard ceiling of{' '}
            <span className="font-mono tabular-nums font-semibold">
              {inputs.max_allowed_lots} lots
            </span>{' '}
            ({autoComputed.total_quantity.toLocaleString('en-IN')} qty). Lower your Daily Profit
            Target, increase Avg Target Points, or raise the Max Allowed Lots Cap if intended.
          </div>
        </div>
      )}

      <form onSubmit={handleSaveAndApply} className="p-5 space-y-6">
        {/* Primary Single-Point Input: Daily Profit Target (₹) */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-end pb-5 border-b border-slate-800/80">
          <div className="lg:col-span-6">
            <label
              htmlFor="strategy-daily-profit-target"
              className="block text-xs font-semibold text-slate-200 mb-1.5"
            >
              Daily Profit Target (₹) — Primary Control
            </label>
            <div className="relative">
              <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-orange-400 font-mono font-bold text-base">
                ₹
              </span>
              <input
                id="strategy-daily-profit-target"
                type="number"
                min={1}
                max={10000000}
                step={1}
                value={Number.isFinite(inputs.daily_profit_target) ? inputs.daily_profit_target : ''}
                onChange={(e) =>
                  updateField(
                    'daily_profit_target',
                    e.target.value === '' ? 0 : Number(e.target.value)
                  )
                }
                className={`w-full pl-8 pr-4 py-2.5 rounded-lg bg-slate-950 border text-lg font-mono font-bold tabular-nums text-white focus:outline-none focus:ring-2 transition-colors ${
                  validation.errors.daily_profit_target
                    ? 'border-rose-500/70 focus:ring-rose-500/40'
                    : 'border-orange-500/50 focus:ring-orange-500/40 focus:border-orange-400'
                }`}
              />
            </div>
            {validation.errors.daily_profit_target && (
              <p className="mt-1 text-xs text-rose-400">
                {validation.errors.daily_profit_target}
              </p>
            )}
          </div>

          <div className="lg:col-span-6">
            <span className="block text-xs font-medium text-slate-400 mb-1.5">
              Quick Target Presets
            </span>
            <div className="grid grid-cols-4 gap-2">
              {TARGET_PRESETS_INR.map((amount) => {
                const active = inputs.daily_profit_target === amount;
                return (
                  <button
                    key={amount}
                    type="button"
                    onClick={() => updateField('daily_profit_target', amount)}
                    className={`py-2.5 px-2 rounded-lg border text-xs font-mono font-semibold tabular-nums transition-colors cursor-pointer whitespace-nowrap ${
                      active
                        ? 'bg-orange-500/15 border-orange-500/60 text-orange-300'
                        : 'bg-slate-900/70 border-slate-800 text-slate-300 hover:border-slate-700 hover:text-white'
                    }`}
                  >
                    ₹{amount.toLocaleString('en-IN')}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Editable Strategy Configuration Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {/* Instrument Selector */}
          <div>
            <label
              htmlFor="strategy-instrument"
              className="flex items-center justify-between text-xs font-medium text-slate-300 mb-1.5"
            >
              <span>Instrument</span>
              <span className="text-[11px] text-slate-400">{activePreset.exchange}</span>
            </label>
            <select
              id="strategy-instrument"
              value={inputs.instrument}
              onChange={(e) => handleInstrumentChange(e.target.value as StrategyInstrumentKey)}
              className="w-full px-3 py-2.5 rounded-lg bg-slate-950 border border-slate-800 text-sm text-white focus:outline-none focus:ring-2 focus:ring-orange-500/40 focus:border-orange-400"
            >
              {STRATEGY_INSTRUMENT_PRESETS.map((preset) => (
                <option key={preset.key} value={preset.key} className="bg-slate-950 text-white">
                  {preset.label} ({preset.exchange})
                </option>
              ))}
            </select>
            {validation.errors.instrument && (
              <p className="mt-1 text-xs text-rose-400">{validation.errors.instrument}</p>
            )}
          </div>

          {/* Configurable Lot Size */}
          <div>
            <label
              htmlFor="strategy-lot-size"
              className="flex items-center justify-between text-xs font-medium text-slate-300 mb-1.5"
            >
              <span>Lot Size (Units / Lot)</span>
              <span className="text-[11px] text-slate-400 font-mono tabular-nums">
                Default {activePreset.defaultLotSize}
              </span>
            </label>
            <input
              id="strategy-lot-size"
              type="number"
              min={1}
              max={50000}
              step={1}
              value={Number.isFinite(inputs.lot_size) ? inputs.lot_size : ''}
              onChange={(e) =>
                updateField('lot_size', e.target.value === '' ? 0 : Number(e.target.value))
              }
              className={`w-full px-3 py-2.5 rounded-lg bg-slate-950 border text-sm font-mono tabular-nums text-white focus:outline-none focus:ring-2 ${
                validation.errors.lot_size
                  ? 'border-rose-500/70 focus:ring-rose-500/40'
                  : 'border-slate-800 focus:ring-orange-500/40 focus:border-orange-400'
              }`}
            />
            {validation.errors.lot_size && (
              <p className="mt-1 text-xs text-rose-400">{validation.errors.lot_size}</p>
            )}
          </div>

          {/* Avg Target Points per Trade */}
          <div>
            <label
              htmlFor="strategy-avg-points"
              className="flex items-center justify-between text-xs font-medium text-slate-300 mb-1.5"
            >
              <span>Avg Target Points / Trade</span>
              <span className="text-[11px] text-slate-400 font-mono tabular-nums">
                ₹{(inputs.lot_size * inputs.avg_target_points).toLocaleString('en-IN')}/lot
              </span>
            </label>
            <input
              id="strategy-avg-points"
              type="number"
              min={0.05}
              max={50000}
              step="any"
              value={Number.isFinite(inputs.avg_target_points) ? inputs.avg_target_points : ''}
              onChange={(e) =>
                updateField(
                  'avg_target_points',
                  e.target.value === '' ? 0 : Number(e.target.value)
                )
              }
              className={`w-full px-3 py-2.5 rounded-lg bg-slate-950 border text-sm font-mono tabular-nums text-white focus:outline-none focus:ring-2 ${
                validation.errors.avg_target_points
                  ? 'border-rose-500/70 focus:ring-rose-500/40'
                  : 'border-slate-800 focus:ring-orange-500/40 focus:border-orange-400'
              }`}
            />
            {validation.errors.avg_target_points && (
              <p className="mt-1 text-xs text-rose-400">{validation.errors.avg_target_points}</p>
            )}
          </div>

          {/* Risk-to-Reward Multiplier */}
          <div>
            <label
              htmlFor="strategy-rr"
              className="flex items-center justify-between text-xs font-medium text-slate-300 mb-1.5"
            >
              <span>Risk-to-Reward Multiplier</span>
              <span className="text-[11px] text-emerald-400 font-mono tabular-nums">
                {rewardToRiskMultiple} R:R
              </span>
            </label>
            <input
              id="strategy-rr"
              type="number"
              min={0.05}
              max={2.0}
              step={0.01}
              value={Number.isFinite(inputs.risk_reward_ratio) ? inputs.risk_reward_ratio : ''}
              onChange={(e) =>
                updateField(
                  'risk_reward_ratio',
                  e.target.value === '' ? 0 : Number(e.target.value)
                )
              }
              className={`w-full px-3 py-2.5 rounded-lg bg-slate-950 border text-sm font-mono tabular-nums text-white focus:outline-none focus:ring-2 ${
                validation.errors.risk_reward_ratio
                  ? 'border-rose-500/70 focus:ring-rose-500/40'
                  : 'border-slate-800 focus:ring-orange-500/40 focus:border-orange-400'
              }`}
            />
            {validation.errors.risk_reward_ratio && (
              <p className="mt-1 text-xs text-rose-400">{validation.errors.risk_reward_ratio}</p>
            )}
          </div>

          {/* Brokerage & Slippage Buffer % */}
          <div>
            <label
              htmlFor="strategy-charges-buffer"
              className="flex items-center justify-between text-xs font-medium text-slate-300 mb-1.5"
            >
              <span>Brokerage &amp; Slippage Buffer (%)</span>
              <span className="text-[11px] text-slate-400 font-mono tabular-nums">
                +{formatInr(autoComputed.gross_target - inputs.daily_profit_target)}
              </span>
            </label>
            <input
              id="strategy-charges-buffer"
              type="number"
              min={0}
              max={50}
              step="any"
              value={Number.isFinite(inputs.charges_buffer_pct) ? inputs.charges_buffer_pct : ''}
              onChange={(e) =>
                updateField(
                  'charges_buffer_pct',
                  e.target.value === '' ? 0 : Number(e.target.value)
                )
              }
              className={`w-full px-3 py-2.5 rounded-lg bg-slate-950 border text-sm font-mono tabular-nums text-white focus:outline-none focus:ring-2 ${
                validation.errors.charges_buffer_pct
                  ? 'border-rose-500/70 focus:ring-rose-500/40'
                  : 'border-slate-800 focus:ring-orange-500/40 focus:border-orange-400'
              }`}
            />
            {validation.errors.charges_buffer_pct && (
              <p className="mt-1 text-xs text-rose-400">{validation.errors.charges_buffer_pct}</p>
            )}
          </div>

          {/* Max Allowed Lots Cap & Min Signal Score */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="strategy-max-lots"
                className="block text-xs font-medium text-slate-300 mb-1.5 truncate"
              >
                Max Lots Cap
              </label>
              <input
                id="strategy-max-lots"
                type="number"
                min={1}
                max={500}
                step={1}
                value={Number.isFinite(inputs.max_allowed_lots) ? inputs.max_allowed_lots : ''}
                onChange={(e) =>
                  updateField(
                    'max_allowed_lots',
                    e.target.value === '' ? 0 : Number(e.target.value)
                  )
                }
                className={`w-full px-3 py-2.5 rounded-lg bg-slate-950 border text-sm font-mono tabular-nums text-white focus:outline-none focus:ring-2 ${
                  validation.errors.max_allowed_lots
                    ? 'border-rose-500/70 focus:ring-rose-500/40'
                    : 'border-slate-800 focus:ring-orange-500/40 focus:border-orange-400'
                }`}
              />
              {validation.errors.max_allowed_lots && (
                <p className="mt-1 text-[11px] text-rose-400">
                  {validation.errors.max_allowed_lots}
                </p>
              )}
            </div>

            <div>
              <label
                htmlFor="strategy-min-score"
                className="block text-xs font-medium text-slate-300 mb-1.5 truncate"
              >
                Min Score (%)
              </label>
              <input
                id="strategy-min-score"
                type="number"
                min={50}
                max={100}
                step={1}
                value={
                  Number.isFinite(inputs.min_signal_score_pct) ? inputs.min_signal_score_pct : ''
                }
                onChange={(e) =>
                  updateField(
                    'min_signal_score_pct',
                    e.target.value === '' ? 0 : Number(e.target.value)
                  )
                }
                className={`w-full px-3 py-2.5 rounded-lg bg-slate-950 border text-sm font-mono tabular-nums text-white focus:outline-none focus:ring-2 ${
                  validation.errors.min_signal_score_pct
                    ? 'border-rose-500/70 focus:ring-rose-500/40'
                    : 'border-slate-800 focus:ring-orange-500/40 focus:border-orange-400'
                }`}
              />
              {validation.errors.min_signal_score_pct && (
                <p className="mt-1 text-[11px] text-rose-400">
                  {validation.errors.min_signal_score_pct}
                </p>
              )}
            </div>
          </div>
        </div>

        {/* Real-Time Auto-Calculated Read-Only Preview Grid */}
        <div className="pt-5 border-t border-slate-800/80">
          <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
            <h3 className="text-xs font-semibold text-slate-200">
              Live Auto-Calculated Parameters (Read-Only Preview)
            </h3>
            <span className="text-[11px] text-slate-400">
              Recalculates instantaneously before persisting to Firestore
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-px bg-slate-800/80 border border-slate-800 rounded-lg overflow-hidden">
            {/* 1. Gross Target */}
            <div className="bg-slate-950/90 p-4">
              <div className="text-xs text-slate-400">Gross Target (incl. Charges Buffer)</div>
              <div className="mt-1 text-xl font-mono font-bold tabular-nums text-emerald-400">
                {formatInr(autoComputed.gross_target)}
              </div>
              <div className="mt-1 text-[11px] text-slate-500 font-mono tabular-nums">
                {formatInr(inputs.daily_profit_target)} × (1 + {inputs.charges_buffer_pct}%)
              </div>
            </div>

            {/* 2. Auto Lot Size */}
            <div className="bg-slate-950/90 p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-slate-400">Auto Lot Size</span>
                {autoComputed.max_lots_cap_hit && (
                  <span className="text-[11px] font-semibold text-amber-400 inline-flex items-center gap-1">
                    <AlertTriangle size={12} />
                    Cap Reached
                  </span>
                )}
              </div>
              <div
                className={`mt-1 text-xl font-mono font-bold tabular-nums ${
                  autoComputed.max_lots_cap_hit ? 'text-amber-300' : 'text-white'
                }`}
              >
                {autoComputed.calculated_lots}{' '}
                <span className="text-sm font-medium text-slate-400">
                  {autoComputed.calculated_lots === 1 ? 'Lot' : 'Lots'}
                </span>
              </div>
              <div className="mt-1 text-[11px] text-slate-500 font-mono tabular-nums">
                {autoComputed.total_quantity.toLocaleString('en-IN')} qty · Cap{' '}
                {inputs.max_allowed_lots} lots
              </div>
            </div>

            {/* 3. Max Daily Loss */}
            <div className="bg-slate-950/90 p-4">
              <div className="text-xs text-slate-400">Max Daily Loss (Circuit Breaker)</div>
              <div className="mt-1 text-xl font-mono font-bold tabular-nums text-rose-400">
                -{formatInr(autoComputed.max_daily_loss)}
              </div>
              <div className="mt-1 text-[11px] text-slate-500 font-mono tabular-nums">
                {formatInr(inputs.daily_profit_target)} × {inputs.risk_reward_ratio} ({rewardToRiskMultiple})
              </div>
            </div>

            {/* 4. SL Points per Trade */}
            <div className="bg-slate-950/90 p-4">
              <div className="text-xs text-slate-400">Stop-Loss Points / Trade</div>
              <div className="mt-1 text-xl font-mono font-bold tabular-nums text-slate-100">
                {autoComputed.sl_points_per_trade.toFixed(2)}{' '}
                <span className="text-sm font-medium text-slate-400">pts</span>
              </div>
              <div className="mt-1 text-[11px] text-slate-500 font-mono tabular-nums">
                Max Loss ÷ {autoComputed.total_quantity.toLocaleString('en-IN')} qty
              </div>
            </div>

            {/* 5. Breakeven Trigger P&L */}
            <div className="bg-slate-950/90 p-4">
              <div className="text-xs text-slate-400">Breakeven Trigger P&amp;L (45%)</div>
              <div className="mt-1 text-xl font-mono font-bold tabular-nums text-sky-300">
                +{formatInr(autoComputed.breakeven_trigger_pnl)}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">
                Moves SL to Entry Cost + Charges
              </div>
            </div>

            {/* 6. Profit Lock Trigger P&L */}
            <div className="bg-slate-950/90 p-4">
              <div className="text-xs text-slate-400">Profit Lock Trigger P&amp;L (75%)</div>
              <div className="mt-1 text-xl font-mono font-bold tabular-nums text-emerald-300">
                +{formatInr(autoComputed.profit_lock_trigger_pnl)}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">
                Tightens Monotonic Trailing SL
              </div>
            </div>
          </div>
        </div>

        {/* Fail-Closed Safeguards & Circuit Breakers */}
        <div className="pt-5 border-t border-slate-800/80 grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="flex items-center justify-between gap-3 py-2 px-3 rounded-lg bg-slate-950/70 border border-slate-800/80">
            <div className="min-w-0">
              <div className="text-xs font-medium text-slate-200">Pause After Daily Target</div>
              <div className="text-[11px] text-slate-400">
                Halt new entries once target locks
              </div>
            </div>
            <ToggleSwitch
              checked={inputs.pause_after_target}
              onChange={(next) => updateField('pause_after_target', next)}
              label="Pause after daily profit target"
            />
          </div>

          <div className="flex items-center justify-between gap-3 py-2 px-3 rounded-lg bg-slate-950/70 border border-slate-800/80">
            <div className="min-w-0">
              <div className="text-xs font-medium text-slate-200">Pause After Max Daily Loss</div>
              <div className="text-[11px] text-slate-400">
                Hard circuit breaker on loss limit
              </div>
            </div>
            <ToggleSwitch
              checked={inputs.pause_after_max_loss}
              onChange={(next) => updateField('pause_after_max_loss', next)}
              label="Pause after max daily loss"
            />
          </div>

          <div className="flex items-center justify-between gap-3 py-2 px-3 rounded-lg bg-slate-950/70 border border-slate-800/80">
            <div className="min-w-0">
              <div className="text-xs font-medium text-slate-200 inline-flex items-center gap-1.5">
                <ShieldCheck size={14} className="text-emerald-400 shrink-0" />
                Monotonic Trailing SL
              </div>
              <div className="text-[11px] text-slate-400">
                SL ratchets in trade favor only
              </div>
            </div>
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-400 shrink-0">
              <Lock size={12} />
              Enforced
            </span>
          </div>
        </div>

        {/* Action Row & Collapsible Firestore Document Schema Preview */}
        <div className="pt-4 border-t border-slate-800/80 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <button
            type="button"
            onClick={() => setShowSchemaPreview((prev) => !prev)}
            className="text-xs text-slate-400 hover:text-slate-200 inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap self-start sm:self-auto"
          >
            {showSchemaPreview ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            <span>
              {showSchemaPreview ? 'Hide' : 'Inspect'} Firestore JSON Document (
              {ADMIN_STRATEGY_PATH})
            </span>
          </button>

          <button
            type="submit"
            disabled={saving || !validation.valid}
            className="px-5 py-2.5 rounded-lg bg-orange-500 hover:bg-orange-400 text-slate-950 font-semibold text-xs inline-flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
          >
            {saving ? (
              <>
                <RefreshCw size={14} className="animate-spin" />
                Saving to Firestore...
              </>
            ) : (
              <>
                <Save size={14} />
                Save &amp; Apply Strategy
              </>
            )}
          </button>
        </div>

        {showSchemaPreview && (
          <div className="rounded-lg bg-slate-950 border border-slate-800 p-4 overflow-x-auto">
            <div className="text-[11px] text-slate-400 mb-2 font-mono">
              Firestore Document: {ADMIN_STRATEGY_PATH}
            </div>
            <pre className="text-xs font-mono text-slate-300 leading-relaxed tabular-nums">
              {liveFirestoreJsonPreview}
            </pre>
          </div>
        )}
      </form>
    </section>
  );
};
