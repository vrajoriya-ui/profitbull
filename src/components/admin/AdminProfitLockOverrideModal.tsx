import React, { useCallback, useEffect, useState } from 'react';
import { Globe2, Lock, RefreshCw, ShieldCheck, Target, X } from 'lucide-react';
import { IconBadge, PB_ICON_STROKE } from '../ui/PremiumIcon';
import { authFetch, safeJsonResponse } from '../../utils/authClient';
import {
  AdminGlobalTradingRules,
  DEFAULT_GLOBAL_TRADING_RULES,
  DEFAULT_SUBSCRIBER_PROFIT_LOCK_CONFIG,
  EffectiveProfitLockParameters,
  IntradayProfitLockState,
  ProfitLockTrailingMode,
  SubscriberTradingProfitLockConfig,
} from '../../types/profitLockTsl';
import {
  saveGlobalTradingRulesToFirestore,
  saveSubscriberProfitLockConfigToFirestore,
} from '../../services/profitLockFirestoreService';
import { getCurrentFirebaseAdminUser } from '../../services/firebaseConfigService';

export interface AdminProfitLockTargetSubscriber {
  subscriberId: string;
  label: string;
}

interface AdminProfitLockOverrideModalProps {
  isOpen: boolean;
  initialMode: 'SUBSCRIBER' | 'GLOBAL';
  subscriber: AdminProfitLockTargetSubscriber | null;
  onClose: () => void;
  onNotify: (type: 'success' | 'error', text: string) => void;
}

