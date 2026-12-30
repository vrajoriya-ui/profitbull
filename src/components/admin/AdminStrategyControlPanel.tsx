import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Database,
  Lock,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  TrendingUp,
  X,
} from 'lucide-react';
import {
  AdminStrategyInputs,
  computeAutoStrategyParameters,
  DEFAULT_ADMIN_STRATEGY_INPUTS,
  DEFAULT_GLOBAL_STRATEGY_CONFIG,
  GlobalStrategyConfig,
  MANAGED_ENGINE_SYMBOLS,
  ManagedEngineSymbol,
  resolveEffectiveDailyLossLimitInr,
  resolveRiskUnitInr,
  resolveSymbolEffectiveLotsAndSlippage,
  syncAdminInputsFromGlobalStrategy,
  TrailingSlMode,
  validateGlobalStrategyConfig,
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

export const AdminStrategyControlPanel: React.FC<AdminStrategyControlPanelProps> = ({
  onNotify,
}) => {
  const [globalCfg, setGlobalCfg] = useState<GlobalStrategyConfig>(DEFAULT_GLOBAL_STRATEGY_CONFIG);
  const [savedGlobalSnapshot, setSavedGlobalSnapshot] = useState<GlobalStrategyConfig>(
    DEFAULT_GLOBAL_STRATEGY_CONFIG
  );
  const [legacyInputs, setLegacyInputs] = useState<AdminStrategyInputs>(
    DEFAULT_ADMIN_STRATEGY_INPUTS
  );
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [updatedBy, setUpdatedBy] = useState<string>('system');
  const [sourceLabel, setSourceLabel] = useState<'Firestore' | 'Server' | 'Defaults'>('Defaults');
  const [toast, setToast] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [showSchemaPreview, setShowSchemaPreview] = useState<boolean>(false);
  const [confirmDisableLossModal, setConfirmDisableLossModal] = useState<boolean>(false);

  const showToast = useCallback(
    (type: 'success' | 'error', message: string) => {
      setToast({ type, message });
      onNotify?.(type, message);
    },
    [onNotify]
  );

  useEffect(() => {
    if (!toast || toast.type === 'error') return;
    const timer = window.setTimeout(() => setToast(null), 5000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const hydrateFromCloud = useCallback(async () => {
    setLoading(true);
    try {
      // 1. Hydrate directly from Firestore `admin_config/trading_strategy`
      const cloudDoc = await fetchAdminTradingStrategyFromFirestore();
      if (cloudDoc) {
        const gCfg = cloudDoc.global_strategy || DEFAULT_GLOBAL_STRATEGY_CONFIG;
        setLegacyInputs(cloudDoc.admin_inputs);
        setGlobalCfg(gCfg);
        setSavedGlobalSnapshot(gCfg);
        setUpdatedAt(cloudDoc.updated_at);
        setUpdatedBy(cloudDoc.updated_by || 'Admin');
        setSourceLabel('Firestore');

        // Keep backend mirror synchronized immediately across reloads/restarts
        void authFetch('/api/admin/trading-strategy', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            admin_inputs: cloudDoc.admin_inputs,
            global_strategy: gCfg,
            updated_at: cloudDoc.updated_at,
          }),
        }).catch(() => {});
        return;
      }

      // 2. Fallback to backend endpoint if Firestore doc hasn't been created yet
      const res = await authFetch('/api/admin/trading-strategy').catch(() => null);
      if (res && res.ok) {
        const json = await safeJsonResponse(res).catch(() => null);
        if (json?.strategy?.admin_inputs) {
          const gCfg: GlobalStrategyConfig =
            json.strategy.global_strategy || DEFAULT_GLOBAL_STRATEGY_CONFIG;
          setLegacyInputs(json.strategy.admin_inputs);
          setGlobalCfg(gCfg);
          setSavedGlobalSnapshot(gCfg);
          setUpdatedAt(json.strategy.updated_at || null);
          setUpdatedBy(json.strategy.updated_by || 'system');
          setSourceLabel(json.strategy.updated_at ? 'Server' : 'Defaults');
        }
      }
    } catch {
      // Keep defaults so Admin can configure & persist cleanly
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void hydrateFromCloud();
  }, [hydrateFromCloud]);

  const validation = useMemo(() => validateGlobalStrategyConfig(globalCfg), [globalCfg]);

  const syncedLegacyInputs = useMemo(
    () => syncAdminInputsFromGlobalStrategy(legacyInputs, globalCfg),
    [legacyInputs, globalCfg]
  );

  const autoComputed = useMemo(
    () => computeAutoStrategyParameters(syncedLegacyInputs),
    [syncedLegacyInputs]
  );

  const effectiveDailyLossInr = useMemo(
    () => resolveEffectiveDailyLossLimitInr(globalCfg),
    [globalCfg]
  );
  const riskUnitInr = useMemo(() => resolveRiskUnitInr(globalCfg), [globalCfg]);
  const profitLockTriggerInr = useMemo(
    () => Number((riskUnitInr * globalCfg.profitLockTriggerR).toFixed(2)),
    [riskUnitInr, globalCfg.profitLockTriggerR]
  );

  const hasUnsavedChanges = useMemo(
    () => JSON.stringify(globalCfg) !== JSON.stringify(savedGlobalSnapshot),
    [globalCfg, savedGlobalSnapshot]
  );

  const updateGlobal = <K extends keyof GlobalStrategyConfig>(
    field: K,
    value: GlobalStrategyConfig[K]
  ) => {
    setGlobalCfg((prev) => ({
      ...prev,
      [field]: value,
    }));
  };

  const updateSymbolOverride = (
    symbol: ManagedEngineSymbol,
    field: 'lotMultiplier' | 'maxSlippagePct',
    value: number
  ) => {
    setGlobalCfg((prev) => ({
      ...prev,
      symbolOverrides: {
        ...prev.symbolOverrides,
        [symbol]: {
          ...prev.symbolOverrides[symbol],
          [field]: value,
        },
      },
    }));
  };

  const handleToggleDailyLossLimit = (next: boolean) => {
    if (!next && globalCfg.enforceDailyLossLimit) {
      setConfirmDisableLossModal(true);
      return;
    }
    updateGlobal('enforceDailyLossLimit', next);
  };

  const handleResetDefaults = () => {
    setGlobalCfg({
      ...DEFAULT_GLOBAL_STRATEGY_CONFIG,
      symbolOverrides: {
        NIFTY: { ...DEFAULT_GLOBAL_STRATEGY_CONFIG.symbolOverrides.NIFTY },
        BANKNIFTY: { ...DEFAULT_GLOBAL_STRATEGY_CONFIG.symbolOverrides.BANKNIFTY },
        SENSEX: { ...DEFAULT_GLOBAL_STRATEGY_CONFIG.symbolOverrides.SENSEX },
        'NATURALGAS1!': { ...DEFAULT_GLOBAL_STRATEGY_CONFIG.symbolOverrides['NATURALGAS1!'] },
        'CRUDEOIL1!': { ...DEFAULT_GLOBAL_STRATEGY_CONFIG.symbolOverrides['CRUDEOIL1!'] },
      },
    });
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
      const savedDoc = await saveAdminTradingStrategyToFirestore(syncedLegacyInputs, globalCfg);

      try {
        await authFetch('/api/admin/trading-strategy', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            admin_inputs: savedDoc.admin_inputs,
            global_strategy: savedDoc.global_strategy,
            updated_at: savedDoc.updated_at,
          }),
        });
      } catch {
        // Firestore persistence already succeeded; live listener will sync backend
      }

      const appliedGlobal = savedDoc.global_strategy || globalCfg;
      setLegacyInputs(savedDoc.admin_inputs);
      setGlobalCfg(appliedGlobal);
      setSavedGlobalSnapshot(appliedGlobal);
      setUpdatedAt(savedDoc.updated_at);
      setUpdatedBy(savedDoc.updated_by);
      setSourceLabel('Firestore');

      window.dispatchEvent(
        new CustomEvent('profitbull:trading-strategy-updated', { detail: savedDoc })
      );

      showToast(
        'success',
        `Global Strategy & Risk Console saved to ${ADMIN_STRATEGY_PATH} and synced across NIFTY, BANKNIFTY, SENSEX, NATURALGAS1! & CRUDEOIL1!.`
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
        // Non-JSON error
      }
      showToast(
        'error',
        `Save failed (${code || 'error'}): ${message} | email: ${email || 'none'} | uid: ${uid || 'none'} | db: ${databaseId}`
      );
    } finally {
      setSaving(false);
    }
  };

  const liveFirestoreJsonPreview = useMemo(
    () =>
      JSON.stringify(
        {
          configKey: 'trading_strategy',
          global_strategy: globalCfg,
          admin_inputs: syncedLegacyInputs,
          auto_computed: autoComputed,
          updated_by: updatedBy,
          updated_at: updatedAt || '<SERVER_TIMESTAMP>',
        },
        null,
        2
      ),
    [globalCfg, syncedLegacyInputs, autoComputed, updatedBy, updatedAt]
  );

  return (
    <section
      aria-label="Global Strategy & Risk Console"
      className="rounded-xl bg-[#0A1120] border border-slate-800 overflow-hidden"
    >
      {/* Header */}
      <div className="px-5 py-4 border-b border-slate-800/90 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <SlidersHorizontal size={17} className="text-orange-400 shrink-0" />
            <h2 className="text-base font-semibold text-white tracking-tight">
              Global Strategy &amp; Risk Console
            </h2>
          </div>
          <p className="mt-1 text-xs text-slate-400">
            Single unified configuration persisted to Firestore and enforced across NIFTY,
            BANKNIFTY, SENSEX, NATURALGAS1!, and CRUDEOIL1!. Never resets on logout or Cloud Run restart.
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

      {/* Toast */}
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

      <form onSubmit={handleSaveAndApply} className="p-5 space-y-6">
        {/* MASTER SCOPE TOGGLE */}
        <div className="rounded-lg bg-[#070D19] border border-emerald-500/30 px-4 py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <ShieldCheck size={16} className="text-emerald-400 shrink-0" />
              <span>Apply to All Engines (NIFTY, BANKNIFTY, SENSEX, NATURALGAS1!, CRUDEOIL1!)</span>
            </div>
            <p className="mt-0.5 text-xs text-slate-400">
              Overrides duplicate per-engine risk and target settings so every webhook and auto
              execution engine enforces one consistent rulebook.
            </p>
          </div>
          <ToggleSwitch
            checked={globalCfg.applyToAllEngines}
            onChange={(next) => updateGlobal('applyToAllEngines', next)}
            label="Apply to All Engines (NIFTY, BANKNIFTY, SENSEX, NATURALGAS1!, CRUDEOIL1!)"
          />
        </div>

        {/* SECTION 1: TARGET & DAILY LOSS LIMIT CONTROLS */}
        <div className="space-y-4">
          <div className="flex items-center justify-between border-b border-slate-800/80 pb-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              1. Target, Daily Loss Limit &amp; Anti-Whipsaw Controls
            </h3>
            <span className="text-[11px] font-mono text-slate-400 tabular-nums">
              1R = {formatInr(riskUnitInr)}
            </span>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Disable Daily Profit Target Cap */}
            <div className="rounded-lg bg-slate-950/80 border border-slate-800 p-4 flex items-start justify-between gap-4">
              <div className="min-w-0">
                <div className="text-sm font-medium text-white flex items-center gap-1.5">
                  <TrendingUp size={14} className="text-emerald-400 shrink-0" />
                  <span>Disable Daily Profit Target Cap (Uncapped Upside)</span>
                </div>
                <p className="mt-1 text-xs text-slate-400">
                  {globalCfg.disableDailyTargetCap
                    ? 'ON: Winning trades are never blocked or closed by a hard daily target amount. Profits run via trailing profit-lock.'
                    : `OFF: New entries halt after hitting legacy target (${formatInr(syncedLegacyInputs.daily_profit_target)}).`}
                </p>
              </div>
              <ToggleSwitch
                checked={globalCfg.disableDailyTargetCap}
                onChange={(next) => updateGlobal('disableDailyTargetCap', next)}
                label="Disable Daily Profit Target Cap (Uncapped Upside)"
              />
            </div>

            {/* Enforce Daily Loss Limit */}
            <div className="rounded-lg bg-slate-950/80 border border-slate-800 p-4 space-y-3">
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-white flex items-center gap-1.5">
                    <ShieldAlert
                      size={14}
                      className={
                        globalCfg.enforceDailyLossLimit ? 'text-rose-400 shrink-0' : 'text-amber-400 shrink-0'
                      }
                    />
                    <span>Enforce Daily Loss Limit</span>
                  </div>
                  <p className="mt-0.5 text-xs text-slate-400">
                    {globalCfg.enforceDailyLossLimit
                      ? `Halts new entries if realized + open MTM minus charges <= -${formatInr(effectiveDailyLossInr)}.`
                      : 'WARNING: Daily loss circuit breaker is OFF. Entries will not halt on day loss.'}
                  </p>
                </div>
                <ToggleSwitch
                  checked={globalCfg.enforceDailyLossLimit}
                  onChange={handleToggleDailyLossLimit}
                  label="Enforce Daily Loss Limit"
                />
              </div>

              <div className="grid grid-cols-3 gap-2.5 pt-2 border-t border-slate-800/70">
                <div>
                  <label
                    htmlFor="gs-loss-mode"
                    className="block text-[11px] font-medium text-slate-400 mb-1"
                  >
                    Mode
                  </label>
                  <select
                    id="gs-loss-mode"
                    value={globalCfg.dailyLossLimitMode}
                    onChange={(e) =>
                      updateGlobal('dailyLossLimitMode', e.target.value as 'INR' | 'PCT')
                    }
                    className="w-full px-2.5 py-2 rounded-lg bg-[#070D19] border border-slate-800 text-xs text-white focus:outline-none focus:ring-2 focus:ring-orange-500/40"
                  >
                    <option value="INR">Fixed ₹</option>
                    <option value="PCT">% Capital</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="gs-loss-val"
                    className="block text-[11px] font-medium text-slate-400 mb-1"
                  >
                    {globalCfg.dailyLossLimitMode === 'INR' ? 'Max Daily Loss (₹)' : 'Max Loss (%)'}
                  </label>
                  <input
                    id="gs-loss-val"
                    type="number"
                    step="any"
                    min={globalCfg.dailyLossLimitMode === 'INR' ? 100 : 0.1}
                    max={globalCfg.dailyLossLimitMode === 'INR' ? 10000000 : 25}
                    value={
                      globalCfg.dailyLossLimitMode === 'INR'
                        ? Number.isFinite(globalCfg.dailyLossLimitInr)
                          ? globalCfg.dailyLossLimitInr
                          : ''
                        : Number.isFinite(globalCfg.dailyLossLimitPct)
                        ? globalCfg.dailyLossLimitPct
                        : ''
                    }
                    onChange={(e) =>
                      updateGlobal(
                        globalCfg.dailyLossLimitMode === 'INR'
                          ? 'dailyLossLimitInr'
                          : 'dailyLossLimitPct',
                        e.target.value === '' ? 0 : Number(e.target.value)
                      )
                    }
                    className="w-full px-2.5 py-2 rounded-lg bg-[#070D19] border border-slate-800 text-xs font-mono tabular-nums text-white focus:outline-none focus:ring-2 focus:ring-orange-500/40"
                  />
                </div>

                <div>
                  <label
                    htmlFor="gs-capital"
                    className="block text-[11px] font-medium text-slate-400 mb-1"
                  >
                    Capital (₹)
                  </label>
                  <input
                    id="gs-capital"
                    type="number"
                    step="any"
                    min={10000}
                    max={100000000}
                    value={Number.isFinite(globalCfg.capitalInr) ? globalCfg.capitalInr : ''}
                    onChange={(e) =>
                      updateGlobal('capitalInr', e.target.value === '' ? 0 : Number(e.target.value))
                    }
                    className="w-full px-2.5 py-2 rounded-lg bg-[#070D19] border border-slate-800 text-xs font-mono tabular-nums text-white focus:outline-none focus:ring-2 focus:ring-orange-500/40"
                  />
                </div>
              </div>
              {(validation.errors.dailyLossLimitInr ||
                validation.errors.dailyLossLimitPct ||
                validation.errors.capitalInr) && (
                <p className="text-[11px] text-rose-400">
                  {validation.errors.dailyLossLimitInr ||
                    validation.errors.dailyLossLimitPct ||
                    validation.errors.capitalInr}
                </p>
              )}
            </div>
          </div>

          {/* Global Trailing Profit-Lock + Anti-Whipsaw */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-7 rounded-lg bg-slate-950/80 border border-slate-800 p-4 space-y-3">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <div className="text-sm font-medium text-white">Global Trailing Profit-Lock</div>
                  <p className="mt-0.5 text-xs text-slate-400">
                    When net day MTM (after estimated charges buffer) exceeds{' '}
                    <span className="font-mono text-emerald-400">
                      +{globalCfg.profitLockTriggerR}R ({formatInr(profitLockTriggerInr)})
                    </span>
                    , trail &amp; lock{' '}
                    <span className="font-mono text-emerald-400">{globalCfg.profitLockPct}%</span>{' '}
                    of peak intraday profit.
                  </p>
                </div>
                <ToggleSwitch
                  checked={globalCfg.globalTrailingProfitLockEnabled}
                  onChange={(next) => updateGlobal('globalTrailingProfitLockEnabled', next)}
                  label="Global Trailing Profit-Lock"
                />
              </div>
              <div className="grid grid-cols-3 gap-2.5 pt-2 border-t border-slate-800/70">
                <div>
                  <label
                    htmlFor="gs-lock-r"
                    className="block text-[11px] font-medium text-slate-400 mb-1"
                  >
                    Trigger (+R)
                  </label>
                  <input
                    id="gs-lock-r"
                    type="number"
                    step="any"
                    min={0.5}
                    max={20}
                    value={
                      Number.isFinite(globalCfg.profitLockTriggerR)
                        ? globalCfg.profitLockTriggerR
                        : ''
                    }
                    onChange={(e) =>
                      updateGlobal(
                        'profitLockTriggerR',
                        e.target.value === '' ? 0 : Number(e.target.value)
                      )
                    }
                    className="w-full px-2.5 py-2 rounded-lg bg-[#070D19] border border-slate-800 text-xs font-mono tabular-nums text-white focus:outline-none focus:ring-2 focus:ring-orange-500/40"
                  />
                </div>
                <div>
                  <label
                    htmlFor="gs-lock-pct"
                    className="block text-[11px] font-medium text-slate-400 mb-1"
                  >
                    Lock Peak (%)
                  </label>
                  <input
                    id="gs-lock-pct"
                    type="number"
                    step="any"
                    min={10}
                    max={95}
                    value={Number.isFinite(globalCfg.profitLockPct) ? globalCfg.profitLockPct : ''}
                    onChange={(e) =>
                      updateGlobal(
                        'profitLockPct',
                        e.target.value === '' ? 0 : Number(e.target.value)
                      )
                    }
                    className="w-full px-2.5 py-2 rounded-lg bg-[#070D19] border border-slate-800 text-xs font-mono tabular-nums text-white focus:outline-none focus:ring-2 focus:ring-orange-500/40"
                  />
                </div>
                <div>
                  <label
                    htmlFor="gs-charges-pct"
                    className="block text-[11px] font-medium text-slate-400 mb-1"
                  >
                    Charges Buffer (%)
                  </label>
                  <input
                    id="gs-charges-pct"
                    type="number"
                    step="any"
                    min={0}
                    max={50}
                    value={
                      Number.isFinite(globalCfg.estimatedChargesBufferPct)
                        ? globalCfg.estimatedChargesBufferPct
                        : ''
                    }
                    onChange={(e) =>
                      updateGlobal(
                        'estimatedChargesBufferPct',
                        e.target.value === '' ? 0 : Number(e.target.value)
                      )
                    }
                    className="w-full px-2.5 py-2 rounded-lg bg-[#070D19] border border-slate-800 text-xs font-mono tabular-nums text-white focus:outline-none focus:ring-2 focus:ring-orange-500/40"
                  />
                </div>
              </div>
            </div>

            <div className="lg:col-span-5 rounded-lg bg-slate-950/80 border border-slate-800 p-4 space-y-3">
              <div>
                <div className="text-sm font-medium text-white">Anti-Whipsaw Protection</div>
                <p className="mt-0.5 text-xs text-slate-400">
                  Pauses new entries after consecutive stop-losses to prevent chop drawdown.
                </p>
              </div>
              <div className="grid grid-cols-2 gap-3 pt-2 border-t border-slate-800/70">
                <div>
                  <label
                    htmlFor="gs-max-sl"
                    className="block text-[11px] font-medium text-slate-400 mb-1"
                  >
                    Max Consecutive SLs
                  </label>
                  <input
                    id="gs-max-sl"
                    type="number"
                    step="any"
                    min={1}
                    max={10}
                    value={
                      Number.isFinite(globalCfg.maxConsecutiveSls)
                        ? globalCfg.maxConsecutiveSls
                        : ''
                    }
                    onChange={(e) =>
                      updateGlobal(
                        'maxConsecutiveSls',
                        e.target.value === '' ? 0 : Number(e.target.value)
                      )
                    }
                    className="w-full px-2.5 py-2 rounded-lg bg-[#070D19] border border-slate-800 text-xs font-mono tabular-nums text-white focus:outline-none focus:ring-2 focus:ring-orange-500/40"
                  />
                </div>
                <div>
                  <label
                    htmlFor="gs-cooldown"
                    className="block text-[11px] font-medium text-slate-400 mb-1"
                  >
                    Re-entry Cooldown (min)
                  </label>
                  <input
                    id="gs-cooldown"
                    type="number"
                    step="any"
                    min={0}
                    max={240}
                    value={
                      Number.isFinite(globalCfg.reentryCooldownMinutes)
                        ? globalCfg.reentryCooldownMinutes
                        : ''
                    }
                    onChange={(e) =>
                      updateGlobal(
                        'reentryCooldownMinutes',
                        e.target.value === '' ? 0 : Number(e.target.value)
                      )
                    }
                    className="w-full px-2.5 py-2 rounded-lg bg-[#070D19] border border-slate-800 text-xs font-mono tabular-nums text-white focus:outline-none focus:ring-2 focus:ring-orange-500/40"
                  />
                </div>
              </div>
              {(validation.errors.maxConsecutiveSls ||
                validation.errors.reentryCooldownMinutes) && (
                <p className="text-[11px] text-rose-400">
                  {validation.errors.maxConsecutiveSls || validation.errors.reentryCooldownMinutes}
                </p>
              )}
            </div>
          </div>
        </div>

        {/* SECTION 2: LOT SIZING & PER-SYMBOL OVERRIDES */}
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              2. Lot Sizing &amp; Per-Symbol Overrides
            </h3>
            <span className="text-[11px] text-slate-400 font-mono tabular-nums">
              Hard Cap: {syncedLegacyInputs.max_allowed_lots} lots
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label
                htmlFor="gs-lot-mode"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Sizing Mode
              </label>
              <select
                id="gs-lot-mode"
                value={globalCfg.lotSizingMode}
                onChange={(e) =>
                  updateGlobal('lotSizingMode', e.target.value as 'FIXED_LOTS' | 'RISK_PCT')
                }
                className="w-full px-3 py-2.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white focus:outline-none focus:ring-2 focus:ring-orange-500/40"
              >
                <option value="FIXED_LOTS">Fixed Base Lots</option>
                <option value="RISK_PCT">Risk % per Trade</option>
              </select>
            </div>
            <div>
              <label
                htmlFor="gs-base-lots"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Base Lots (per signal)
              </label>
              <input
                id="gs-base-lots"
                type="number"
                step="any"
                min={1}
                max={100}
                value={Number.isFinite(globalCfg.baseLots) ? globalCfg.baseLots : ''}
                onChange={(e) =>
                  updateGlobal('baseLots', e.target.value === '' ? 0 : Number(e.target.value))
                }
                className="w-full px-3 py-2.5 rounded-lg bg-slate-950 border border-slate-800 text-xs font-mono tabular-nums text-white focus:outline-none focus:ring-2 focus:ring-orange-500/40"
              />
            </div>
            <div>
              <label
                htmlFor="gs-risk-pct"
                className="flex items-center justify-between text-xs font-medium text-slate-300 mb-1.5"
              >
                <span>Risk % per Trade (1R)</span>
                <span className="text-[11px] font-mono text-emerald-400 tabular-nums">
                  {formatInr(riskUnitInr)}
                </span>
              </label>
              <input
                id="gs-risk-pct"
                type="number"
                step="any"
                min={0.1}
                max={10}
                value={Number.isFinite(globalCfg.riskPctPerTrade) ? globalCfg.riskPctPerTrade : ''}
                onChange={(e) =>
                  updateGlobal(
                    'riskPctPerTrade',
                    e.target.value === '' ? 0 : Number(e.target.value)
                  )
                }
                className="w-full px-3 py-2.5 rounded-lg bg-slate-950 border border-slate-800 text-xs font-mono tabular-nums text-white focus:outline-none focus:ring-2 focus:ring-orange-500/40"
              />
            </div>
          </div>

          <div className="rounded-lg border border-slate-800 overflow-x-auto bg-slate-950/60">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-800 bg-[#070D19] text-[11px] uppercase tracking-wider text-slate-400">
                  <th className="py-2.5 px-3.5 font-semibold">Engine Symbol</th>
                  <th className="py-2.5 px-3.5 font-semibold">Exchange</th>
                  <th className="py-2.5 px-3.5 font-semibold">Lot Multiplier</th>
                  <th className="py-2.5 px-3.5 font-semibold">Max Slippage (%)</th>
                  <th className="py-2.5 px-3.5 font-semibold">Effective Lots</th>
                  <th className="py-2.5 px-3.5 font-semibold text-right">Hard Square-Off</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {MANAGED_ENGINE_SYMBOLS.map((meta) => {
                  const ov = globalCfg.symbolOverrides[meta.key];
                  const eff = resolveSymbolEffectiveLotsAndSlippage(
                    globalCfg,
                    meta.key,
                    syncedLegacyInputs.max_allowed_lots
                  );
                  return (
                    <tr key={meta.key} className="hover:bg-slate-900/50 transition-colors">
                      <td className="py-2.5 px-3.5 font-mono font-semibold text-white">
                        {meta.label}
                      </td>
                      <td className="py-2.5 px-3.5 text-slate-400 font-mono">{meta.exchange}</td>
                      <td className="py-2 px-3.5">
                        <input
                          type="number"
                          step="any"
                          min={0.25}
                          max={10}
                          aria-label={`${meta.label} lot multiplier`}
                          value={Number.isFinite(ov.lotMultiplier) ? ov.lotMultiplier : ''}
                          onChange={(e) =>
                            updateSymbolOverride(
                              meta.key,
                              'lotMultiplier',
                              e.target.value === '' ? 0 : Number(e.target.value)
                            )
                          }
                          className="w-24 px-2.5 py-1.5 rounded bg-[#070D19] border border-slate-800 font-mono tabular-nums text-white focus:outline-none focus:ring-2 focus:ring-orange-500/40"
                        />
                      </td>
                      <td className="py-2 px-3.5">
                        <input
                          type="number"
                          step="any"
                          min={0.05}
                          max={5}
                          aria-label={`${meta.label} max slippage percent`}
                          value={Number.isFinite(ov.maxSlippagePct) ? ov.maxSlippagePct : ''}
                          onChange={(e) =>
                            updateSymbolOverride(
                              meta.key,
                              'maxSlippagePct',
                              e.target.value === '' ? 0 : Number(e.target.value)
                            )
                          }
                          className="w-24 px-2.5 py-1.5 rounded bg-[#070D19] border border-slate-800 font-mono tabular-nums text-white focus:outline-none focus:ring-2 focus:ring-orange-500/40"
                        />
                      </td>
                      <td className="py-2.5 px-3.5 font-mono tabular-nums text-emerald-400 font-semibold">
                        {eff.effectiveLots} {eff.effectiveLots === 1 ? 'lot' : 'lots'}
                      </td>
                      <td className="py-2.5 px-3.5 text-right font-mono tabular-nums text-slate-300">
                        {meta.exchange === 'MCX'
                          ? `${globalCfg.hardSquareOffMcxIst} IST`
                          : `${globalCfg.hardSquareOffIndexIst} IST`}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* SECTION 3: MAXIMIZED PROFIT TRADE MANAGEMENT */}
        <div className="space-y-4">
          <div className="border-b border-slate-800/80 pb-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              3. Maximized Profit Trade Management (All Engines)
            </h3>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {/* Initial Stop-Loss */}
            <div className="rounded-lg bg-slate-950/80 border border-slate-800 p-4 space-y-2.5">
              <div className="text-xs font-semibold text-white">Initial Stop-Loss</div>
              <p className="text-[11px] text-slate-400">ATR(14) 5m candle multiplier</p>
              <div className="flex items-center gap-2">
                <input
                  id="gs-init-atr"
                  type="number"
                  step="any"
                  min={0.5}
                  max={5}
                  aria-label="Initial Stop-Loss ATR multiplier"
                  value={
                    Number.isFinite(globalCfg.initialSlAtrMultiplier)
                      ? globalCfg.initialSlAtrMultiplier
                      : ''
                  }
                  onChange={(e) =>
                    updateGlobal(
                      'initialSlAtrMultiplier',
                      e.target.value === '' ? 0 : Number(e.target.value)
                    )
                  }
                  className="w-full px-2.5 py-2 rounded-lg bg-[#070D19] border border-slate-800 text-xs font-mono tabular-nums text-white focus:outline-none focus:ring-2 focus:ring-orange-500/40"
                />
                <span className="text-xs font-mono text-slate-400 shrink-0">× ATR</span>
              </div>
            </div>

            {/* Auto Breakeven */}
            <div className="rounded-lg bg-slate-950/80 border border-slate-800 p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-semibold text-white">Auto Breakeven</div>
                <ToggleSwitch
                  checked={globalCfg.autoBreakevenEnabled}
                  onChange={(next) => updateGlobal('autoBreakevenEnabled', next)}
                  label="Auto Breakeven at 1:1 R:R"
                />
              </div>
              <p className="text-[11px] text-slate-400">Moves SL to entry price at R:R</p>
              <div className="flex items-center gap-2">
                <span className="text-xs font-mono text-slate-400 shrink-0">1:</span>
                <input
                  type="number"
                  step="any"
                  min={0.3}
                  max={5}
                  aria-label="Auto Breakeven R:R trigger"
                  value={
                    Number.isFinite(globalCfg.breakevenTriggerRr)
                      ? globalCfg.breakevenTriggerRr
                      : ''
                  }
                  onChange={(e) =>
                    updateGlobal(
                      'breakevenTriggerRr',
                      e.target.value === '' ? 0 : Number(e.target.value)
                    )
                  }
                  className="w-full px-2.5 py-2 rounded-lg bg-[#070D19] border border-slate-800 text-xs font-mono tabular-nums text-white focus:outline-none focus:ring-2 focus:ring-orange-500/40"
                />
                <span className="text-xs font-mono text-slate-400 shrink-0">R:R</span>
              </div>
            </div>

            {/* Partial Profit Exit */}
            <div className="rounded-lg bg-slate-950/80 border border-slate-800 p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-semibold text-white">Partial Exit (Runner)</div>
                <ToggleSwitch
                  checked={globalCfg.partialExitEnabled}
                  onChange={(next) => updateGlobal('partialExitEnabled', next)}
                  label="Partial Profit Exit"
                />
              </div>
              <p className="text-[11px] text-slate-400">
                Book % qty; remaining runner has NO upper cap
              </p>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="number"
                  step="any"
                  min={10}
                  max={90}
                  aria-label="Partial exit percentage"
                  title="Book %"
                  value={Number.isFinite(globalCfg.partialExitPct) ? globalCfg.partialExitPct : ''}
                  onChange={(e) =>
                    updateGlobal(
                      'partialExitPct',
                      e.target.value === '' ? 0 : Number(e.target.value)
                    )
                  }
                  className="w-full px-2.5 py-2 rounded-lg bg-[#070D19] border border-slate-800 text-xs font-mono tabular-nums text-white focus:outline-none focus:ring-2 focus:ring-orange-500/40"
                />
                <input
                  type="number"
                  step="any"
                  min={0.5}
                  max={10}
                  aria-label="Partial exit R:R trigger"
                  title="At 1:X R:R"
                  value={
                    Number.isFinite(globalCfg.partialExitTriggerRr)
                      ? globalCfg.partialExitTriggerRr
                      : ''
                  }
                  onChange={(e) =>
                    updateGlobal(
                      'partialExitTriggerRr',
                      e.target.value === '' ? 0 : Number(e.target.value)
                    )
                  }
                  className="w-full px-2.5 py-2 rounded-lg bg-[#070D19] border border-slate-800 text-xs font-mono tabular-nums text-white focus:outline-none focus:ring-2 focus:ring-orange-500/40"
                />
              </div>
            </div>

            {/* Trailing Stop-Loss */}
            <div className="rounded-lg bg-slate-950/80 border border-slate-800 p-4 space-y-2.5">
              <div className="text-xs font-semibold text-white">Runner Trailing SL</div>
              <select
                aria-label="Trailing stop-loss mode"
                value={globalCfg.trailingSlMode}
                onChange={(e) =>
                  updateGlobal('trailingSlMode', e.target.value as TrailingSlMode)
                }
                className="w-full px-2.5 py-2 rounded-lg bg-[#070D19] border border-slate-800 text-xs text-white focus:outline-none focus:ring-2 focus:ring-orange-500/40"
              >
                <option value="ATR_OR_EMA9">ATR / 5m EMA 9</option>
                <option value="ATR">ATR(14) Only</option>
                <option value="EMA9">5m EMA 9 Only</option>
              </select>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  step="any"
                  min={0.5}
                  max={5}
                  aria-label="Trailing ATR multiplier"
                  value={
                    Number.isFinite(globalCfg.trailingAtrMultiplier)
                      ? globalCfg.trailingAtrMultiplier
                      : ''
                  }
                  onChange={(e) =>
                    updateGlobal(
                      'trailingAtrMultiplier',
                      e.target.value === '' ? 0 : Number(e.target.value)
                    )
                  }
                  className="w-full px-2.5 py-2 rounded-lg bg-[#070D19] border border-slate-800 text-xs font-mono tabular-nums text-white focus:outline-none focus:ring-2 focus:ring-orange-500/40"
                />
                <span className="text-xs font-mono text-slate-400 shrink-0">× ATR</span>
              </div>
            </div>
          </div>

          {/* Mandatory Safety Locks */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            <div className="rounded-lg bg-[#070D19] border border-slate-800 px-3.5 py-2.5 flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-slate-300">
                <Clock size={14} className="text-emerald-400 shrink-0" />
                NSE/BSE Hard Square-Off
              </span>
              <span className="font-mono font-semibold text-emerald-400">
                {globalCfg.hardSquareOffIndexIst} IST
              </span>
            </div>
            <div className="rounded-lg bg-[#070D19] border border-slate-800 px-3.5 py-2.5 flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-slate-300">
                <Clock size={14} className="text-emerald-400 shrink-0" />
                MCX Natural Gas Square-Off
              </span>
              <span className="font-mono font-semibold text-emerald-400">
                {globalCfg.hardSquareOffMcxIst} IST
              </span>
            </div>
            <div className="rounded-lg bg-[#070D19] border border-slate-800 px-3.5 py-2.5 flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-slate-300">
                <Lock size={14} className="text-emerald-400 shrink-0" />
                Fail-Closed &amp; Monotonic TSL
              </span>
              <span className="font-mono font-semibold text-emerald-400">ENFORCED</span>
            </div>
          </div>
        </div>

        {/* Action Row */}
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
                Save &amp; Apply Global Config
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

      {/* Confirmation Modal for Disabling Daily Loss Limit */}
      {confirmDisableLossModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="disable-loss-modal-title"
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
        >
          <div className="w-full max-w-md rounded-xl bg-[#0B1221] border border-rose-500/40 p-5 space-y-4">
            <div className="flex items-start gap-3">
              <AlertTriangle size={20} className="text-rose-400 shrink-0 mt-0.5" />
              <div>
                <h3 id="disable-loss-modal-title" className="text-sm font-semibold text-white">
                  Disable Daily Loss Limit?
                </h3>
                <p className="mt-1.5 text-xs text-slate-300 leading-relaxed">
                  Turning off <span className="font-semibold text-white">Enforce Daily Loss Limit</span>{' '}
                  removes the automated daily loss circuit breaker across NIFTY, BANKNIFTY, SENSEX,
                  and NATURALGAS1!, CRUDEOIL1!. Per-trade ATR Stop-Loss and mandatory hard square-off remain
                  active.
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConfirmDisableLossModal(false)}
                className="px-3.5 py-2 rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 text-xs font-medium text-slate-200 cursor-pointer"
              >
                Keep Limit ON
              </button>
              <button
                type="button"
                onClick={() => {
                  updateGlobal('enforceDailyLossLimit', false);
                  setConfirmDisableLossModal(false);
                }}
                className="px-3.5 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-xs font-semibold text-white cursor-pointer"
              >
                Confirm Disable
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
