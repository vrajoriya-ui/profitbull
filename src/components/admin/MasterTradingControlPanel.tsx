import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Clock,
  Crosshair,
  Database,
  KeyRound,
  Link2,
  Lock,
  Network,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  TrendingDown,
  TrendingUp,
  X,
  Zap,
} from 'lucide-react';
import {
  BrokerStaticIpVaultInput,
  BrokerStaticIpVaultPublic,
  GlobalTradingMode,
  GlobalTradingModeStatus,
  SystemTradingConfig,
  UnattendedSchedulerStatus,
} from '../../types/scanner';
import { authFetch, safeJsonResponse } from '../../utils/authClient';
import { TradingModeBadge } from '../TradingModeBadge';
import { ToggleSwitch, formatDateTimeShort } from './AdminConsoleShared';

export type MasterControlTab = 'entry' | 'strike' | 'exits' | 'risk' | 'vault';

interface MasterTradingControlPanelProps {
  isModal?: boolean;
  initialTab?: MasterControlTab;
  onClose?: () => void;
  globalModeStatus?: GlobalTradingModeStatus | null;
  activeGlobalMode?: GlobalTradingMode;
  switchingGlobalMode?: boolean;
  loadingGlobalMode?: boolean;
  globalModeError?: string | null;
  onVerifyApiAndIp?: () => void;
  onRequestGlobalModeChange?: (mode: GlobalTradingMode) => void;
  sessionMode?: 'LIVE' | 'REPLAY';
  onSetSessionMode?: (mode: 'LIVE' | 'REPLAY') => void;
  onNotify?: (type: 'success' | 'error', text: string) => void;
  onSaved?: (config: SystemTradingConfig) => void;
}

const TABS: Array<{ id: MasterControlTab; label: string; icon: React.ComponentType<{ size?: number; className?: string }> }> = [
  { id: 'entry', label: 'Entry & Filters', icon: SlidersHorizontal },
  { id: 'strike', label: 'Strike & Execution', icon: Crosshair },
  { id: 'exits', label: 'Exits & Trailing', icon: TrendingUp },
  { id: 'risk', label: 'Risk & Capital', icon: ShieldAlert },
  { id: 'vault', label: 'Broker & Static IP Vault', icon: KeyRound },
];