export const AdminProfitLockOverrideModal: React.FC<AdminProfitLockOverrideModalProps> = ({
  isOpen,
  initialMode,
  subscriber,
  onClose,
  onNotify,
}) => {
  const [activeTab, setActiveTab] = useState<'SUBSCRIBER' | 'GLOBAL'>(initialMode);
  const [loading, setLoading] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);

  // Global Defaults state (`adminConfig/globalTradingRules`)
  const [globalTarget, setGlobalTarget] = useState<string>('5000');
  const [globalSlippage, setGlobalSlippage] = useState<string>('100');
  const [globalMode, setGlobalMode] = useState<ProfitLockTrailingMode>('STEP');
  const [globalStepTrigger, setGlobalStepTrigger] = useState<string>('1000');
  const [globalStepFloor, setGlobalStepFloor] = useState<string>('500');
  const [globalTrailingBuffer, setGlobalTrailingBuffer] = useState<string>('1000');

  // Subscriber Override state (`users/{userId}/tradingConfig/default`)
  const [subDailyTarget, setSubDailyTarget] = useState<string>('5000');
  const [subSlippage, setSubSlippage] = useState<string>('100');
  const [subMode, setSubMode] = useState<ProfitLockTrailingMode>('STEP');
  const [subStepTrigger, setSubStepTrigger] = useState<string>('1000');
  const [subStepFloor, setSubStepFloor] = useState<string>('500');
  const [subTrailingBuffer, setSubTrailingBuffer] = useState<string>('1000');
  const [adminEnforcedTarget, setAdminEnforcedTarget] = useState<boolean>(false);
  const [adminOverrideTargetAmount, setAdminOverrideTargetAmount] = useState<string>('5000');
  const [effective, setEffective] = useState<EffectiveProfitLockParameters | null>(null);
  const [intradayState, setIntradayState] = useState<IntradayProfitLockState | null>(null);

  useEffect(() => {
    if (isOpen) {
      setActiveTab(subscriber ? initialMode : 'GLOBAL');
    }
  }, [isOpen, initialMode, subscriber]);

  const loadGlobalRules = useCallback(async () => {
    setLoading(true);
    try {
      const res = await authFetch('/api/admin/profit-lock/global');
      const json = await safeJsonResponse(res);
      if (res.ok && json?.success && json.globalConfig) {
        const g: AdminGlobalTradingRules = json.globalConfig;
        setGlobalTarget(String(g.defaultDailyTargetAmount ?? 5000));
        setGlobalSlippage(String(g.defaultSlippageBuffer ?? 100));
        setGlobalMode(g.defaultTrailingMode === 'FIXED_BUFFER' ? 'FIXED_BUFFER' : 'STEP');
        setGlobalStepTrigger(String(g.defaultStepTriggerIncrement ?? 1000));
        setGlobalStepFloor(String(g.defaultStepFloorIncrement ?? 500));
        setGlobalTrailingBuffer(String(g.defaultTrailingBuffer ?? 1000));
      }
    } catch {
      // Keep defaults
    } finally {
      setLoading(false);
    }
  }, []);

  const loadSubscriberRules = useCallback(async (subId: string) => {
    setLoading(true);
    try {
      const res = await authFetch(`/api/admin/profit-lock/subscriber/${encodeURIComponent(subId)}`);
      const json = await safeJsonResponse(res);
      if (res.ok && json?.success) {
        const u: SubscriberTradingProfitLockConfig =
          json.userConfig ?? DEFAULT_SUBSCRIBER_PROFIT_LOCK_CONFIG;
        const g: AdminGlobalTradingRules = json.globalConfig ?? DEFAULT_GLOBAL_TRADING_RULES;
        setSubDailyTarget(String(u.dailyTargetAmount ?? g.defaultDailyTargetAmount ?? 5000));
        setSubSlippage(String(u.slippageBuffer ?? g.defaultSlippageBuffer ?? 100));
        setSubMode(u.trailingMode === 'FIXED_BUFFER' ? 'FIXED_BUFFER' : 'STEP');
        setSubStepTrigger(String(u.stepTriggerIncrement ?? g.defaultStepTriggerIncrement ?? 1000));
        setSubStepFloor(String(u.stepFloorIncrement ?? g.defaultStepFloorIncrement ?? 500));
        setSubTrailingBuffer(String(u.trailingBuffer ?? g.defaultTrailingBuffer ?? 1000));
        setAdminEnforcedTarget(Boolean(u.adminEnforcedTarget));
        setAdminOverrideTargetAmount(
          String(u.adminOverrideTargetAmount ?? u.dailyTargetAmount ?? g.defaultDailyTargetAmount ?? 5000)
        );
        setEffective(json.effective ?? null);
        setIntradayState(json.intradayState ?? null);
      }
    } catch {
      // Keep defaults
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    if (activeTab === 'SUBSCRIBER' && subscriber?.subscriberId) {
      void loadSubscriberRules(subscriber.subscriberId);
    } else {
      void loadGlobalRules();
    }
  }, [isOpen, activeTab, subscriber, loadGlobalRules, loadSubscriberRules]);

  if (!isOpen) return null;

  const handleSaveGlobal = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payload = {
        defaultDailyTargetAmount: Number(globalTarget),
        defaultSlippageBuffer: Number(globalSlippage),
        defaultTrailingMode: globalMode,
        defaultStepTriggerIncrement: Number(globalStepTrigger),
        defaultStepFloorIncrement: Number(globalStepFloor),
        defaultTrailingBuffer: Number(globalTrailingBuffer),
      };
      const res = await authFetch('/api/admin/profit-lock/global', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Failed to update global trading rules.');
      }

      const fbUser = getCurrentFirebaseAdminUser();
      if (fbUser && fbUser.emailVerified && json.globalConfig) {
        saveGlobalTradingRulesToFirestore(json.globalConfig).catch(() => {});
      }

      onNotify(
        'success',
        `Global Profit Lock defaults updated (₹${Number(json.globalConfig?.defaultDailyTargetAmount ?? payload.defaultDailyTargetAmount).toLocaleString('en-IN')}, ${globalMode === 'FIXED_BUFFER' ? 'Fixed-Buffer' : 'Step-Trail'}).`
      );
      onClose();
    } catch (err: any) {
      onNotify('error', err?.message || 'Could not update global defaults.');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveSubscriber = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!subscriber?.subscriberId) return;
    setSaving(true);
    try {
      const payload = {
        dailyTargetAmount: Number(subDailyTarget),
        slippageBuffer: Number(subSlippage),
        trailingMode: subMode,
        stepTriggerIncrement: Number(subStepTrigger),
        stepFloorIncrement: Number(subStepFloor),
        trailingBuffer: Number(subTrailingBuffer),
        adminEnforcedTarget,
        adminOverrideTargetAmount: adminEnforcedTarget ? Number(adminOverrideTargetAmount) : null,
      };
      const res = await authFetch(
        `/api/admin/profit-lock/subscriber/${encodeURIComponent(subscriber.subscriberId)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }
      );
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Failed to update subscriber Profit Lock configuration.');
      }

      setEffective(json.effective ?? null);
      setIntradayState(json.intradayState ?? null);

      const fbUser = getCurrentFirebaseAdminUser();
      if (fbUser && fbUser.emailVerified && json.userConfig) {
        saveSubscriberProfitLockConfigToFirestore(subscriber.subscriberId, json.userConfig, true).catch(
          () => {}
        );
      }

      const effTarget = Number(json.effective?.effectiveDailyTarget ?? payload.dailyTargetAmount);
      onNotify(
        'success',
        `${subscriber.label}: Effective Daily Target ₹${effTarget.toLocaleString('en-IN')}${
          adminEnforcedTarget ? ' (Admin Override Enforced)' : ''
        }.`
      );
      onClose();
    } catch (err: any) {
      onNotify('error', err?.message || 'Could not save subscriber Profit Lock settings.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm">
      <div className="w-full max-w-xl bg-[#0c1426] border border-slate-800 rounded-2xl overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-800/80">
          <div className="flex items-center gap-3 min-w-0">
            <IconBadge
              icon={activeTab === 'SUBSCRIBER' ? Target : Globe2}
              tone="orange"
              size="md"
            />
            <div className="min-w-0">
              <h3 className="font-display text-base font-bold text-white truncate">
                {activeTab === 'SUBSCRIBER' && subscriber
                  ? `Profit Lock & TSL — ${subscriber.label}`
                  : 'Global Profit Lock & TSL Defaults'}
              </h3>
              <p className="text-xs text-slate-400">
                {activeTab === 'SUBSCRIBER'
                  ? 'Configure per-subscriber daily minimum profit lock, dynamic TSL, or Admin override.'
                  : 'Platform-wide defaults stored in adminConfig/globalTradingRules for subscribers.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Profit Lock modal"
            className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer transition-colors"
          >
            <X size={18} strokeWidth={PB_ICON_STROKE} />
          </button>
        </div>

        {/* Mode Switcher when opened with a Subscriber */}
        {subscriber && (
          <div className="px-5 pt-3.5 flex items-center gap-2 border-b border-slate-800/60 pb-3">
            <button
              type="button"
              onClick={() => setActiveTab('SUBSCRIBER')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                activeTab === 'SUBSCRIBER'
                  ? 'bg-orange-500 text-slate-950'
                  : 'bg-[#070B14] border border-slate-800 text-slate-300 hover:text-white'
              }`}
            >
              Subscriber Override
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('GLOBAL')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                activeTab === 'GLOBAL'
                  ? 'bg-orange-500 text-slate-950'
                  : 'bg-[#070B14] border border-slate-800 text-slate-300 hover:text-white'
              }`}
            >
              Global Defaults
            </button>
          </div>
        )}

        <div className="p-5 max-h-[76vh] overflow-y-auto">
          {loading ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-400">
              <RefreshCw size={14} className="animate-spin text-orange-400" />
              <span>Loading Profit Lock configuration...</span>
            </div>
          ) : activeTab === 'SUBSCRIBER' && subscriber ? (
            <form onSubmit={handleSaveSubscriber} className="space-y-4">
              {/* Live Intraday Readout */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 p-3.5 rounded-xl bg-[#070B14] border border-slate-800 text-xs">
                <div>
                  <div className="text-[10px] text-slate-500">Effective Target</div>
                  <div className="font-mono font-bold text-white mt-0.5">
                    ₹{(effective?.effectiveDailyTarget ?? Number(subDailyTarget) ?? 5000).toLocaleString('en-IN')}
                  </div>
                  <div className="text-[10px] text-slate-500 mt-0.5">
                    {effective?.isManagedByAdmin
                      ? 'Admin Override'
                      : 'Subscriber / Global'}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500">Lock Status</div>
                  <div
                    className={`font-semibold mt-0.5 ${
                      intradayState?.sessionLockedOut
                        ? 'text-amber-400'
                        : intradayState?.isProfitLocked
                        ? 'text-emerald-400'
                        : 'text-slate-300'
                    }`}
                  >
                    {intradayState?.sessionLockedOut
                      ? 'Locked Out'
                      : intradayState?.isProfitLocked
                      ? 'Profit Locked'
                      : 'Standby'}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500">Peak MTM</div>
                  <div className="font-mono font-semibold text-emerald-400 mt-0.5">
                    ₹{(intradayState?.peakMTM ?? 0).toLocaleString('en-IN')}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500">Active Floor</div>
                  <div className="font-mono font-semibold text-emerald-400 mt-0.5">
                    {intradayState?.activeProfitFloor != null
                      ? `₹${intradayState.activeProfitFloor.toLocaleString('en-IN')}`
                      : 'Not Armed'}
                  </div>
                </div>
              </div>

              {/* Admin Override Toggle Card */}
              <div className="p-3.5 rounded-xl bg-amber-500/5 border border-amber-500/30 space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-start gap-2.5">
                    <Lock size={15} className="text-amber-400 mt-0.5 shrink-0" />
                    <div>
                      <div className="text-xs font-semibold text-white">
                        Admin Target Override (adminEnforcedTarget)
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        Overrides subscriber custom target and locks their UI field with a &ldquo;Managed by Admin&rdquo; badge.
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={adminEnforcedTarget}
                    onClick={() => setAdminEnforcedTarget((v) => !v)}
                    className={`w-11 h-6 rounded-full transition-colors relative flex items-center p-1 cursor-pointer shrink-0 ${
                      adminEnforcedTarget ? 'bg-amber-500' : 'bg-slate-700'
                    }`}
                  >
                    <span
                      className={`w-4 h-4 rounded-full bg-white transition-transform ${
                        adminEnforcedTarget ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>

                {adminEnforcedTarget && (
                  <div>
                    <label className="block text-[11px] font-medium text-amber-200 mb-1">
                      Admin Override Target Amount (₹)
                    </label>
                    <div className="flex items-center rounded-lg border border-amber-500/50 bg-[#070B14] overflow-hidden">
                      <span className="px-2.5 text-xs font-semibold text-amber-300">₹</span>
                      <input
                        type="number"
                        min={100}
                        max={10000000}
                        step={100}
                        value={adminOverrideTargetAmount}
                        onChange={(e) => setAdminOverrideTargetAmount(e.target.value)}
                        className="w-full h-9 pr-3 text-xs font-mono font-semibold text-white bg-transparent focus:outline-none"
                        required
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* Subscriber Parameters */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-medium text-slate-300 mb-1">
                    Subscriber Daily Target (₹)
                  </label>
                  <input
                    type="number"
                    min={100}
                    max={10000000}
                    step={100}
                    value={subDailyTarget}
                    onChange={(e) => setSubDailyTarget(e.target.value)}
                    className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070B14] text-xs font-mono text-white focus:outline-none focus:border-orange-500"
                    required
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-300 mb-1">
                    Slippage Buffer (₹)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={50000}
                    step={25}
                    value={subSlippage}
                    onChange={(e) => setSubSlippage(e.target.value)}
                    className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070B14] text-xs font-mono text-white focus:outline-none focus:border-orange-500"
                    required
                  />
                </div>
              </div>

              <div className="space-y-3">
                <div>
                  <label className="block text-[11px] font-medium text-slate-300 mb-1">
                    Trailing Mode
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setSubMode('STEP')}
                      className={`h-9 rounded-lg text-xs font-semibold border cursor-pointer transition-colors ${
                        subMode === 'STEP'
                          ? 'bg-emerald-500/20 border-emerald-500 text-emerald-300'
                          : 'bg-[#070B14] border-slate-800 text-slate-400 hover:text-white'
                      }`}
                    >
                      Step-Trail (STEP)
                    </button>
                    <button
                      type="button"
                      onClick={() => setSubMode('FIXED_BUFFER')}
                      className={`h-9 rounded-lg text-xs font-semibold border cursor-pointer transition-colors ${
                        subMode === 'FIXED_BUFFER'
                          ? 'bg-emerald-500/20 border-emerald-500 text-emerald-300'
                          : 'bg-[#070B14] border-slate-800 text-slate-400 hover:text-white'
                      }`}
                    >
                      Fixed-Buffer Trail
                    </button>
                  </div>
                </div>

                {subMode === 'STEP' ? (
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-medium text-slate-400 mb-1">
                        Step Trigger Increment (₹)
                      </label>
                      <input
                        type="number"
                        min={50}
                        max={500000}
                        step={50}
                        value={subStepTrigger}
                        onChange={(e) => setSubStepTrigger(e.target.value)}
                        className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070B14] text-xs font-mono text-white focus:outline-none focus:border-emerald-500"
                        required
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-400 mb-1">
                        Step Floor Increment (₹)
                      </label>
                      <input
                        type="number"
                        min={50}
                        max={500000}
                        step={50}
                        value={subStepFloor}
                        onChange={(e) => setSubStepFloor(e.target.value)}
                        className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070B14] text-xs font-mono text-white focus:outline-none focus:border-emerald-500"
                        required
                      />
                    </div>
                  </div>
                ) : (
                  <div>
                    <label className="block text-[11px] font-medium text-slate-400 mb-1">
                      Trailing Buffer Below Peak MTM (₹)
                    </label>
                    <input
                      type="number"
                      min={50}
                      max={500000}
                      step={50}
                      value={subTrailingBuffer}
                      onChange={(e) => setSubTrailingBuffer(e.target.value)}
                      className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070B14] text-xs font-mono text-white focus:outline-none focus:border-emerald-500"
                      required
                    />
                  </div>
                )}
              </div>

              <div className="pt-3 border-t border-slate-800 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="h-9 px-4 rounded-lg border border-slate-700 text-xs font-semibold text-slate-300 hover:text-white cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="h-9 px-4 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <ShieldCheck size={14} />
                  <span>{saving ? 'Saving...' : 'Save Subscriber Rules'}</span>
                </button>
              </div>
            </form>
          ) : (
            <form onSubmit={handleSaveGlobal} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-medium text-slate-300 mb-1">
                    Default Daily Target Amount (₹)
                  </label>
                  <input
                    type="number"
                    min={100}
                    max={10000000}
                    step={100}
                    value={globalTarget}
                    onChange={(e) => setGlobalTarget(e.target.value)}
                    className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070B14] text-xs font-mono text-white focus:outline-none focus:border-orange-500"
                    required
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-300 mb-1">
                    Default Slippage Buffer (₹)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={50000}
                    step={25}
                    value={globalSlippage}
                    onChange={(e) => setGlobalSlippage(e.target.value)}
                    className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070B14] text-xs font-mono text-white focus:outline-none focus:border-orange-500"
                    required
                  />
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-300 mb-1">
                  Default Trailing Mode
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setGlobalMode('STEP')}
                    className={`h-9 rounded-lg text-xs font-semibold border cursor-pointer transition-colors ${
                      globalMode === 'STEP'
                        ? 'bg-emerald-500/20 border-emerald-500 text-emerald-300'
                        : 'bg-[#070B14] border-slate-800 text-slate-400 hover:text-white'
                    }`}
                  >
                    Step-Trail (STEP)
                  </button>
                  <button
                    type="button"
                    onClick={() => setGlobalMode('FIXED_BUFFER')}
                    className={`h-9 rounded-lg text-xs font-semibold border cursor-pointer transition-colors ${
                      globalMode === 'FIXED_BUFFER'
                        ? 'bg-emerald-500/20 border-emerald-500 text-emerald-300'
                        : 'bg-[#070B14] border-slate-800 text-slate-400 hover:text-white'
                    }`}
                  >
                    Fixed-Buffer Trail
                  </button>
                </div>
              </div>

              {globalMode === 'STEP' ? (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-400 mb-1">
                      Default Step Trigger (₹)
                    </label>
                    <input
                      type="number"
                      min={50}
                      max={500000}
                      step={50}
                      value={globalStepTrigger}
                      onChange={(e) => setGlobalStepTrigger(e.target.value)}
                      className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070B14] text-xs font-mono text-white focus:outline-none focus:border-emerald-500"
                      required
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-400 mb-1">
                      Default Step Floor Raise (₹)
                    </label>
                    <input
                      type="number"
                      min={50}
                      max={500000}
                      step={50}
                      value={globalStepFloor}
                      onChange={(e) => setGlobalStepFloor(e.target.value)}
                      className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070B14] text-xs font-mono text-white focus:outline-none focus:border-emerald-500"
                      required
                    />
                  </div>
                </div>
              ) : (
                <div>
                  <label className="block text-[11px] font-medium text-slate-400 mb-1">
                    Default Fixed Trailing Buffer (₹)
                  </label>
                  <input
                    type="number"
                    min={50}
                    max={500000}
                    step={50}
                    value={globalTrailingBuffer}
                    onChange={(e) => setGlobalTrailingBuffer(e.target.value)}
                    className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070B14] text-xs font-mono text-white focus:outline-none focus:border-emerald-500"
                    required
                  />
                </div>
              )}

              <div className="pt-3 border-t border-slate-800 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="h-9 px-4 rounded-lg border border-slate-700 text-xs font-semibold text-slate-300 hover:text-white cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="h-9 px-4 rounded-lg bg-orange-500 hover:bg-orange-400 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Globe2 size={14} />
                  <span>{saving ? 'Saving...' : 'Save Global Defaults'}</span>
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