export const MasterTradingControlPanel: React.FC<MasterTradingControlPanelProps> = ({
  isModal = false,
  initialTab = 'entry',
  onClose,
  globalModeStatus: externalModeStatus,
  activeGlobalMode: externalActiveMode,
  switchingGlobalMode = false,
  loadingGlobalMode = false,
  globalModeError: externalModeError = null,
  onVerifyApiAndIp,
  onRequestGlobalModeChange,
  sessionMode,
  onSetSessionMode,
  onNotify,
  onSaved,
}) => {
  const [activeTab, setActiveTab] = useState<MasterControlTab>(initialTab);
  const [savedConfig, setSavedConfig] = useState<SystemTradingConfig | null>(null);
  const [draft, setDraft] = useState<SystemTradingConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [localSuccess, setLocalSuccess] = useState<string | null>(null);
  const [brokerVault, setBrokerVault] = useState<BrokerStaticIpVaultPublic | null>(null);
  const [schedulerStatus, setSchedulerStatus] = useState<UnattendedSchedulerStatus | null>(null);
  const [vaultDraft, setVaultDraft] = useState<BrokerStaticIpVaultInput>({
    clientId: '',
    apiKey: '',
    mpin: '',
    totpSecret: '',
    verifiedStaticIpv4: '',
    markStaticIpVerified: true,
  });
  const [runningAutoLogin, setRunningAutoLogin] = useState(false);

  // Standalone mode fallback when opened as modal outside System Settings
  const [internalModeStatus, setInternalModeStatus] = useState<GlobalTradingModeStatus | null>(null);
  const [internalModeBusy, setInternalModeBusy] = useState(false);
  const [internalModeError, setInternalModeError] = useState<string | null>(null);

  const modeStatus = externalModeStatus ?? internalModeStatus;
  const activeMode: GlobalTradingMode =
    externalActiveMode ?? modeStatus?.tradingMode ?? 'PAPER';
  const modeError = externalModeError ?? internalModeError;

  const loadConfig = useCallback(async (forceIpProbe = false) => {
    setLoading(true);
    setLocalError(null);
    try {
      const res = await authFetch('/api/admin/config');
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success || !json.config) {
        throw new Error(json?.error || 'Failed to load Master Trading Control Panel.');
      }
      setSavedConfig(json.config);
      setDraft(json.config);
      if (json.brokerVault) {
        setBrokerVault(json.brokerVault);
        setVaultDraft((prev) => ({
          ...prev,
          clientId: json.brokerVault.clientId || '',
          verifiedStaticIpv4: json.brokerVault.verifiedStaticIpv4 || '',
          apiKey: '',
          mpin: '',
          totpSecret: '',
          markStaticIpVerified: true,
        }));
      }
      if (json.schedulerStatus) {
        setSchedulerStatus(json.schedulerStatus);
      }
      if (json.globalTradingModeStatus) {
        setInternalModeStatus(json.globalTradingModeStatus);
      }
      if (forceIpProbe && !onVerifyApiAndIp) {
        const modeRes = await authFetch('/api/admin/trading-mode?forceIpProbe=true');
        const modeJson = await safeJsonResponse(modeRes);
        if (modeRes.ok && modeJson?.status) {
          setInternalModeStatus(modeJson.status);
        }
      }
    } catch (err: any) {
      setLocalError(err?.message || 'Unable to fetch persisted configuration.');
    } finally {
      setLoading(false);
    }
  }, [onVerifyApiAndIp]);

  useEffect(() => {
    loadConfig(false);
  }, [loadConfig]);

  useEffect(() => {
    if (!isModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && onClose) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isModal, onClose]);

  const hasUnsavedVaultChanges = useMemo(() => {
    if (!brokerVault) {
      return Boolean(
        vaultDraft.clientId?.trim() ||
          vaultDraft.apiKey?.trim() ||
          vaultDraft.mpin?.trim() ||
          vaultDraft.totpSecret?.trim() ||
          vaultDraft.verifiedStaticIpv4?.trim()
      );
    }
    return Boolean(
      (vaultDraft.clientId || '').trim().toUpperCase() !== (brokerVault.clientId || '').trim().toUpperCase() ||
        (vaultDraft.verifiedStaticIpv4 || '').trim() !== (brokerVault.verifiedStaticIpv4 || '').trim() ||
        Boolean(vaultDraft.apiKey?.trim()) ||
        Boolean(vaultDraft.mpin?.trim()) ||
        Boolean(vaultDraft.totpSecret?.trim())
    );
  }, [brokerVault, vaultDraft]);

  const hasUnsavedChanges = useMemo(() => {
    if (!savedConfig || !draft) return hasUnsavedVaultChanges;
    return JSON.stringify(savedConfig) !== JSON.stringify(draft) || hasUnsavedVaultChanges;
  }, [savedConfig, draft, hasUnsavedVaultChanges]);

  const updateField = <K extends keyof SystemTradingConfig>(
    key: K,
    value: SystemTradingConfig[K]
  ) => {
    setDraft((prev) => (prev ? { ...prev, [key]: value } : prev));
    setLocalSuccess(null);
  };

  const updateSegment = (
    segKey: keyof SystemTradingConfig['enabled_segments'],
    value: boolean
  ) => {
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            enabled_segments: {
              ...prev.enabled_segments,
              [segKey]: value,
            },
          }
        : prev
    );
    setLocalSuccess(null);
  };

  const handleStandaloneModeSwitch = async (nextMode: GlobalTradingMode) => {
    if (onRequestGlobalModeChange) {
      onRequestGlobalModeChange(nextMode);
      return;
    }
    if (nextMode === activeMode || internalModeBusy) return;
    setInternalModeBusy(true);
    setInternalModeError(null);
    try {
      const res = await authFetch('/api/admin/trading-mode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tradingMode: nextMode, confirmed: true }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        setInternalModeError(json?.error || `Failed to switch to ${nextMode} trading.`);
        return;
      }
      if (json.status) setInternalModeStatus(json.status);
      onNotify?.('success', json.message || `Master trading mode switched to ${nextMode}.`);
    } catch (err: any) {
      setInternalModeError(err?.message || 'Unable to change master trading mode.');
    } finally {
      setInternalModeBusy(false);
    }
  };

  const handleSaveAndApplyAll = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft || saving) return;
    setSaving(true);
    setLocalError(null);
    setLocalSuccess(null);
    try {
      const payload: Record<string, unknown> = {
        ...draft,
        auto_algo_enabled: draft.auto_trading_enabled,
      };
      if (hasUnsavedVaultChanges) {
        payload.brokerVault = {
          clientId: vaultDraft.clientId?.trim() || undefined,
          apiKey: vaultDraft.apiKey?.trim() || undefined,
          mpin: vaultDraft.mpin?.trim() || undefined,
          totpSecret: vaultDraft.totpSecret?.trim() || undefined,
          verifiedStaticIpv4: vaultDraft.verifiedStaticIpv4?.trim() || undefined,
          markStaticIpVerified: true,
        };
      }

      const res = await authFetch('/api/admin/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success || !json.config) {
        throw new Error(json?.error || 'Failed to save trading configuration.');
      }
      setSavedConfig(json.config);
      setDraft(json.config);
      if (json.brokerVault) {
        setBrokerVault(json.brokerVault);
        setVaultDraft({
          clientId: json.brokerVault.clientId || '',
          verifiedStaticIpv4: json.brokerVault.verifiedStaticIpv4 || '',
          apiKey: '',
          mpin: '',
          totpSecret: '',
          markStaticIpVerified: true,
        });
      }
      if (json.schedulerStatus) {
        setSchedulerStatus(json.schedulerStatus);
      }
      if (json.globalTradingModeStatus) {
        setInternalModeStatus(json.globalTradingModeStatus);
      }
      const msg =
        json.message ||
        'All settings saved to server database and applied across Paper & Live engines.';
      setLocalSuccess(msg);
      onNotify?.('success', msg);
      onSaved?.(json.config);
    } catch (err: any) {
      const msg = err?.message || 'Unable to save settings.';
      setLocalError(msg);
      onNotify?.('error', msg);
    } finally {
      setSaving(false);
    }
  };

  const handleRunTotpAutoLogin = async () => {
    if (runningAutoLogin) return;
    setRunningAutoLogin(true);
    setLocalError(null);
    setLocalSuccess(null);
    try {
      const res = await authFetch('/api/admin/broker-vault/auto-login', {
        method: 'POST',
      });
      const json = await safeJsonResponse(res);
      if (json?.brokerVault) {
        setBrokerVault(json.brokerVault);
      }
      if (json?.schedulerStatus) {
        setSchedulerStatus(json.schedulerStatus);
      }
      if (!res.ok || !json?.success) {
        throw new Error(json?.message || json?.error || 'TOTP Auto-Login failed.');
      }
      const msg = json.message || 'Angel One SmartAPI session refreshed via TOTP.';
      setLocalSuccess(msg);
      onNotify?.('success', msg);
      onVerifyApiAndIp?.();
    } catch (err: any) {
      const msg = err?.message || 'Unable to run TOTP auto-login.';
      setLocalError(msg);
      onNotify?.('error', msg);
    } finally {
      setRunningAutoLogin(false);
    }
  };

  const handleResetUnsaved = () => {
    if (savedConfig) {
      setDraft(savedConfig);
    }
    if (brokerVault) {
      setVaultDraft({
        clientId: brokerVault.clientId || '',
        verifiedStaticIpv4: brokerVault.verifiedStaticIpv4 || '',
        apiKey: '',
        mpin: '',
        totpSecret: '',
        markStaticIpVerified: true,
      });
    }
    setLocalError(null);
    setLocalSuccess(null);
  };

  const liveReadiness = modeStatus?.liveReadiness;
  const angelReady = Boolean(
    (liveReadiness?.angelConnected && liveReadiness?.angelAuthenticated) ||
      brokerVault?.hasActiveSessionTokens
  );
  const ipReady = Boolean(liveReadiness?.staticIpVerified || brokerVault?.staticIpVerified);

  const computedRiskInr = useMemo(() => {
    if (!draft) return 0;
    const byPct = Math.round((draft.account_capital_inr * draft.risk_per_trade_pct) / 100);
    return Math.min(byPct, draft.max_risk_per_trade_inr);
  }, [draft]);

  const computedProfitLockTriggerInr = useMemo(() => {
    if (!draft) return 0;
    return Math.round((draft.account_capital_inr * draft.daily_profit_lock_trigger_pct) / 100);
  }, [draft]);

  const panelBody = (
    <form
      onSubmit={handleSaveAndApplyAll}
      className={`bg-[#0B1221] border border-slate-800 rounded-xl overflow-hidden flex flex-col ${
        isModal ? 'w-full max-w-5xl max-h-[90vh] shadow-2xl' : 'w-full'
      }`}
    >
      {/* Top Header */}
      <div className="px-5 py-4 bg-[#080E1B] border-b border-slate-800 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="font-display text-base sm:text-lg font-bold text-white tracking-tight">
              Master Trading Control Panel
            </h2>
            <TradingModeBadge mode={activeMode} compact />
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-400">
            <span className="inline-flex items-center gap-1 text-emerald-400 font-medium">
              <Database size={11} />
              <span>Persisted in Server DB</span>
            </span>
            <span className="text-slate-600">·</span>
            <span>Active 24/7 Across Logouts</span>
            {savedConfig && (
              <>
                <span className="text-slate-600">·</span>
                <span className="font-mono tabular-nums text-slate-300">
                  v{savedConfig.version}
                </span>
                <span className="text-slate-600">·</span>
                <span>
                  Saved by <strong className="text-slate-200">{savedConfig.updatedBy}</strong>{' '}
                  {savedConfig.updatedAt ? `(${formatDateTimeShort(savedConfig.updatedAt)})` : ''}
                </span>
              </>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              onVerifyApiAndIp?.();
              loadConfig(true);
            }}
            disabled={loading || loadingGlobalMode}
            className="h-8 px-3 rounded-lg border border-slate-700 bg-[#0F182B] hover:bg-slate-800 text-xs font-medium text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50 transition-colors"
          >
            <RefreshCw size={12} className={loading || loadingGlobalMode ? 'animate-spin text-orange-400' : ''} />
            <span>Sync &amp; Verify</span>
          </button>
          {isModal && onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Master Trading Control Panel"
              className="h-8 w-8 rounded-lg border border-slate-700 bg-[#0F182B] hover:bg-slate-800 text-slate-300 hover:text-white inline-flex items-center justify-center cursor-pointer transition-colors"
            >
              <X size={15} />
            </button>
          )}
        </div>
      </div>

      {/* Master Paper / Live Mode Bar */}
      <div className="px-5 py-3 bg-[#09101F] border-b border-slate-800/90 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div
          className="grid grid-cols-2 gap-2 sm:w-auto"
          role="radiogroup"
          aria-label="Master Auto Trading Mode"
        >
          <button
            type="button"
            role="radio"
            aria-checked={activeMode === 'PAPER'}
            disabled={switchingGlobalMode || internalModeBusy}
            onClick={() => handleStandaloneModeSwitch('PAPER')}
            className={`px-3.5 py-2 rounded-lg border text-left transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap ${
              activeMode === 'PAPER'
                ? 'border-amber-400/70 bg-amber-500/12 text-amber-200'
                : 'border-slate-800 bg-[#070D19] text-slate-400 hover:border-slate-700 hover:text-slate-200'
            }`}
          >
            <div className="text-xs font-bold flex items-center gap-2">
              <span
                className={`w-2 h-2 rounded-full ${
                  activeMode === 'PAPER' ? 'bg-amber-400' : 'bg-slate-600'
                }`}
              />
              <span>PAPER TRADING {activeMode === 'PAPER' ? '— ON' : ''}</span>
            </div>
          </button>

          <button
            type="button"
            role="radio"
            aria-checked={activeMode === 'LIVE'}
            disabled={switchingGlobalMode || internalModeBusy}
            onClick={() => handleStandaloneModeSwitch('LIVE')}
            className={`px-3.5 py-2 rounded-lg border text-left transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap ${
              activeMode === 'LIVE'
                ? 'border-emerald-400/70 bg-emerald-500/12 text-emerald-200'
                : 'border-slate-800 bg-[#070D19] text-slate-400 hover:border-slate-700 hover:text-slate-200'
            }`}
          >
            <div className="text-xs font-bold flex items-center gap-2">
              <span
                className={`w-2 h-2 rounded-full ${
                  activeMode === 'LIVE' ? 'bg-emerald-400' : 'bg-slate-600'
                }`}
              />
              <span>LIVE TRADING {activeMode === 'LIVE' ? '— ON' : ''}</span>
            </div>
          </button>
        </div>

        {/* Unboxed Inline Broker & Static IP Readiness Telemetry */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
          <div className="inline-flex items-center gap-1.5 text-slate-300">
            <Link2 size={13} className={angelReady ? 'text-emerald-400' : 'text-rose-400'} />
            <span>SmartAPI:</span>
            <span className={`font-mono font-semibold ${angelReady ? 'text-emerald-400' : 'text-rose-400'}`}>
              {liveReadiness ? (angelReady ? 'Connected' : 'Disconnected') : 'Checking'}
            </span>
          </div>
          <span className="text-slate-700 hidden sm:inline">·</span>
          <div className="inline-flex items-center gap-1.5 text-slate-300">
            <Network size={13} className={ipReady ? 'text-emerald-400' : 'text-rose-400'} />
            <span>Static IP:</span>
            <span className={`font-mono font-semibold ${ipReady ? 'text-emerald-400' : 'text-rose-400'}`}>
              {liveReadiness
                ? ipReady
                  ? liveReadiness.actualOutgoingIp || 'Verified'
                  : 'Pending'
                : 'Checking'}
            </span>
          </div>
        </div>
      </div>

      {/* Inline Status Alerts */}
      {(modeError || localError || localSuccess) && (
        <div className="px-5 pt-3 space-y-2">
          {modeError && (
            <div
              role="alert"
              className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200 flex items-start gap-2"
            >
              <ShieldAlert size={15} className="text-rose-400 shrink-0 mt-0.5" />
              <span>{modeError}</span>
            </div>
          )}
          {localError && (
            <div
              role="alert"
              className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200 flex items-start gap-2"
            >
              <ShieldAlert size={15} className="text-rose-400 shrink-0 mt-0.5" />
              <span>{localError}</span>
            </div>
          )}
          {localSuccess && (
            <div className="rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-200 flex items-center gap-2">
              <CheckCircle2 size={15} className="text-emerald-400 shrink-0" />
              <span>{localSuccess}</span>
            </div>
          )}
        </div>
      )}

      {/* 4 Clean Categorized Tabs */}
      <div
        role="tablist"
        aria-label="Master Trading Control Categories"
        className="px-5 pt-3 border-b border-slate-800 flex items-center gap-1 overflow-x-auto"
      >
        {TABS.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setActiveTab(tab.id)}
              className={`px-3.5 py-2.5 text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap shrink-0 border-b-2 transition-colors cursor-pointer ${
                active
                  ? 'border-orange-400 text-white bg-slate-900/40'
                  : 'border-transparent text-slate-400 hover:text-slate-200 hover:bg-slate-900/20'
              }`}
            >
              <Icon size={14} className={active ? 'text-orange-400' : 'text-slate-500'} />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Tab Content Area */}
      <div className={`p-5 space-y-5 ${isModal ? 'overflow-y-auto flex-1' : ''}`}>
        {loading || !draft ? (
          <div className="py-12 flex items-center justify-center gap-2 text-xs text-slate-400">
            <RefreshCw size={14} className="animate-spin text-orange-400" />
            <span>Loading persisted Master Trading Control Panel...</span>
          </div>
        ) : (
          <>
            {/* ===============================================================
                TAB 1: ENTRY & FILTERS
            =============================================================== */}
            {activeTab === 'entry' && (
              <div className="space-y-5">
                {/* Core Profit-Efficiency Entry Gates */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="rounded-lg border border-slate-800 bg-[#070D19] p-4 flex items-center justify-between gap-4">
                    <div>
                      <div className="text-xs font-semibold text-white">
                        Candle-Close Confirmation
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        Wait for 5m candle close before triggering Calls (close &gt; open) or Puts (close &lt; open).
                      </div>
                    </div>
                    <ToggleSwitch
                      checked={draft.require_candle_close_confirmation}
                      onChange={(v) => updateField('require_candle_close_confirmation', v)}
                      label="Candle-Close Confirmation"
                    />
                  </div>

                  <div className="rounded-lg border border-slate-800 bg-[#070D19] p-4 flex items-center justify-between gap-4">
                    <div>
                      <div className="text-xs font-semibold text-white">
                        Spot vs VWAP Alignment
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        Require Spot &gt; VWAP for Calls (CE) and Spot &lt; VWAP for Puts (PE).
                      </div>
                    </div>
                    <ToggleSwitch
                      checked={draft.require_vwap_alignment}
                      onChange={(v) => updateField('require_vwap_alignment', v)}
                      label="Spot vs VWAP Alignment"
                    />
                  </div>
                </div>

                {/* Trend Strength, Breakout Body & Momentum Thresholds */}
                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-3">
                    Momentum, Trend &amp; Breakout Quality
                  </h3>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3.5">
                    <label className="block">
                      <span className="block text-xs font-medium text-slate-300 mb-1">
                        ADX(14) Min Threshold
                      </span>
                      <input
                        type="number"
                        min={10}
                        max={45}
                        step={1}
                        value={draft.adx_min_threshold}
                        onChange={(e) => updateField('adx_min_threshold', Number(e.target.value) || 20)}
                        className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-orange-500"
                      />
                      <span className="block text-[10px] text-slate-500 mt-1">Default: &gt; 20</span>
                    </label>

                    <label className="block">
                      <span className="block text-xs font-medium text-slate-300 mb-1">
                        Breakout Body (× ATR14)
                      </span>
                      <input
                        type="number"
                        min={0.5}
                        max={3.0}
                        step={0.1}
                        value={draft.breakout_body_atr_multiplier}
                        onChange={(e) =>
                          updateField('breakout_body_atr_multiplier', Number(e.target.value) || 1.2)
                        }
                        className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-orange-500"
                      />
                      <span className="block text-[10px] text-slate-500 mt-1">Default: ≥ 1.2× ATR</span>
                    </label>

                    <label className="block">
                      <span className="block text-xs font-medium text-slate-300 mb-1">
                        Min Signal Score (/100)
                      </span>
                      <input
                        type="number"
                        min={60}
                        max={100}
                        step={1}
                        value={draft.min_signal_score}
                        onChange={(e) => updateField('min_signal_score', Number(e.target.value) || 80)}
                        className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-orange-500"
                      />
                      <span className="block text-[10px] text-slate-500 mt-1">High-conviction gate</span>
                    </label>

                    <label className="block">
                      <span className="block text-xs font-medium text-slate-300 mb-1">
                        Volume Surge (× Avg)
                      </span>
                      <input
                        type="number"
                        min={1.0}
                        max={5.0}
                        step={0.1}
                        value={draft.volume_surge_multiplier}
                        onChange={(e) =>
                          updateField('volume_surge_multiplier', Number(e.target.value) || 1.5)
                        }
                        className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-orange-500"
                      />
                      <span className="block text-[10px] text-slate-500 mt-1">10-candle volume ratio</span>
                    </label>
                  </div>

                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3.5 mt-3.5">
                    <label className="block">
                      <span className="block text-xs font-medium text-slate-300 mb-1">
                        Bullish RSI Min
                      </span>
                      <input
                        type="number"
                        min={40}
                        max={65}
                        value={draft.rsi_bullish_min}
                        onChange={(e) => updateField('rsi_bullish_min', Number(e.target.value) || 55)}
                        className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-orange-500"
                      />
                    </label>
                    <label className="block">
                      <span className="block text-xs font-medium text-slate-300 mb-1">
                        Bullish RSI Max
                      </span>
                      <input
                        type="number"
                        min={55}
                        max={85}
                        value={draft.rsi_bullish_max}
                        onChange={(e) => updateField('rsi_bullish_max', Number(e.target.value) || 68)}
                        className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-orange-500"
                      />
                    </label>
                    <label className="block">
                      <span className="block text-xs font-medium text-slate-300 mb-1">
                        Bearish RSI Min
                      </span>
                      <input
                        type="number"
                        min={15}
                        max={45}
                        value={draft.rsi_bearish_min}
                        onChange={(e) => updateField('rsi_bearish_min', Number(e.target.value) || 32)}
                        className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-orange-500"
                      />
                    </label>
                    <label className="block">
                      <span className="block text-xs font-medium text-slate-300 mb-1">
                        Bearish RSI Max
                      </span>
                      <input
                        type="number"
                        min={30}
                        max={60}
                        value={draft.rsi_bearish_max}
                        onChange={(e) => updateField('rsi_bearish_max', Number(e.target.value) || 45)}
                        className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-orange-500"
                      />
                    </label>
                  </div>
                </div>

                {/* Session Time-Window Blocking (IST) */}
                <div className="pt-4 border-t border-slate-800/80">
                  <div className="flex items-center gap-2 mb-3">
                    <Clock size={13} className="text-sky-400" />
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                      Session Time Windows &amp; Auto Square-Off (IST)
                    </h3>
                  </div>
                  <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3.5">
                    <label className="block">
                      <span className="block text-xs font-medium text-slate-300 mb-1">
                        Block Open From
                      </span>
                      <input
                        type="time"
                        value={draft.block_opening_start_ist}
                        onChange={(e) => updateField('block_opening_start_ist', e.target.value)}
                        className="w-full h-9 px-2.5 rounded-lg border border-slate-700 bg-[#070D19] text-xs font-mono text-white focus:outline-none focus:border-orange-500"
                      />
                    </label>
                    <label className="block">
                      <span className="block text-xs font-medium text-slate-300 mb-1">
                        Block Open Until
                      </span>
                      <input
                        type="time"
                        value={draft.block_opening_end_ist}
                        onChange={(e) => updateField('block_opening_end_ist', e.target.value)}
                        className="w-full h-9 px-2.5 rounded-lg border border-slate-700 bg-[#070D19] text-xs font-mono text-white focus:outline-none focus:border-orange-500"
                      />
                    </label>
                    <label className="block">
                      <span className="block text-xs font-medium text-slate-300 mb-1">
                        NSE Last Entry
                      </span>
                      <input
                        type="time"
                        value={draft.nse_last_entry_time_ist}
                        onChange={(e) => updateField('nse_last_entry_time_ist', e.target.value)}
                        className="w-full h-9 px-2.5 rounded-lg border border-slate-700 bg-[#070D19] text-xs font-mono text-white focus:outline-none focus:border-orange-500"
                      />
                    </label>
                    <label className="block">
                      <span className="block text-xs font-medium text-slate-300 mb-1">
                        MCX Last Entry
                      </span>
                      <input
                        type="time"
                        value={draft.mcx_last_entry_time_ist}
                        onChange={(e) => updateField('mcx_last_entry_time_ist', e.target.value)}
                        className="w-full h-9 px-2.5 rounded-lg border border-slate-700 bg-[#070D19] text-xs font-mono text-white focus:outline-none focus:border-orange-500"
                      />
                    </label>
                    <label className="block">
                      <span className="block text-xs font-medium text-slate-300 mb-1">
                        NSE Square-Off
                      </span>
                      <input
                        type="time"
                        value={draft.auto_square_off_time_ist}
                        onChange={(e) => updateField('auto_square_off_time_ist', e.target.value)}
                        className="w-full h-9 px-2.5 rounded-lg border border-slate-700 bg-[#070D19] text-xs font-mono text-white focus:outline-none focus:border-orange-500"
                      />
                    </label>
                    <label className="block">
                      <span className="block text-xs font-medium text-slate-300 mb-1">
                        MCX Square-Off
                      </span>
                      <input
                        type="time"
                        value={draft.mcx_square_off_time_ist}
                        onChange={(e) => updateField('mcx_square_off_time_ist', e.target.value)}
                        className="w-full h-9 px-2.5 rounded-lg border border-slate-700 bg-[#070D19] text-xs font-mono text-white focus:outline-none focus:border-orange-500"
                      />
                    </label>
                  </div>
                </div>

                {/* Enabled Market Segments */}
                <div className="pt-4 border-t border-slate-800/80">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-3">
                    Enabled Market Segments
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    {(
                      [
                        ['NIFTY', 'NIFTY 50 Options'],
                        ['BANKNIFTY', 'BANK NIFTY Options'],
                        ['SENSEX', 'SENSEX Options'],
                        ['FINNIFTY', 'FINNIFTY Options'],
                        ['FO_STOCKS', 'NSE F&O Stocks'],
                        ['MCX_COMMODITY', 'MCX Commodities'],
                      ] as const
                    ).map(([key, label]) => (
                      <div
                        key={key}
                        className="rounded-lg border border-slate-800 bg-[#070D19] px-3.5 py-2.5 flex items-center justify-between gap-2"
                      >
                        <span className="text-xs font-medium text-slate-200">{label}</span>
                        <ToggleSwitch
                          checked={draft.enabled_segments[key]}
                          onChange={(v) => updateSegment(key, v)}
                          label={label}
                        />
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* ===============================================================
                TAB 2: STRIKE & EXECUTION
            =============================================================== */}
            {activeTab === 'strike' && (
              <div className="space-y-5">
                {/* Strike & Delta Targeting */}
                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-3">
                    Option Strike Selection &amp; Expiry Rollover
                  </h3>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
                    <label className="block">
                      <span className="block text-xs font-medium text-slate-300 mb-1">
                        Strike Selection Policy
                      </span>
                      <select
                        value={draft.strike_selection_mode}
                        onChange={(e) =>
                          updateField(
                            'strike_selection_mode',
                            e.target.value as SystemTradingConfig['strike_selection_mode']
                          )
                        }
                        className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-xs text-white focus:outline-none focus:border-orange-500"
                      >
                        <option value="ATM_OR_1_ITM">ATM or 1-Strike ITM (Δ 0.50–0.60)</option>
                      </select>
                    </label>

                    <label className="block">
                      <span className="block text-xs font-medium text-slate-300 mb-1">
                        Target Delta Min
                      </span>
                      <input
                        type="number"
                        min={0.35}
                        max={0.75}
                        step={0.02}
                        value={draft.target_delta_min}
                        onChange={(e) => updateField('target_delta_min', Number(e.target.value) || 0.5)}
                        className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-orange-500"
                      />
                      <span className="block text-[10px] text-slate-500 mt-1">Default: 0.50</span>
                    </label>

                    <label className="block">
                      <span className="block text-xs font-medium text-slate-300 mb-1">
                        Target Delta Max
                      </span>
                      <input
                        type="number"
                        min={0.45}
                        max={0.85}
                        step={0.02}
                        value={draft.target_delta_max}
                        onChange={(e) => updateField('target_delta_max', Number(e.target.value) || 0.6)}
                        className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-orange-500"
                      />
                      <span className="block text-[10px] text-slate-500 mt-1">Default: 0.60</span>
                    </label>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 mt-3.5">
                    <div className="rounded-lg border border-slate-800 bg-[#070D19] p-3.5 flex items-center justify-between gap-3">
                      <div>
                        <div className="text-xs font-semibold text-white">
                          Expiry-Day Next-Week Rollover
                        </div>
                        <div className="text-[11px] text-slate-400 mt-0.5">
                          Automatically switch to next-week expiry after the cutoff time on expiry days.
                        </div>
                      </div>
                      <ToggleSwitch
                        checked={draft.expiry_rollover_to_next_week}
                        onChange={(v) => updateField('expiry_rollover_to_next_week', v)}
                        label="Expiry-Day Next-Week Rollover"
                      />
                    </div>

                    <label className="block rounded-lg border border-slate-800 bg-[#070D19] p-3.5">
                      <span className="block text-xs font-medium text-slate-300 mb-1">
                        Expiry Rollover Cutoff Time (IST)
                      </span>
                      <input
                        type="time"
                        value={draft.expiry_rollover_time_ist}
                        onChange={(e) => updateField('expiry_rollover_time_ist', e.target.value)}
                        className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#0B1221] text-sm font-mono text-white focus:outline-none focus:border-orange-500"
                      />
                    </label>
                  </div>
                </div>

                {/* Spread Filter & Limit-with-Chase Execution */}
                <div className="pt-4 border-t border-slate-800/80">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-3">
                    Spread Guard &amp; Limit-with-Chase Order Execution
                  </h3>
                  <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3.5">
                    <label className="block">
                      <span className="block text-xs font-medium text-slate-300 mb-1">
                        Max Bid-Ask Spread (%)
                      </span>
                      <input
                        type="number"
                        min={0.2}
                        max={5.0}
                        step={0.1}
                        value={draft.max_bid_ask_spread_pct}
                        onChange={(e) =>
                          updateField('max_bid_ask_spread_pct', Number(e.target.value) || 1.5)
                        }
                        className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-orange-500"
                      />
                      <span className="block text-[10px] text-slate-500 mt-1">Reject if &gt; 1.5%</span>
                    </label>

                    <label className="block">
                      <span className="block text-xs font-medium text-slate-300 mb-1">
                        Order Type
                      </span>
                      <select
                        value={draft.order_execution_type}
                        onChange={(e) =>
                          updateField(
                            'order_execution_type',
                            e.target.value as SystemTradingConfig['order_execution_type']
                          )
                        }
                        className="w-full h-9 px-2.5 rounded-lg border border-slate-700 bg-[#070D19] text-xs text-white focus:outline-none focus:border-orange-500"
                      >
                        <option value="LIMIT_WITH_CHASE">Limit-with-Chase</option>
                        <option value="MARKET">Market Order</option>
                      </select>
                    </label>

                    <label className="block">
                      <span className="block text-xs font-medium text-slate-300 mb-1">
                        Chase Offset (Ticks)
                      </span>
                      <input
                        type="number"
                        min={1}
                        max={10}
                        step={1}
                        value={draft.limit_chase_tick_offset}
                        onChange={(e) =>
                          updateField('limit_chase_tick_offset', Number(e.target.value) || 1)
                        }
                        className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-orange-500"
                      />
                      <span className="block text-[10px] text-slate-500 mt-1">Best Bid + 1 tick</span>
                    </label>

                    <label className="block">
                      <span className="block text-xs font-medium text-slate-300 mb-1">
                        Max Chase (%)
                      </span>
                      <input
                        type="number"
                        min={0.1}
                        max={2.0}
                        step={0.1}
                        value={draft.limit_chase_max_pct}
                        onChange={(e) =>
                          updateField('limit_chase_max_pct', Number(e.target.value) || 0.5)
                        }
                        className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-orange-500"
                      />
                      <span className="block text-[10px] text-slate-500 mt-1">Default: 0.5%</span>
                    </label>

                    <label className="block">
                      <span className="block text-xs font-medium text-slate-300 mb-1">
                        Chase Timeout (Sec)
                      </span>
                      <input
                        type="number"
                        min={1}
                        max={10}
                        step={1}
                        value={draft.limit_chase_timeout_sec}
                        onChange={(e) =>
                          updateField('limit_chase_timeout_sec', Number(e.target.value) || 2)
                        }
                        className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-orange-500"
                      />
                      <span className="block text-[10px] text-slate-500 mt-1">Default: 2s</span>
                    </label>
                  </div>
                </div>

                {/* Automation & Market Data Feed */}
                <div className="pt-4 border-t border-slate-800/80 grid grid-cols-1 md:grid-cols-3 gap-3.5">
                  <div className="rounded-lg border border-slate-800 bg-[#070D19] p-3.5 flex items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-semibold text-white">Auto Trading Engine</div>
                      <div className="text-[11px] text-slate-400">Execute qualified signals 24/7</div>
                    </div>
                    <ToggleSwitch
                      checked={draft.auto_trading_enabled}
                      onChange={(v) => updateField('auto_trading_enabled', v)}
                      label="Auto Trading Engine"
                    />
                  </div>

                  <div className="rounded-lg border border-slate-800 bg-[#070D19] p-3.5 flex items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-semibold text-white">Options Scanner</div>
                      <div className="text-[11px] text-slate-400">Scan NSE F&amp;O &amp; MCX chains</div>
                    </div>
                    <ToggleSwitch
                      checked={draft.scanner_enabled}
                      onChange={(v) => updateField('scanner_enabled', v)}
                      label="Options Scanner"
                    />
                  </div>

                  {sessionMode && onSetSessionMode && (
                    <div className="rounded-lg border border-slate-800 bg-[#070D19] p-3.5">
                      <label className="block text-[11px] font-medium text-slate-400 mb-1">
                        Market Data Feed
                      </label>
                      <select
                        value={sessionMode}
                        onChange={(e) => onSetSessionMode(e.target.value as 'LIVE' | 'REPLAY')}
                        className="w-full h-8 px-2.5 rounded-md border border-slate-700 bg-[#0B1221] text-xs text-white focus:outline-none focus:border-orange-500"
                      >
                        <option value="LIVE">Live NSE / MCX Market Feed</option>
                        <option value="REPLAY">Simulation Replay Mode</option>
                      </select>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* ===============================================================
                TAB 3: EXITS & TRAILING
            =============================================================== */}
            {activeTab === 'exits' && (
              <div className="space-y-5">
                {/* 4-Stage Summary Strip */}
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                  <div className="rounded-lg border border-slate-800 bg-[#070D19] p-3">
                    <div className="text-[10px] uppercase tracking-wider text-slate-400">Initial Stop</div>
                    <div className="mt-1 font-mono font-bold text-white tabular-nums">
                      {draft.initial_sl_atr_multiplier}× ATR(14)
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5">Volatility-adaptive SL</div>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-[#070D19] p-3">
                    <div className="text-[10px] uppercase tracking-wider text-slate-400">Stage 1 · Breakeven</div>
                    <div className="mt-1 font-mono font-bold text-emerald-400 tabular-nums">
                      At 1:{draft.breakeven_trigger_rr} R:R
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      SL → Entry + ₹{draft.breakeven_brokerage_buffer_inr} charges
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-[#070D19] p-3">
                    <div className="text-[10px] uppercase tracking-wider text-slate-400">Stage 2 · Partial Book</div>
                    <div className="mt-1 font-mono font-bold text-sky-400 tabular-nums">
                      Book {draft.partial_book_pct}% @ 1:{draft.partial_book_rr}
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      Trail rest via 9-EMA / {draft.chandelier_atr_multiplier}× ATR
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-[#070D19] p-3">
                    <div className="text-[10px] uppercase tracking-wider text-slate-400">Time-Based Exit</div>
                    <div className="mt-1 font-mono font-bold text-amber-300 tabular-nums">
                      {draft.time_exit_enabled
                        ? `${draft.time_exit_candles} Candles < +${draft.time_exit_min_rr}R`
                        : 'Disabled'}
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5">Cuts stagnant theta decay</div>
                  </div>
                </div>

                {/* Exit & Trailing Controls */}
                <div className="grid grid-cols-2 md:grid-cols-3 gap-3.5">
                  <label className="block">
                    <span className="block text-xs font-medium text-slate-300 mb-1">
                      Initial SL (× ATR14)
                    </span>
                    <input
                      type="number"
                      min={0.5}
                      max={3.5}
                      step={0.1}
                      value={draft.initial_sl_atr_multiplier}
                      onChange={(e) =>
                        updateField('initial_sl_atr_multiplier', Number(e.target.value) || 1.5)
                      }
                      className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-orange-500"
                    />
                    <span className="block text-[10px] text-slate-500 mt-1">Default: 1.5× ATR(14)</span>
                  </label>

                  <label className="block">
                    <span className="block text-xs font-medium text-slate-300 mb-1">
                      Breakeven Trigger (R:R)
                    </span>
                    <input
                      type="number"
                      min={0.5}
                      max={2.5}
                      step={0.1}
                      value={draft.breakeven_trigger_rr}
                      onChange={(e) =>
                        updateField('breakeven_trigger_rr', Number(e.target.value) || 1.0)
                      }
                      className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-orange-500"
                    />
                    <span className="block text-[10px] text-slate-500 mt-1">Default: 1:1 R:R</span>
                  </label>

                  <label className="block">
                    <span className="block text-xs font-medium text-slate-300 mb-1">
                      Brokerage &amp; Taxes Buffer (₹)
                    </span>
                    <input
                      type="number"
                      min={0}
                      max={500}
                      step={5}
                      value={draft.breakeven_brokerage_buffer_inr}
                      onChange={(e) =>
                        updateField('breakeven_brokerage_buffer_inr', Number(e.target.value) || 0)
                      }
                      className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-orange-500"
                    />
                    <span className="block text-[10px] text-slate-500 mt-1">Added above Entry at BE</span>
                  </label>

                  <label className="block">
                    <span className="block text-xs font-medium text-slate-300 mb-1">
                      Partial Profit Book (%)
                    </span>
                    <input
                      type="number"
                      min={25}
                      max={75}
                      step={5}
                      value={draft.partial_book_pct}
                      onChange={(e) => updateField('partial_book_pct', Number(e.target.value) || 50)}
                      className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-orange-500"
                    />
                    <span className="block text-[10px] text-slate-500 mt-1">Default: 50% quantity</span>
                  </label>

                  <label className="block">
                    <span className="block text-xs font-medium text-slate-300 mb-1">
                      Partial Book Target (R:R)
                    </span>
                    <input
                      type="number"
                      min={1.0}
                      max={4.0}
                      step={0.1}
                      value={draft.partial_book_rr}
                      onChange={(e) => updateField('partial_book_rr', Number(e.target.value) || 1.5)}
                      className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-orange-500"
                    />
                    <span className="block text-[10px] text-slate-500 mt-1">Default: 1:1.5 R:R</span>
                  </label>

                  <label className="block">
                    <span className="block text-xs font-medium text-slate-300 mb-1">
                      Chandelier Stop (× ATR14)
                    </span>
                    <input
                      type="number"
                      min={0.5}
                      max={3.0}
                      step={0.1}
                      value={draft.chandelier_atr_multiplier}
                      onChange={(e) =>
                        updateField('chandelier_atr_multiplier', Number(e.target.value) || 1.0)
                      }
                      className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-orange-500"
                    />
                    <span className="block text-[10px] text-slate-500 mt-1">Default: 1.0× ATR(14)</span>
                  </label>
                </div>

                {/* Runner Trail Mode + Time Exit */}
                <div className="pt-4 border-t border-slate-800/80 grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="rounded-lg border border-slate-800 bg-[#070D19] p-4 space-y-3">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <div className="text-xs font-semibold text-white">Runner Trailing Mode</div>
                        <div className="text-[11px] text-slate-400">
                          Applied to remaining {100 - draft.partial_book_pct}% after partial booking.
                        </div>
                      </div>
                      <ToggleSwitch
                        checked={draft.trailing_sl_enabled}
                        onChange={(v) => updateField('trailing_sl_enabled', v)}
                        label="Trailing Stop-Loss"
                      />
                    </div>
                    <select
                      value={draft.runner_trail_mode}
                      onChange={(e) =>
                        updateField(
                          'runner_trail_mode',
                          e.target.value as SystemTradingConfig['runner_trail_mode']
                        )
                      }
                      className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#0B1221] text-xs text-white focus:outline-none focus:border-orange-500"
                    >
                      <option value="EMA9_OR_CHANDELIER_1ATR">
                        9-EMA Candle-Close OR 1.0× ATR Chandelier Stop (Dual Guard)
                      </option>
                      <option value="5m_EMA_9">9-EMA Candle-Close Only</option>
                    </select>
                  </div>

                  <div className="rounded-lg border border-slate-800 bg-[#070D19] p-4 space-y-3">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <div className="text-xs font-semibold text-white">Time-Based Stagnation Exit</div>
                        <div className="text-[11px] text-slate-400">
                          Exit early if trade fails to reach +R target within candle window.
                        </div>
                      </div>
                      <ToggleSwitch
                        checked={draft.time_exit_enabled}
                        onChange={(v) => updateField('time_exit_enabled', v)}
                        label="Time-Based Exit"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <label className="block">
                        <span className="block text-[11px] text-slate-400 mb-1">Max Candles</span>
                        <input
                          type="number"
                          min={2}
                          max={30}
                          value={draft.time_exit_candles}
                          onChange={(e) =>
                            updateField('time_exit_candles', Number(e.target.value) || 8)
                          }
                          className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#0B1221] text-xs font-mono tabular-nums text-white focus:outline-none focus:border-orange-500"
                        />
                      </label>
                      <label className="block">
                        <span className="block text-[11px] text-slate-400 mb-1">Min Progress (+R)</span>
                        <input
                          type="number"
                          min={0.1}
                          max={2.0}
                          step={0.1}
                          value={draft.time_exit_min_rr}
                          onChange={(e) =>
                            updateField('time_exit_min_rr', Number(e.target.value) || 0.5)
                          }
                          className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#0B1221] text-xs font-mono tabular-nums text-white focus:outline-none focus:border-orange-500"
                        />
                      </label>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* ===============================================================
                TAB 4: RISK & CAPITAL
            =============================================================== */}
            {activeTab === 'risk' && (
              <div className="space-y-5">
                {/* Dynamic ATR Lot Sizing & Capital */}
                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-3">
                    Dynamic ATR-Based Lot Sizing &amp; Hard Loss Cap
                  </h3>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3.5">
                    <label className="block">
                      <span className="block text-xs font-medium text-slate-300 mb-1">
                        Account Capital (₹)
                      </span>
                      <input
                        type="number"
                        min={10000}
                        step={10000}
                        value={draft.account_capital_inr}
                        onChange={(e) =>
                          updateField('account_capital_inr', Number(e.target.value) || 100000)
                        }
                        className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-orange-500"
                      />
                    </label>

                    <label className="block">
                      <span className="block text-xs font-medium text-slate-300 mb-1">
                        Risk Per Trade (%)
                      </span>
                      <input
                        type="number"
                        min={0.25}
                        max={5.0}
                        step={0.25}
                        value={draft.risk_per_trade_pct}
                        onChange={(e) =>
                          updateField('risk_per_trade_pct', Number(e.target.value) || 1.0)
                        }
                        className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-orange-500"
                      />
                      <span className="block text-[10px] text-emerald-400 font-mono mt-1">
                        Effective: ₹{computedRiskInr.toLocaleString('en-IN')} / trade
                      </span>
                    </label>

                    <label className="block">
                      <span className="block text-xs font-medium text-slate-300 mb-1">
                        Max Risk Cap / Trade (₹)
                      </span>
                      <input
                        type="number"
                        min={200}
                        step={100}
                        value={draft.max_risk_per_trade_inr}
                        onChange={(e) =>
                          updateField('max_risk_per_trade_inr', Number(e.target.value) || 1000)
                        }
                        className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-orange-500"
                      />
                    </label>

                    <label className="block">
                      <span className="block text-xs font-medium text-slate-300 mb-1">
                        Hard Daily Loss Cap (₹)
                      </span>
                      <input
                        type="number"
                        min={300}
                        step={250}
                        value={draft.daily_max_loss_inr}
                        onChange={(e) =>
                          updateField('daily_max_loss_inr', Number(e.target.value) || 2000)
                        }
                        className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-orange-500"
                      />
                    </label>
                  </div>
                </div>

                {/* Trailing Daily Profit Lock & Cooldowns */}
                <div className="pt-4 border-t border-slate-800/80">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-3">
                    Trailing Daily Profit Lock &amp; Loss Cooldown
                  </h3>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3.5">
                    <label className="block">
                      <span className="block text-xs font-medium text-slate-300 mb-1">
                        Profit Lock Trigger (%)
                      </span>
                      <input
                        type="number"
                        min={0.5}
                        max={20}
                        step={0.5}
                        value={draft.daily_profit_lock_trigger_pct}
                        onChange={(e) =>
                          updateField('daily_profit_lock_trigger_pct', Number(e.target.value) || 3.0)
                        }
                        className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-orange-500"
                      />
                      <span className="block text-[10px] text-emerald-400 font-mono mt-1">
                        Arms at +₹{computedProfitLockTriggerInr.toLocaleString('en-IN')}
                      </span>
                    </label>

                    <label className="block">
                      <span className="block text-xs font-medium text-slate-300 mb-1">
                        Protect Peak Profit (%)
                      </span>
                      <input
                        type="number"
                        min={20}
                        max={90}
                        step={5}
                        value={draft.daily_profit_lock_protect_pct}
                        onChange={(e) =>
                          updateField('daily_profit_lock_protect_pct', Number(e.target.value) || 50)
                        }
                        className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-orange-500"
                      />
                      <span className="block text-[10px] text-slate-500 mt-1">
                        Default: 50% of intraday peak
                      </span>
                    </label>

                    <label className="block">
                      <span className="block text-xs font-medium text-slate-300 mb-1">
                        Consecutive Losses Trigger
                      </span>
                      <input
                        type="number"
                        min={1}
                        max={5}
                        step={1}
                        value={draft.max_consecutive_losses}
                        onChange={(e) =>
                          updateField('max_consecutive_losses', Number(e.target.value) || 2)
                        }
                        className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-orange-500"
                      />
                      <span className="block text-[10px] text-slate-500 mt-1">Default: 2 losses</span>
                    </label>

                    <label className="block">
                      <span className="block text-xs font-medium text-slate-300 mb-1">
                        2-Loss Cooldown (Min)
                      </span>
                      <input
                        type="number"
                        min={15}
                        max={240}
                        step={5}
                        value={draft.cooldown_after_2_losses_min}
                        onChange={(e) =>
                          updateField('cooldown_after_2_losses_min', Number(e.target.value) || 60)
                        }
                        className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-orange-500"
                      />
                      <span className="block text-[10px] text-slate-500 mt-1">Default: 60 minutes</span>
                    </label>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 mt-3.5">
                    <label className="block">
                      <span className="block text-xs font-medium text-slate-300 mb-1">
                        Max Trades / Day
                      </span>
                      <input
                        type="number"
                        min={1}
                        max={20}
                        value={draft.max_trades_per_day}
                        onChange={(e) =>
                          updateField('max_trades_per_day', Number(e.target.value) || 3)
                        }
                        className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-orange-500"
                      />
                    </label>

                    <label className="block">
                      <span className="block text-xs font-medium text-slate-300 mb-1">
                        Max Open Positions
                      </span>
                      <input
                        type="number"
                        min={1}
                        max={5}
                        value={draft.max_open_positions}
                        onChange={(e) =>
                          updateField('max_open_positions', Number(e.target.value) || 3)
                        }
                        className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-orange-500"
                      />
                    </label>

                    <div className="rounded-lg border border-slate-800 bg-[#070D19] px-3 py-2 flex items-center justify-between gap-2">
                      <div>
                        <div className="text-xs font-semibold text-white">No Averaging</div>
                        <div className="text-[10px] text-slate-400">Block recovery entries</div>
                      </div>
                      <ToggleSwitch
                        checked={draft.no_recovery_averaging}
                        onChange={(v) => updateField('no_recovery_averaging', v)}
                        label="No Averaging"
                      />
                    </div>
                  </div>
                </div>

                {/* Drawdown Trade Settings (Unified inside Risk & Capital) */}
                <div className="pt-4 border-t border-slate-800/80">
                  <div className="rounded-lg border border-slate-800 bg-[#070D19] p-4 space-y-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5">
                        <TrendingDown size={15} className="text-amber-400 shrink-0" />
                        <div>
                          <div className="text-xs font-semibold text-white">
                            Drawdown Trade Settings
                          </div>
                          <div className="text-[11px] text-slate-400">
                            Cap trade count and lot size automatically while trading during drawdown periods.
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-2.5">
                        <span
                          className={`text-[11px] font-mono font-bold uppercase ${
                            draft.drawdown_mode_enabled ? 'text-emerald-400' : 'text-slate-500'
                          }`}
                        >
                          {draft.drawdown_mode_enabled ? 'ACTIVE' : 'PAUSED'}
                        </span>
                        <ToggleSwitch
                          checked={draft.drawdown_mode_enabled}
                          onChange={(v) => updateField('drawdown_mode_enabled', v)}
                          label="Drawdown Trade Mode"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                      <label className="block">
                        <span className="block text-xs font-medium text-slate-300 mb-1">
                          Trade Count in Drawdown
                        </span>
                        <div className="relative">
                          <input
                            type="number"
                            min={1}
                            max={50}
                            value={draft.drawdown_trade_count}
                            onChange={(e) =>
                              updateField('drawdown_trade_count', Number(e.target.value) || 5)
                            }
                            className="w-full h-9 pl-3 pr-16 rounded-lg border border-slate-700 bg-[#0B1221] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-orange-500"
                          />
                          <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] text-slate-400 font-mono">
                            trades
                          </span>
                        </div>
                      </label>

                      <label className="block">
                        <span className="block text-xs font-medium text-slate-300 mb-1">
                          Lot Size in Drawdown
                        </span>
                        <div className="relative">
                          <input
                            type="number"
                            min={1}
                            max={50}
                            value={draft.drawdown_lot_size}
                            onChange={(e) =>
                              updateField('drawdown_lot_size', Number(e.target.value) || 1)
                            }
                            className="w-full h-9 pl-3 pr-14 rounded-lg border border-slate-700 bg-[#0B1221] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-orange-500"
                          />
                          <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] text-slate-400 font-mono">
                            lots
                          </span>
                        </div>
                      </label>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* ===============================================================
                TAB 5: BROKER & STATIC IP VAULT + UNATTENDED AUTO-SESSION
            =============================================================== */}
            {activeTab === 'vault' && (
              <div className="space-y-5">
                {/* One-Time Static IP & Auto-Session Summary Strip */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
                  <div className="rounded-lg border border-slate-800 bg-[#070D19] p-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                        One-Time Static IP
                      </span>
                      <Network
                        size={14}
                        className={brokerVault?.staticIpVerified ? 'text-emerald-400' : 'text-amber-400'}
                      />
                    </div>
                    <div className="mt-1.5 text-sm font-mono font-bold text-white tabular-nums">
                      {brokerVault?.verifiedStaticIpv4 || 'Not Configured'}
                    </div>
                    <div className="mt-1 text-[11px] text-slate-400">
                      {brokerVault?.staticIpVerified
                        ? `Verified permanently ${
                            brokerVault.verifiedAt
                              ? `(${formatDateTimeShort(brokerVault.verifiedAt)})`
                              : ''
                          }`
                        : 'Save IPv4 once to persist verification across logins'}
                    </div>
                  </div>

                  <div className="rounded-lg border border-slate-800 bg-[#070D19] p-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                        SmartAPI Auto-Session
                      </span>
                      <KeyRound
                        size={14}
                        className={
                          brokerVault?.hasActiveSessionTokens ? 'text-emerald-400' : 'text-slate-500'
                        }
                      />
                    </div>
                    <div className="mt-1.5 text-sm font-mono font-bold text-white">
                      {brokerVault?.hasActiveSessionTokens ? 'Active JWT Persisted' : 'Awaiting Login'}
                    </div>
                    <div className="mt-1 text-[11px] text-slate-400">
                      Daily auto-login: <strong className="text-slate-200">08:55 IST (Mon–Fri)</strong>
                    </div>
                  </div>

                  <div className="rounded-lg border border-slate-800 bg-[#070D19] p-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                        Unattended Worker
                      </span>
                      <Zap
                        size={14}
                        className={
                          schedulerStatus?.running && draft.auto_trading_enabled
                            ? 'text-emerald-400'
                            : 'text-slate-500'
                        }
                      />
                    </div>
                    <div className="mt-1.5 text-sm font-mono font-bold text-white">
                      {draft.auto_trading_enabled ? '24/7 Auto-Run ON' : 'Paused'}
                    </div>
                    <div className="mt-1 text-[11px] text-slate-400">
                      NSE 09:15–15:15 · MCX 09:00–23:15 IST
                    </div>
                  </div>
                </div>

                {/* Encrypted Angel One SmartAPI Credentials & Static IPv4 Form */}
                <div className="rounded-lg border border-slate-800 bg-[#070D19] p-4 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-3">
                    <div className="flex items-center gap-2">
                      <Lock size={14} className="text-orange-400" />
                      <div>
                        <h3 className="text-xs font-semibold text-white">
                          Angel One SmartAPI &amp; Static IP Vault
                        </h3>
                        <p className="text-[11px] text-slate-400">
                          Save once. Credentials are encrypted in the database and auto-refresh daily at 08:55 IST or on token expiry (AG8001).
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={handleRunTotpAutoLogin}
                      disabled={runningAutoLogin}
                      className="h-8 px-3 rounded-lg border border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 text-xs font-semibold text-emerald-300 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition-colors"
                    >
                      <RefreshCw size={12} className={runningAutoLogin ? 'animate-spin' : ''} />
                      <span>{runningAutoLogin ? 'Authenticating...' : 'Run TOTP Auto-Login Now'}</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
                    <label className="block">
                      <span className="block text-xs font-medium text-slate-300 mb-1">
                        Angel One Client ID
                      </span>
                      <input
                        type="text"
                        placeholder="e.g. A123456"
                        value={vaultDraft.clientId || ''}
                        onChange={(e) =>
                          setVaultDraft((prev) => ({ ...prev, clientId: e.target.value.toUpperCase() }))
                        }
                        className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#0B1221] text-sm font-mono text-white placeholder:text-slate-600 focus:outline-none focus:border-orange-500"
                      />
                    </label>

                    <label className="block">
                      <span className="block text-xs font-medium text-slate-300 mb-1">
                        SmartAPI Key{' '}
                        {brokerVault?.hasApiKey && (
                          <span className="text-[10px] font-mono text-emerald-400 ml-1">
                            Saved ({brokerVault.apiKeyMasked})
                          </span>
                        )}
                      </span>
                      <input
                        type="password"
                        autoComplete="new-password"
                        placeholder={
                          brokerVault?.hasApiKey ? 'Leave blank to keep saved key' : 'Enter SmartAPI Key'
                        }
                        value={vaultDraft.apiKey || ''}
                        onChange={(e) => setVaultDraft((prev) => ({ ...prev, apiKey: e.target.value }))}
                        className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#0B1221] text-sm font-mono text-white placeholder:text-slate-600 focus:outline-none focus:border-orange-500"
                      />
                    </label>

                    <label className="block">
                      <span className="block text-xs font-medium text-slate-300 mb-1">
                        MPIN{' '}
                        {brokerVault?.hasMpin && (
                          <span className="text-[10px] font-mono text-emerald-400 ml-1">Saved</span>
                        )}
                      </span>
                      <input
                        type="password"
                        autoComplete="new-password"
                        placeholder={brokerVault?.hasMpin ? 'Leave blank to keep saved MPIN' : '4-digit MPIN'}
                        value={vaultDraft.mpin || ''}
                        onChange={(e) => setVaultDraft((prev) => ({ ...prev, mpin: e.target.value }))}
                        className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#0B1221] text-sm font-mono text-white placeholder:text-slate-600 focus:outline-none focus:border-orange-500"
                      />
                    </label>

                    <label className="block md:col-span-2">
                      <span className="block text-xs font-medium text-slate-300 mb-1">
                        TOTP Secret Key (Base32){' '}
                        {brokerVault?.hasTotpSecret && (
                          <span className="text-[10px] font-mono text-emerald-400 ml-1">
                            Saved ({brokerVault.totpSecretMasked})
                          </span>
                        )}
                      </span>
                      <input
                        type="password"
                        autoComplete="new-password"
                        placeholder={
                          brokerVault?.hasTotpSecret
                            ? 'Leave blank to keep saved Base32 TOTP secret'
                            : 'Base32 TOTP secret string from Angel One authenticator setup'
                        }
                        value={vaultDraft.totpSecret || ''}
                        onChange={(e) =>
                          setVaultDraft((prev) => ({ ...prev, totpSecret: e.target.value.toUpperCase() }))
                        }
                        className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#0B1221] text-sm font-mono text-white placeholder:text-slate-600 focus:outline-none focus:border-orange-500"
                      />
                    </label>

                    <label className="block">
                      <span className="block text-xs font-medium text-slate-300 mb-1">
                        Verified Static IPv4
                      </span>
                      <input
                        type="text"
                        placeholder="e.g. 34.93.120.45"
                        value={vaultDraft.verifiedStaticIpv4 || ''}
                        onChange={(e) =>
                          setVaultDraft((prev) => ({
                            ...prev,
                            verifiedStaticIpv4: e.target.value.trim(),
                            markStaticIpVerified: true,
                          }))
                        }
                        className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#0B1221] text-sm font-mono tabular-nums text-white placeholder:text-slate-600 focus:outline-none focus:border-orange-500"
                      />
                    </label>
                  </div>

                  {/* Last Auto-Login Status Readout */}
                  {brokerVault && (
                    <div className="pt-3 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span>
                          Last Auto-Login:{' '}
                          <strong
                            className={
                              brokerVault.lastAutoLoginStatus === 'SUCCESS'
                                ? 'text-emerald-400'
                                : brokerVault.lastAutoLoginStatus === 'FAILED'
                                ? 'text-rose-400'
                                : 'text-slate-300'
                            }
                          >
                            {brokerVault.lastAutoLoginStatus}
                          </strong>
                        </span>
                        {brokerVault.lastAutoLoginAt && (
                          <span className="font-mono">
                            {formatDateTimeShort(brokerVault.lastAutoLoginAt)}
                          </span>
                        )}
                        {brokerVault.lastAutoLoginError && (
                          <span className="text-rose-300">{brokerVault.lastAutoLoginError}</span>
                        )}
                      </div>
                      {schedulerStatus && (
                        <span className="font-mono text-slate-500">
                          Worker ticks: {schedulerStatus.totalBackgroundTicks} · {schedulerStatus.istTime}
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {/* Unattended Background Execution Schedule */}
                <div className="rounded-lg border border-slate-800 bg-[#070D19] p-4 flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <div className="text-xs font-semibold text-white">
                      Unattended Market-Hours Execution (Runs While Logged Out)
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      Server worker automatically refreshes SmartAPI at 08:55 IST, scans NSE (09:15 IST) &amp; MCX (09:00 IST), and squares off open intraday positions at 15:15 IST (NSE) / 23:15 IST (MCX) even when all browser tabs are closed.
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={draft.auto_trading_enabled}
                    onChange={(v) => updateField('auto_trading_enabled', v)}
                    label="Unattended Auto-Algo Engine"
                  />
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Unified Atomic Save Footer */}
      <div className="px-5 py-3.5 bg-[#080E1B] border-t border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs text-slate-400">
          {hasUnsavedChanges ? (
            <>
              <Activity size={13} className="text-amber-400 shrink-0" />
              <span className="text-amber-200 font-medium">
                Unsaved changes — click Save &amp; Apply All Settings to propagate globally.
              </span>
            </>
          ) : (
            <>
              <ShieldCheck size={13} className="text-emerald-400 shrink-0" />
              <span>
                All Paper &amp; Live engines are synced to database v{savedConfig?.version ?? 1}.
              </span>
            </>
          )}
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={handleResetUnsaved}
            disabled={!hasUnsavedChanges || saving}
            className="h-9 px-3.5 rounded-lg border border-slate-700 bg-[#0F182B] hover:bg-slate-800 text-xs font-medium text-slate-300 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40 transition-colors"
          >
            <RotateCcw size={12} />
            <span>Reset</span>
          </button>

          <button
            type="submit"
            disabled={saving || loading || !draft}
            className="h-9 px-5 rounded-lg bg-orange-500 hover:bg-orange-400 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap transition-colors"
          >
            <Save size={13} />
            <span>{saving ? 'Saving & Applying...' : 'Save & Apply All Settings'}</span>
          </button>
        </div>
      </div>
    </form>
  );

  if (isModal) {
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Master Trading Control Panel"
        className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5"
        onClick={(e) => {
          if (e.target === e.currentTarget && onClose) onClose();
        }}
      >
        {panelBody}
      </div>
    );
  }

  return panelBody;
};
