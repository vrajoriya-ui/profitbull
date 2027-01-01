import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { User as FirebaseUser } from 'firebase/auth';
import {
  Activity,
  Bell,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Cloud,
  Crosshair,
  Database,
  Link2,
  LogOut,
  Network,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  TrendingDown,
  Unlink,
  X,
  Zap,
} from 'lucide-react';
import {
  AdminFOMonitorOverview,
  CentralizedConfigReadiness,
  FoEntryConfluenceConfig,
  GlobalTradingMode,
  GlobalTradingModeStatus,
  PrecisionAlertEntry,
  RuleSetsConfig,
  SensexScalpingSettingsConfig,
  StrategyModuleKey,
  StrategyModulesConfig,
  SystemTradingConfig,
  UnifiedActivePositionOverrideItem,
} from '../../types/scanner';
import {
  authFetch,
  broadcastAutoRefreshInterval,
  DEFAULT_AUTO_REFRESH_SEC,
  safeJsonResponse,
} from '../../utils/authClient';
import {
  fetchGlobalAdminSettingsFromFirestore,
  FIRESTORE_DATABASE_ID,
  firebaseAuth,
  getCurrentFirebaseAdminUser,
  saveGlobalAdminSettingsToFirestore,
  saveTradingViewWebhookToggleToFirestore,
  signInFirebaseAdminWithGoogle,
  subscribeFirebaseAdminAuth,
  subscribeGlobalAdminSettingsRuleSets,
  subscribeGlobalAutoTradingState,
} from '../../services/firebaseConfigService';
import { TradingModeBadge } from '../TradingModeBadge';
import {
  ConfirmDialogState,
  ToggleSwitch,
  formatDateTimeShort,
  formatInr,
} from './AdminConsoleShared';
import { TradingViewWebhookCard } from './TradingViewWebhookCard';
import { TradeNotificationsSettingsCard } from './TradeNotificationsSettingsCard';
import { SystemWebhookHealthBar } from './SystemWebhookHealthBar';

export type MasterControlTab = 'trading-rules-control' | 'rules' | 'broker' | 'manual' | 'system';

interface MasterTradingControlPanelProps {
  isModal?: boolean;
  initialTab?: MasterControlTab;
  foOverview?: AdminFOMonitorOverview | null;
  onSavedToast?: (text?: string) => void;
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
  soundEnabled?: boolean;
  onToggleSound?: () => void;
  vibrationEnabled?: boolean;
  setVibrationEnabled?: (v: boolean) => void;
  notificationsEnabled?: boolean;
  setNotificationsEnabled?: (v: boolean) => void;
  onRunVerificationSuite?: () => void;
  runningVerificationSuite?: boolean;
  onForceLogoutSubscribers?: () => void;
  forcingLogoutSubscribers?: boolean;
  onNotify?: (type: 'success' | 'error', text: string) => void;
  onConfirm?: (dialog: ConfirmDialogState) => void;
  onFoOverviewUpdated?: (next: AdminFOMonitorOverview) => void;
  onSaved?: (config: SystemTradingConfig) => void;
}

const TABS: Array<{
  id: MasterControlTab;
  label: string;
  icon: React.ComponentType<{ size?: number; className?: string }>;
}> = [
  { id: 'trading-rules-control', label: 'Trading Rules Control', icon: ShieldCheck },
  { id: 'rules', label: 'Global / Shared Rules', icon: SlidersHorizontal },
  { id: 'manual', label: 'Manual Trade & Lots', icon: Crosshair },
  { id: 'broker', label: 'Broker & API', icon: Link2 },
  { id: 'system', label: 'System & Polling', icon: Settings2 },
];

const DEFAULT_STRATEGY_MODULES: StrategyModulesConfig = {
  precision_rules_engine: true,
  qualified_stocks_options: true,
  directional_momentum: true,
  high_vol_options_trail_sl: true,
  sensex_options_scalping: true,
};

const DEFAULT_RULE_SETS: RuleSetsConfig = {
  old_rules_enabled: true,
  new_rules_enabled: true,
  active_rule_set: 'BOTH',
  new_rules_items: {
    fo_price_action_confluence: true,
    first_5m_orb: true,
    tradingview_jay_ganesh_v3: false,
  },
};

const DEFAULT_SENSEX_SCALPING: SensexScalpingSettingsConfig = {
  sl_mode: 'FIXED_POINTS',
  fixed_sl_points: 20,
  limit_buffer_points: 1.5,
  max_spread_points: 2.5,
  post_sl_cooldown_min: 7,
  scalping_timeframe: '1m',
  adx_min_threshold: 18,
  volume_multiplier_min: 1.2,
  partial_exit_enabled: true,
};

const DEFAULT_FO_ENTRY_CONFLUENCE: FoEntryConfluenceConfig = {
  enabled: true,
  breakout_body_atr_min: 1.3,
  wick_rejection_min_pct: 40,
  max_extension_atr: 2.0,
  require_vwap_alignment: true,
  volume_lookback_candles: 20,
  volume_surge_multiplier: 1.8,
  pullback_contraction_max_ratio: 1.0,
  adx_min_threshold: 20,
  require_adx_rising: true,
  rsi_ce_min: 58,
  rsi_ce_max: 72,
  rsi_pe_min: 28,
  rsi_pe_max: 42,
  require_ema9_ema21_alignment: true,
  swing_lookback_candles: 8,
};

const STRATEGY_MODULE_ITEMS: Array<{
  key: StrategyModuleKey;
  label: string;
  subtitle: string;
}> = [
  {
    key: 'precision_rules_engine',
    label: 'Precision Rules Engine',
    subtitle: '15m/5m ADX, VWAP, Supertrend & 3-stage exits',
  },
  {
    key: 'qualified_stocks_options',
    label: 'Qualified Stocks / Options',
    subtitle: 'Fast-moving ATM F&O options & NSE stock scanner',
  },
  {
    key: 'directional_momentum',
    label: 'Directional Momentum',
    subtitle: '1m/5m EMA 9/21 + VWAP + HH/HL breakout entries',
  },
  {
    key: 'high_vol_options_trail_sl',
    label: 'High Vol Options & Trail SL',
    subtitle: 'Strike-wise OI/volume surge with premium trailing SL',
  },
  {
    key: 'sensex_options_scalping',
    label: 'SENSEX Options (BSE) Scalping',
    subtitle: 'Isolated BSE BFO protective LIMIT scalping engine',
  },
];

interface PositionEditDraft {
  targetPrice: string;
  stopLossPrice: string;
  trailingSlEnabled: boolean;
}

export const MasterTradingControlPanel: React.FC<MasterTradingControlPanelProps> = ({
  isModal = false,
  initialTab = 'trading-rules-control',
  foOverview,
  onSavedToast,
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
  soundEnabled,
  onToggleSound,
  vibrationEnabled,
  setVibrationEnabled,
  notificationsEnabled,
  setNotificationsEnabled,
  onRunVerificationSuite,
  runningVerificationSuite = false,
  onForceLogoutSubscribers,
  forcingLogoutSubscribers = false,
  onNotify,
  onConfirm,
  onFoOverviewUpdated,
  onSaved,
}) => {
  const [activeTab, setActiveTab] = useState<MasterControlTab>(initialTab);
  const [savedConfig, setSavedConfig] = useState<SystemTradingConfig | null>(null);
  const [draft, setDraft] = useState<SystemTradingConfig | null>(null);
  const [configReadiness, setConfigReadiness] = useState<CentralizedConfigReadiness | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [localSuccess, setLocalSuccess] = useState<string | null>(null);

  // Standalone mode fallback when opened as modal outside System Settings
  const [internalModeStatus, setInternalModeStatus] = useState<GlobalTradingModeStatus | null>(null);
  const [internalModeBusy, setInternalModeBusy] = useState(false);
  const [internalModeError, setInternalModeError] = useState<string | null>(null);

  // Tab 1: Broker & Static IP inline state
  const [verifyingIp, setVerifyingIp] = useState(false);
  const [showBrokerForm, setShowBrokerForm] = useState(false);
  const [connectingBroker, setConnectingBroker] = useState(false);
  const [disconnectingBroker, setDisconnectingBroker] = useState(false);
  const [clientCodeInput, setClientCodeInput] = useState('');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [mpinInput, setMpinInput] = useState('');
  const [totpInput, setTotpInput] = useState('');
  const [totpSecretInput, setTotpSecretInput] = useState('');

  // Tab 2: Live Rule Evaluation & Auto-Execution Log
  const [ruleLogs, setRuleLogs] = useState<PrecisionAlertEntry[]>([]);
  const [loadingRuleLogs, setLoadingRuleLogs] = useState(false);
  const [ruleLogFilter, setRuleLogFilter] = useState<
    'ALL' | 'RULE_BLOCKED' | 'AUTO_EXECUTION' | 'MANUAL_OVERRIDE'
  >('ALL');

  // Tab 3: Manual Trade Execution & Active Position Override
  const [activePositions, setActivePositions] = useState<UnifiedActivePositionOverrideItem[]>([]);
  const [loadingPositions, setLoadingPositions] = useState(false);
  const [positionDrafts, setPositionDrafts] = useState<Record<string, PositionEditDraft>>({});
  const [modifyingPosId, setModifyingPosId] = useState<string | null>(null);
  const [manualSymbol, setManualSymbol] = useState<'NIFTY' | 'BANKNIFTY' | 'FINNIFTY' | 'SENSEX'>('NIFTY');
  const [manualOptionType, setManualOptionType] = useState<'CE' | 'PE'>('CE');
  const [manualLots, setManualLots] = useState<string>('1');
  const [targetStrategyLots, setTargetStrategyLots] = useState<number>(1);
  const [targetStrategyMeta, setTargetStrategyMeta] = useState<{
    instrument: string;
    dailyTargetInr: number;
    lotSize: number;
  } | null>(null);
  const [manualEntryPrice, setManualEntryPrice] = useState<string>('');
  const [manualTargetPrice, setManualTargetPrice] = useState<string>('');
  const [manualStopLossPrice, setManualStopLossPrice] = useState<string>('');
  const [manualTrailingEnabled, setManualTrailingEnabled] = useState<boolean>(true);
  const [executingManual, setExecutingManual] = useState(false);

  // Tab 4: Local fallback busy states when opened in modal
  const [internalRunningChecks, setInternalRunningChecks] = useState(false);
  const [internalLogoutAllBusy, setInternalLogoutAllBusy] = useState(false);

  // Master Controls: Emergency Stop status + LIVE confirmation modal + SENSEX collapsible section
  const [emergencyStopActive, setEmergencyStopActive] = useState(false);
  const [clearingEmergencyStop, setClearingEmergencyStop] = useState(false);
  const [pendingLiveConfirm, setPendingLiveConfirm] = useState(false);
  const [sensexParamsExpanded, setSensexParamsExpanded] = useState(false);

  // Firestore Cloud Persistence Auth State
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(() =>
    getCurrentFirebaseAdminUser()
  );
  const [linkingCloud, setLinkingCloud] = useState(false);
  const [cloudSyncedAt, setCloudSyncedAt] = useState<string | null>(null);

  // Unified TradingView Webhook — Jay-Ganesh Multisignal V3 toggle persistence & race guard
  const [savingTvToggle, setSavingTvToggle] = useState(false);
  const [tvToggleError, setTvToggleError] = useState<string | null>(null);
  const pendingTvToggleRef = useRef<{ value: boolean; startedAt: number; failed?: boolean } | null>(
    null
  );
  const pendingMasterAutoRef = useRef<{ value: boolean; startedAt: number } | null>(null);

  useEffect(() => {
    return subscribeFirebaseAdminAuth((user) => {
      setFirebaseUser(user);
    });
  }, []);

  const formatPersistenceError = (err: any): string => {
    const raw = err?.message || String(err || 'Unable to save settings to cloud database.');
    let code: string | null = err?.code != null ? String(err.code) : null;
    let message: string = raw;
    let email: string | null = firebaseAuth.currentUser?.email ?? null;
    let uid: string | null = firebaseAuth.currentUser?.uid ?? null;
    let databaseId: string = FIRESTORE_DATABASE_ID;
    let path: string | null = null;
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && typeof parsed.error === 'string') {
        code = parsed.code != null ? String(parsed.code) : code;
        message = parsed.error;
        if (parsed.authInfo?.email !== undefined) email = parsed.authInfo.email;
        if (parsed.authInfo?.userId !== undefined) uid = parsed.authInfo.userId;
        if (typeof parsed.databaseId === 'string') databaseId = parsed.databaseId;
        if (typeof parsed.path === 'string') path = parsed.path;
        console.error('[Settings Console] Firestore error:', {
          code,
          message,
          email,
          uid,
          databaseId,
          path,
        });
        return `Firestore error (${code || 'no-code'}): ${message} | email: ${email || 'none'} | uid: ${uid || 'none'} | db: ${databaseId}${path ? ` | path: ${path}` : ''}`;
      }
    } catch {
      // Not JSON
    }
    if (raw.includes('auth/popup-closed-by-user') || raw.includes('auth/cancelled-popup-request')) {
      return `Google sign-in popup was closed (${code || 'auth/popup-closed-by-user'}). Please sign in with your verified Administrator Google account.`;
    }
    if (raw.includes('auth/popup-blocked')) {
      return `Browser blocked the Google sign-in popup (${code || 'auth/popup-blocked'}). Please allow popups for this site and try again.`;
    }
    console.error('[Settings Console] Save error:', { code, message: raw, email, uid, databaseId });
    return `Save error (${code || 'no-code'}): ${raw} | email: ${email || 'none'} | uid: ${uid || 'none'} | db: ${databaseId}`;
  };

  const handleConnectCloudSync = async () => {
    setLinkingCloud(true);
    setLocalError(null);
    try {
      const user = await signInFirebaseAdminWithGoogle();
      setFirebaseUser(user);
      const msg = `Connected to Firestore Cloud Sync as ${user.email || 'Verified Admin'}.`;
      setLocalSuccess(msg);
      onNotify?.('success', msg);
    } catch (err: any) {
      const msg = formatPersistenceError(err);
      setLocalError(msg);
      onNotify?.('error', msg);
    } finally {
      setLinkingCloud(false);
    }
  };

  const modeStatus = externalModeStatus ?? internalModeStatus;
  const activeMode: GlobalTradingMode =
    externalActiveMode ?? modeStatus?.tradingMode ?? 'PAPER';
  const modeError = externalModeError ?? internalModeError;

  const loadConfig = useCallback(
    async (forceIpProbe = false) => {
      setLoading(true);
      setLocalError(null);
      try {
        const [cloudSnap, res] = await Promise.all([
          fetchGlobalAdminSettingsFromFirestore().catch(() => null),
          authFetch('/api/admin/system-trading-config?syncCloud=true'),
        ]);
        const json = await safeJsonResponse(res);
        if (!res.ok || !json?.success || !json.config) {
          throw new Error(json?.error || 'Failed to load Master Trading Control Panel.');
        }

        let effectiveConfig: SystemTradingConfig = json.config;
        const backendIsDefaultSeed =
          Number(effectiveConfig.version || 1) <= 1 && effectiveConfig.updatedBy === 'system';

        if (
          cloudSnap &&
          (backendIsDefaultSeed || cloudSnap.version >= Number(effectiveConfig.version || 1))
        ) {
          effectiveConfig = {
            ...effectiveConfig,
            ...cloudSnap.config,
            strategy_modules: {
              ...DEFAULT_STRATEGY_MODULES,
              ...(effectiveConfig.strategy_modules || {}),
              ...(cloudSnap.config.strategy_modules || {}),
            },
            sensex_scalping: {
              ...DEFAULT_SENSEX_SCALPING,
              ...(effectiveConfig.sensex_scalping || {}),
              ...(cloudSnap.config.sensex_scalping || {}),
            },
            fo_entry_confluence: {
              ...DEFAULT_FO_ENTRY_CONFLUENCE,
              ...(effectiveConfig.fo_entry_confluence || {}),
              ...(cloudSnap.config.fo_entry_confluence || {}),
            },
            rule_sets: {
              ...DEFAULT_RULE_SETS,
              ...(effectiveConfig.rule_sets || {}),
              ...(cloudSnap.config.rule_sets || {}),
              new_rules_items: {
                ...DEFAULT_RULE_SETS.new_rules_items,
                ...(effectiveConfig.rule_sets?.new_rules_items || {}),
                ...(cloudSnap.config.rule_sets?.new_rules_items || {}),
              },
            },
            enabled_segments: {
              ...effectiveConfig.enabled_segments,
              ...(cloudSnap.config.enabled_segments || {}),
            },
            version: Math.max(cloudSnap.version, Number(effectiveConfig.version || 1)),
            updatedAt: cloudSnap.updatedAt || effectiveConfig.updatedAt,
          };
          setCloudSyncedAt(cloudSnap.updatedAt || effectiveConfig.updatedAt || null);

          // If server restarted and had default/older version, immediately hydrate backend engines from Firestore
          if (
            backendIsDefaultSeed ||
            cloudSnap.version > Number(json.config.version || 1)
          ) {
            authFetch('/api/admin/system-trading-config', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                ...effectiveConfig,
                cloudPersisted: true,
              }),
            }).catch(() => {});
          }
          // Keep backend TradingView webhook service aligned with Firestore single source of truth
          if (typeof cloudSnap.config.rule_sets?.new_rules_items?.tradingview_jay_ganesh_v3 === 'boolean') {
            authFetch('/api/admin/tradingview/config', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                liveExecutionEnabled: cloudSnap.config.rule_sets.new_rules_items.tradingview_jay_ganesh_v3,
              }),
            }).catch(() => {});
          }
        } else if (cloudSnap) {
          if (cloudSnap.updatedAt) {
            setCloudSyncedAt(cloudSnap.updatedAt);
          }
          // Always honor Firestore single source of truth for TradingView Jay-Ganesh V3 even if SQLite version diverged
          if (typeof cloudSnap.config.rule_sets?.new_rules_items?.tradingview_jay_ganesh_v3 === 'boolean') {
            effectiveConfig = {
              ...effectiveConfig,
              rule_sets: {
                ...DEFAULT_RULE_SETS,
                ...(effectiveConfig.rule_sets || {}),
                new_rules_items: {
                  ...DEFAULT_RULE_SETS.new_rules_items,
                  ...(effectiveConfig.rule_sets?.new_rules_items || {}),
                  tradingview_jay_ganesh_v3:
                    cloudSnap.config.rule_sets.new_rules_items.tradingview_jay_ganesh_v3,
                },
              },
            };
            authFetch('/api/admin/tradingview/config', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                liveExecutionEnabled:
                  cloudSnap.config.rule_sets.new_rules_items.tradingview_jay_ganesh_v3,
              }),
            }).catch(() => {});
          }
        }

        const mergedFoConfluence: FoEntryConfluenceConfig = {
          ...DEFAULT_FO_ENTRY_CONFLUENCE,
          ...(effectiveConfig.fo_entry_confluence || {}),
        };
        const mergedModules: StrategyModulesConfig = {
          ...DEFAULT_STRATEGY_MODULES,
          ...(effectiveConfig.strategy_modules || {}),
        };
        const foItemVal = Boolean(
          effectiveConfig.rule_sets?.new_rules_items?.fo_price_action_confluence ??
            mergedFoConfluence.enabled
        );
        const first5mVal = Boolean(
          effectiveConfig.rule_sets?.new_rules_items?.first_5m_orb ?? true
        );
        const pendingTv = pendingTvToggleRef.current;
        const tvVal = pendingTv
          ? pendingTv.value
          : Boolean(
              effectiveConfig.rule_sets?.new_rules_items?.tradingview_jay_ganesh_v3 ?? false
            );
        const anyOldOn = Object.values(mergedModules).some(Boolean);
        const anyNewOn = foItemVal || first5mVal || tvVal;
        const normalizedConfig: SystemTradingConfig = {
          ...effectiveConfig,
          strategy_modules: mergedModules,
          sensex_scalping: {
            ...DEFAULT_SENSEX_SCALPING,
            ...(effectiveConfig.sensex_scalping || {}),
          },
          fo_entry_confluence: {
            ...mergedFoConfluence,
            enabled: foItemVal,
          },
          rule_sets: {
            old_rules_enabled: anyOldOn,
            new_rules_enabled: anyNewOn,
            active_rule_set:
              anyOldOn && anyNewOn
                ? 'BOTH'
                : anyOldOn
                ? 'OLD_RULES'
                : anyNewOn
                ? 'NEW_RULES'
                : 'NONE',
            new_rules_items: {
              fo_price_action_confluence: foItemVal,
              first_5m_orb: first5mVal,
              tradingview_jay_ganesh_v3: tvVal,
            },
          },
        };

        setSavedConfig(normalizedConfig);
        setDraft(normalizedConfig);
        if (json.configReadiness) {
          setConfigReadiness(json.configReadiness);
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
        setLocalError(formatPersistenceError(err));
      } finally {
        setLoading(false);
      }
    },
    [onVerifyApiAndIp]
  );

  const loadRuleLogs = useCallback(async () => {
    setLoadingRuleLogs(true);
    try {
      const res = await authFetch('/api/admin/rule-activity-logs?limit=40');
      const json = await safeJsonResponse(res);
      if (res.ok && json?.success && Array.isArray(json.logs)) {
        setRuleLogs(json.logs);
      }
    } catch {
      // non-fatal
    } finally {
      setLoadingRuleLogs(false);
    }
  }, []);

  const loadActivePositions = useCallback(async () => {
    setLoadingPositions(true);
    try {
      const res = await authFetch('/api/admin/manual-trade/active-positions');
      const json = await safeJsonResponse(res);
      if (res.ok && json?.success && Array.isArray(json.positions)) {
        const rows = json.positions as UnifiedActivePositionOverrideItem[];
        setActivePositions(rows);
        setPositionDrafts((prev) => {
          const next: Record<string, PositionEditDraft> = {};
          for (const pos of rows) {
            next[pos.id] = prev[pos.id] ?? {
              targetPrice: pos.targetPrice ? String(pos.targetPrice) : '',
              stopLossPrice: pos.stopLossPrice ? String(pos.stopLossPrice) : '',
              trailingSlEnabled: pos.trailingSlEnabled !== false,
            };
          }
          return next;
        });
      }
    } catch {
      // non-fatal
    } finally {
      setLoadingPositions(false);
    }
  }, []);

  const loadEmergencyStopStatus = useCallback(async () => {
    try {
      const res = await authFetch('/api/admin/autonomous-trading/status');
      const json = await safeJsonResponse(res);
      if (res.ok && json?.status) {
        setEmergencyStopActive(Boolean(json.status.emergencyStopActive));
      }
    } catch {
      // non-fatal
    }
  }, []);

  const loadTargetStrategyLots = useCallback(async () => {
    try {
      const res = await authFetch('/api/admin/trading-strategy', { cache: 'no-store' });
      const json = await safeJsonResponse(res);
      const strat = json?.strategy;
      const calcLots = Math.max(1, Math.floor(Number(strat?.auto_computed?.calculated_lots || 1)));
      setTargetStrategyLots(calcLots);
      setManualLots(String(calcLots));
      if (strat?.admin_inputs) {
        setTargetStrategyMeta({
          instrument: String(strat.admin_inputs.instrument || 'NIFTY'),
          dailyTargetInr: Number(strat.admin_inputs.daily_profit_target || 5000),
          lotSize: Number(strat.admin_inputs.lot_size || 75),
        });
      }
    } catch {
      // non-fatal
    }
  }, []);

  useEffect(() => {
    loadConfig(false);
    loadEmergencyStopStatus();
    loadTargetStrategyLots();
  }, [loadConfig, loadEmergencyStopStatus, loadTargetStrategyLots]);

  useEffect(() => {
    const onStrategyUpdated = () => {
      void loadTargetStrategyLots();
    };
    window.addEventListener('profitbull:trading-strategy-updated', onStrategyUpdated);
    return () =>
      window.removeEventListener('profitbull:trading-strategy-updated', onStrategyUpdated);
  }, [loadTargetStrategyLots]);

  // Real-time Firestore onSnapshot sync for rule_sets (strictly guarded against pending local toggle writes)
  useEffect(() => {
    const unsubscribe = subscribeGlobalAdminSettingsRuleSets((snap) => {
      if (!snap || snap.tradingview_jay_ganesh_v3 === null) return;
      const incomingTv = snap.tradingview_jay_ganesh_v3;

      // Guard: Never overwrite a pending or failed local toggle write with a stale snapshot
      const pending = pendingTvToggleRef.current;
      if (pending) {
        if (pending.failed) {
          return;
        }
        if (snap.hasPendingWrites) {
          return;
        }
        const ageMs = Date.now() - pending.startedAt;
        if (incomingTv !== pending.value && ageMs < 8000) {
          return;
        }
        if (incomingTv === pending.value) {
          pendingTvToggleRef.current = null;
        }
      } else if (snap.hasPendingWrites) {
        return;
      }

      if (snap.updatedAt) {
        setCloudSyncedAt(snap.updatedAt);
      }

      const applyIncomingTv = (prev: SystemTradingConfig | null): SystemTradingConfig | null => {
        if (!prev) return prev;
        const currentTv = Boolean(prev.rule_sets?.new_rules_items?.tradingview_jay_ganesh_v3 ?? false);
        if (currentTv === incomingTv && Number(prev.version || 1) >= snap.version) {
          return prev;
        }
        const curModules: StrategyModulesConfig = {
          ...DEFAULT_STRATEGY_MODULES,
          ...(prev.strategy_modules || {}),
        };
        const nextNewItems: Required<RuleSetsConfig['new_rules_items']> = {
          fo_price_action_confluence: Boolean(
            prev.rule_sets?.new_rules_items?.fo_price_action_confluence ??
              prev.fo_entry_confluence?.enabled ??
              true
          ),
          first_5m_orb: Boolean(prev.rule_sets?.new_rules_items?.first_5m_orb ?? true),
          tradingview_jay_ganesh_v3: incomingTv,
        };
        return {
          ...prev,
          version: Math.max(Number(prev.version || 1), snap.version),
          rule_sets: buildDerivedRuleSets(curModules, nextNewItems),
        };
      };

      setSavedConfig((prev) => applyIncomingTv(prev));
      setDraft((prev) => applyIncomingTv(prev));
    });
    return unsubscribe;
  }, []);

  const savingRef = useRef(saving);
  useEffect(() => {
    savingRef.current = saving;
  }, [saving]);

  // Single source of truth: real-time Firestore & same-tab sync for master auto_trading_enabled
  useEffect(() => {
    const applyAutoFlag = (enabled: boolean) => {
      setSavedConfig((prev) =>
        prev && prev.auto_trading_enabled !== enabled
          ? { ...prev, auto_trading_enabled: enabled }
          : prev
      );
      setDraft((prev) =>
        prev && prev.auto_trading_enabled !== enabled
          ? { ...prev, auto_trading_enabled: enabled }
          : prev
      );
    };

    const unsubscribe = subscribeGlobalAutoTradingState((snap) => {
      if (!snap) return;
      if (!snap.autoTradingEnabled && !snap.isExplicitlyFalse) return;
      const pending = pendingMasterAutoRef.current;
      if (pending) {
        if (snap.autoTradingEnabled !== pending.value && Date.now() - pending.startedAt < 8000) {
          return;
        }
        if (snap.autoTradingEnabled === pending.value) {
          pendingMasterAutoRef.current = null;
        }
      }
      if (savingRef.current) return;
      applyAutoFlag(snap.autoTradingEnabled);
    });

    const onMasterAutoEvent = (evt: Event) => {
      const custom = evt as CustomEvent<{ enabled?: boolean }>;
      if (typeof custom.detail?.enabled !== 'boolean') return;
      const enabled = custom.detail.enabled;
      pendingMasterAutoRef.current = { value: enabled, startedAt: Date.now() };
      applyAutoFlag(enabled);
    };
    window.addEventListener('profitbull:master-auto-updated', onMasterAutoEvent);

    return () => {
      unsubscribe();
      window.removeEventListener('profitbull:master-auto-updated', onMasterAutoEvent);
    };
  }, []);

  useEffect(() => {
    if (activeTab === 'rules') {
      loadRuleLogs();
    } else if (activeTab === 'manual') {
      loadActivePositions();
      loadTargetStrategyLots();
    }
  }, [activeTab, loadRuleLogs, loadActivePositions, loadTargetStrategyLots]);

  useEffect(() => {
    if (!isModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && onClose) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isModal, onClose]);

  const hasUnsavedChanges = useMemo(() => {
    if (!savedConfig || !draft) return false;
    return JSON.stringify(savedConfig) !== JSON.stringify(draft);
  }, [savedConfig, draft]);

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

  const buildDerivedRuleSets = (
    modules: StrategyModulesConfig,
    newItems: Required<RuleSetsConfig['new_rules_items']>
  ): RuleSetsConfig => {
    const anyOld = Object.values(modules).some(Boolean);
    const anyNew = Object.values(newItems).some(Boolean);
    return {
      old_rules_enabled: anyOld,
      new_rules_enabled: anyNew,
      active_rule_set:
        anyOld && anyNew ? 'BOTH' : anyOld ? 'OLD_RULES' : anyNew ? 'NEW_RULES' : 'NONE',
      new_rules_items: { ...newItems },
    };
  };

  const updateStrategyModule = (moduleKey: StrategyModuleKey, value: boolean) => {
    setDraft((prev) => {
      if (!prev) return prev;
      const nextModules: StrategyModulesConfig = {
        ...DEFAULT_STRATEGY_MODULES,
        ...(prev.strategy_modules || {}),
        [moduleKey]: value,
      };
      const curNewItems: Required<RuleSetsConfig['new_rules_items']> = {
        fo_price_action_confluence: Boolean(
          prev.rule_sets?.new_rules_items?.fo_price_action_confluence ??
            prev.fo_entry_confluence?.enabled ??
            true
        ),
        first_5m_orb: Boolean(prev.rule_sets?.new_rules_items?.first_5m_orb ?? true),
        tradingview_jay_ganesh_v3: Boolean(
          prev.rule_sets?.new_rules_items?.tradingview_jay_ganesh_v3 ?? false
        ),
      };
      return {
        ...prev,
        strategy_modules: nextModules,
        rule_sets: buildDerivedRuleSets(nextModules, curNewItems),
      };
    });
    setLocalSuccess(null);
    onSavedToast?.('Saved!');
  };

  const updateNewRuleItem = (
    ruleKey: 'fo_price_action_confluence' | 'first_5m_orb' | 'tradingview_jay_ganesh_v3',
    value: boolean
  ) => {
    setDraft((prev) => {
      if (!prev) return prev;
      const curModules: StrategyModulesConfig = {
        ...DEFAULT_STRATEGY_MODULES,
        ...(prev.strategy_modules || {}),
      };
      const nextNewItems: Required<RuleSetsConfig['new_rules_items']> = {
        fo_price_action_confluence: Boolean(
          prev.rule_sets?.new_rules_items?.fo_price_action_confluence ??
            prev.fo_entry_confluence?.enabled ??
            true
        ),
        first_5m_orb: Boolean(prev.rule_sets?.new_rules_items?.first_5m_orb ?? true),
        tradingview_jay_ganesh_v3: Boolean(
          prev.rule_sets?.new_rules_items?.tradingview_jay_ganesh_v3 ?? false
        ),
        [ruleKey]: value,
      };
      return {
        ...prev,
        rule_sets: buildDerivedRuleSets(curModules, nextNewItems),
        fo_entry_confluence: {
          ...DEFAULT_FO_ENTRY_CONFLUENCE,
          ...(prev.fo_entry_confluence || {}),
          enabled: nextNewItems.fo_price_action_confluence,
        },
      };
    });
    setLocalSuccess(null);
    onSavedToast?.('Saved!');
  };

  /**
   * Single-source-of-truth immediate toggle handler for BOTH:
   *  - "TradingView Webhook — Jay-Ganesh Multisignal V3 (BSE:SENSEX)"
   *  - "Enable Live Webhook Execution" inside TradingViewWebhookCard
   * Updates local state immediately, persists to `app_config/global_admin_settings` via
   * `setDoc(..., { merge: true })` with refreshed Admin ID token, guards `onSnapshot`
   * against race conditions, and surfaces exact errors visibly without silent flip-back.
   */
  const handleToggleTradingViewJayGanesh = async (next: boolean) => {
    if (!draft || savingTvToggle) return;
    const cleanNext = Boolean(next);

    // 1. Arm race-condition guard BEFORE mutating state or writing to Firestore
    pendingTvToggleRef.current = { value: cleanNext, startedAt: Date.now(), failed: false };
    setSavingTvToggle(true);
    setTvToggleError(null);
    setLocalError(null);
    setLocalSuccess(null);

    const curModules: StrategyModulesConfig = {
      ...DEFAULT_STRATEGY_MODULES,
      ...(draft.strategy_modules || {}),
    };
    const nextNewItems: Required<RuleSetsConfig['new_rules_items']> = {
      fo_price_action_confluence: Boolean(
        draft.rule_sets?.new_rules_items?.fo_price_action_confluence ??
          draft.fo_entry_confluence?.enabled ??
          true
      ),
      first_5m_orb: Boolean(draft.rule_sets?.new_rules_items?.first_5m_orb ?? true),
      tradingview_jay_ganesh_v3: cleanNext,
    };
    const nextRuleSets = buildDerivedRuleSets(curModules, nextNewItems);
    const nextConfigSnapshot: SystemTradingConfig = {
      ...draft,
      strategy_modules: curModules,
      rule_sets: nextRuleSets,
    };

    // 2. Optimistic immediate UI update across BOTH toggles
    setDraft(nextConfigSnapshot);
    setSavedConfig((prev) =>
      prev
        ? {
            ...prev,
            rule_sets: buildDerivedRuleSets(
              { ...DEFAULT_STRATEGY_MODULES, ...(prev.strategy_modules || {}) },
              {
                fo_price_action_confluence: Boolean(
                  prev.rule_sets?.new_rules_items?.fo_price_action_confluence ??
                    prev.fo_entry_confluence?.enabled ??
                    true
                ),
                first_5m_orb: Boolean(prev.rule_sets?.new_rules_items?.first_5m_orb ?? true),
                tradingview_jay_ganesh_v3: cleanNext,
              }
            ),
          }
        : prev
    );

    try {
      // 3. Persist directly to Firestore (`app_config/global_admin_settings`) via setDoc merge
      const cloudRes = await saveTradingViewWebhookToggleToFirestore({
        enabled: cleanNext,
        currentConfig: nextConfigSnapshot,
        globalTradingMode: activeMode,
      });

      const syncedIso = new Date().toISOString();
      setCloudSyncedAt(syncedIso);
      setDraft((prev) => (prev ? { ...prev, version: cloudRes.version } : prev));
      setSavedConfig((prev) => (prev ? { ...prev, version: cloudRes.version } : prev));

      // 4. Sync running backend webhook engine + systemTradingConfigService SQLite mirror
      try {
        const res = await authFetch('/api/admin/tradingview/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ liveExecutionEnabled: cleanNext }),
        });
        const json = await safeJsonResponse(res).catch(() => null);
        if (!res.ok || !json?.success) {
          throw new Error(json?.error || 'Backend webhook engine sync failed.');
        }
      } catch (backendErr: any) {
        const warnMsg = `Saved to Firestore (${cleanNext ? 'LIVE EXECUTION ON' : 'LOG-ONLY'}), but backend engine sync warned: ${backendErr?.message || 'network error'}`;
        setTvToggleError(warnMsg);
        onNotify?.('error', warnMsg);
        return;
      }

      const successMsg = cleanNext
        ? 'TradingView Webhook — Jay-Ganesh Multisignal V3 set to LIVE EXECUTION ON and persisted to Firestore.'
        : 'TradingView Webhook — Jay-Ganesh Multisignal V3 switched to LOG-ONLY MODE and persisted to Firestore.';
      setLocalSuccess(successMsg);
      onNotify?.('success', successMsg);

      // Keep guard briefly so any stale pre-write snapshot cannot overwrite the confirmed write
      window.setTimeout(() => {
        if (
          pendingTvToggleRef.current &&
          !pendingTvToggleRef.current.failed &&
          pendingTvToggleRef.current.value === cleanNext
        ) {
          pendingTvToggleRef.current = null;
        }
      }, 2500);
    } catch (err: any) {
      // Do NOT silently flip back to OFF: surface the exact Firestore error visibly in toast + banners
      const exactError = formatPersistenceError(err);
      pendingTvToggleRef.current = { value: cleanNext, startedAt: Date.now(), failed: true };
      setTvToggleError(`Firestore write failed (not yet persisted): ${exactError}`);
      setLocalError(`TradingView Webhook toggle failed to save: ${exactError}`);
      onNotify?.('error', `TradingView Webhook toggle failed: ${exactError}`);
    } finally {
      setSavingTvToggle(false);
    }
  };

  const applyIndependentRulePreset = (preset: 'OLD_ONLY' | 'NEW_ONLY' | 'ALL_ON' | 'ALL_OFF') => {
    setDraft((prev) => {
      if (!prev) return prev;
      const setOld = preset === 'OLD_ONLY' || preset === 'ALL_ON';
      const setNew = preset === 'NEW_ONLY' || preset === 'ALL_ON';
      const nextModules: StrategyModulesConfig = {
        precision_rules_engine: setOld,
        qualified_stocks_options: setOld,
        directional_momentum: setOld,
        high_vol_options_trail_sl: setOld,
        sensex_options_scalping: setOld,
      };
      const nextNewItems: Required<RuleSetsConfig['new_rules_items']> = {
        fo_price_action_confluence: setNew,
        first_5m_orb: setNew,
        tradingview_jay_ganesh_v3: setNew,
      };
      return {
        ...prev,
        strategy_modules: nextModules,
        rule_sets: buildDerivedRuleSets(nextModules, nextNewItems),
        fo_entry_confluence: {
          ...DEFAULT_FO_ENTRY_CONFLUENCE,
          ...(prev.fo_entry_confluence || {}),
          enabled: nextNewItems.fo_price_action_confluence,
        },
      };
    });
    setLocalSuccess(null);
    onSavedToast?.('Saved!');
  };

  const updateSensexScalping = <K extends keyof SensexScalpingSettingsConfig>(
    key: K,
    value: SensexScalpingSettingsConfig[K]
  ) => {
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            sensex_scalping: {
              ...DEFAULT_SENSEX_SCALPING,
              ...(prev.sensex_scalping || {}),
              [key]: value,
            },
          }
        : prev
    );
    setLocalSuccess(null);
  };

  const updateFoEntryConfluence = <K extends keyof FoEntryConfluenceConfig>(
    key: K,
    value: FoEntryConfluenceConfig[K]
  ) => {
    if (key === 'enabled') {
      updateNewRuleItem('fo_price_action_confluence', Boolean(value));
      return;
    }
    setDraft((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        fo_entry_confluence: {
          ...DEFAULT_FO_ENTRY_CONFLUENCE,
          ...(prev.fo_entry_confluence || {}),
          [key]: value,
        },
      };
    });
    setLocalSuccess(null);
  };

  const executeStandaloneModeSwitch = async (nextMode: GlobalTradingMode) => {
    if (nextMode === activeMode || internalModeBusy) return;
    setInternalModeBusy(true);
    setInternalModeError(null);
    try {
      const res = await authFetch('/api/admin/trading-mode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tradingMode: nextMode,
          explicitAdminConfirmation: true,
          confirmed: true,
        }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        const errText = json?.error || `Failed to switch to ${nextMode} trading.`;
        setInternalModeError(errText);
        onNotify?.('error', errText);
        return;
      }
      if (json.status) setInternalModeStatus(json.status);
      // Persist master mode change to Firestore if Cloud Sync is linked
      if (firebaseUser && savedConfig) {
        saveGlobalAdminSettingsToFirestore(savedConfig, nextMode)
          .then(() => setCloudSyncedAt(new Date().toISOString()))
          .catch(() => {});
      }
      onNotify?.('success', json.message || `Master trading mode switched to ${nextMode}.`);
    } catch (err: any) {
      const errText = err?.message || 'Unable to change master trading mode.';
      setInternalModeError(errText);
      onNotify?.('error', errText);
    } finally {
      setInternalModeBusy(false);
    }
  };

  const handleStandaloneModeSwitch = async (nextMode: GlobalTradingMode) => {
    if (onRequestGlobalModeChange) {
      onRequestGlobalModeChange(nextMode);
      return;
    }
    if (nextMode === activeMode || internalModeBusy) return;
    if (nextMode === 'LIVE') {
      setPendingLiveConfirm(true);
      return;
    }
    await executeStandaloneModeSwitch(nextMode);
  };

  const handleClearEmergencyStop = async () => {
    const runClear = async () => {
      setClearingEmergencyStop(true);
      setLocalError(null);
      try {
        const res = await authFetch('/api/admin/autonomous-trading/control', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'CLEAR_EMERGENCY_STOP' }),
        });
        const json = await safeJsonResponse(res);
        if (!res.ok || !json?.success) {
          throw new Error(json?.error || 'Failed to clear Emergency Stop.');
        }
        setEmergencyStopActive(Boolean(json?.status?.emergencyStopActive ?? false));
        const msg = 'Emergency Stop cleared across all trading engines.';
        setLocalSuccess(msg);
        onNotify?.('success', msg);
      } catch (err: any) {
        const msg = err?.message || 'Unable to clear Emergency Stop.';
        setLocalError(msg);
        onNotify?.('error', msg);
      } finally {
        setClearingEmergencyStop(false);
      }
    };

    if (onConfirm) {
      onConfirm({
        title: 'Clear Emergency Stop?',
        message:
          'This unlocks automated and manual trade execution across all enabled strategy modules. Re-enable Auto-Execute if needed.',
        confirmLabel: 'Clear Emergency Stop',
        tone: 'warning',
        onConfirm: runClear,
      });
    } else {
      await runClear();
    }
  };

  const handleVerifyStaticIpAndApi = async () => {
    setVerifyingIp(true);
    try {
      const res = await authFetch('/api/admin/angel/verify-static-ip', { method: 'POST' });
      const json = await safeJsonResponse(res);
      if (onVerifyApiAndIp) {
        onVerifyApiAndIp();
      } else {
        const modeRes = await authFetch('/api/admin/trading-mode?forceIpProbe=true');
        const modeJson = await safeJsonResponse(modeRes);
        if (modeRes.ok && modeJson?.status) {
          setInternalModeStatus(modeJson.status);
        }
      }
      if (!res.ok) {
        throw new Error(json?.error || 'Static IP verification failed.');
      }
      const verified = json?.connectivity?.staticIpVerificationStatus === 'VERIFIED';
      const msg = verified
        ? `Static IP Verified: Outgoing IP ${json.connectivity.actualOutgoingIp} matches Registered Static IP.`
        : json?.connectivity?.ipMismatchErrorDetails || 'Static IP verification requires attention.';
      onNotify?.(verified ? 'success' : 'error', msg);
    } catch (err: any) {
      onNotify?.('error', err?.message || 'Static IP & API check failed.');
    } finally {
      setVerifyingIp(false);
    }
  };

  const handleConnectAngelOne = async () => {
    if (!clientCodeInput.trim() || !mpinInput.trim()) {
      onNotify?.('error', 'Client Code and MPIN are required to connect Angel One SmartAPI.');
      return;
    }
    setConnectingBroker(true);
    try {
      const res = await authFetch('/api/algo/angel/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          apiKey: apiKeyInput.trim() || undefined,
          clientCode: clientCodeInput.trim(),
          mpin: mpinInput.trim(),
          totp: totpInput.trim(),
          totpSecret: totpSecretInput.trim(),
        }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || json?.message || 'Angel One connection failed.');
      }
      setMpinInput('');
      setTotpInput('');
      setApiKeyInput('');
      setTotpSecretInput('');
      setShowBrokerForm(false);
      onNotify?.('success', json.message || 'Angel One SmartAPI connected.');
      await loadConfig(true);
      onVerifyApiAndIp?.();
    } catch (err: any) {
      onNotify?.('error', err?.message || 'Angel One connection failed.');
    } finally {
      setConnectingBroker(false);
    }
  };

  const handleDisconnectAngelOne = async () => {
    const runDisconnect = async () => {
      setDisconnectingBroker(true);
      try {
        await authFetch('/api/algo/angel/clear-credentials', { method: 'POST' });
        onNotify?.('success', 'Angel One SmartAPI disconnected.');
        await loadConfig(true);
        onVerifyApiAndIp?.();
      } catch (err: any) {
        onNotify?.('error', err?.message || 'Failed to disconnect Angel One.');
      } finally {
        setDisconnectingBroker(false);
      }
    };

    if (onConfirm) {
      onConfirm({
        title: 'Disconnect Angel One SmartAPI?',
        message:
          'This clears the active broker session and blocks live order execution until reconnected.',
        confirmLabel: 'Disconnect Broker',
        tone: 'danger',
        onConfirm: runDisconnect,
      });
    } else {
      await runDisconnect();
    }
  };

  const persistConfig = async (configToSave: SystemTradingConfig): Promise<boolean> => {
    setSaving(true);
    setLocalError(null);
    setLocalSuccess(null);
    try {
      const tvEnabledToSave = Boolean(
        configToSave.rule_sets?.new_rules_items?.tradingview_jay_ganesh_v3 ?? false
      );
      const masterAutoToSave = Boolean(configToSave.auto_trading_enabled);
      pendingTvToggleRef.current = { value: tvEnabledToSave, startedAt: Date.now(), failed: false };
      pendingMasterAutoRef.current = { value: masterAutoToSave, startedAt: Date.now() };
      setTvToggleError(null);

      // 1. Write directly to the centralized persistent Firestore document first
      const cloudResult = await saveGlobalAdminSettingsToFirestore(configToSave, activeMode);
      setCloudSyncedAt(new Date().toISOString());

      // 2. Sync the exact Firestore-persisted version into all running backend trading engines
      const res = await authFetch('/api/admin/system-trading-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...configToSave,
          version: cloudResult.version,
          cloudPersisted: true,
        }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success || !json.config) {
        throw new Error(json?.error || 'Saved to Firestore, but failed to sync backend engines.');
      }

      // 3. Keep backend TradingView webhook execution gate strictly aligned with saved rule_sets
      await authFetch('/api/admin/tradingview/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ liveExecutionEnabled: tvEnabledToSave }),
      }).catch(() => {});

      const persisted: SystemTradingConfig = {
        ...json.config,
        version: cloudResult.version,
        rule_sets: {
          ...(json.config.rule_sets || configToSave.rule_sets),
          new_rules_items: {
            fo_price_action_confluence: Boolean(
              configToSave.rule_sets?.new_rules_items?.fo_price_action_confluence ??
                configToSave.fo_entry_confluence?.enabled ??
                true
            ),
            first_5m_orb: Boolean(configToSave.rule_sets?.new_rules_items?.first_5m_orb ?? true),
            tradingview_jay_ganesh_v3: tvEnabledToSave,
          },
        },
      };
      setSavedConfig(persisted);
      setDraft(persisted);
      window.dispatchEvent(
        new CustomEvent('profitbull:master-auto-updated', {
          detail: { enabled: Boolean(persisted.auto_trading_enabled) },
        })
      );
      window.setTimeout(() => {
        if (
          pendingTvToggleRef.current &&
          !pendingTvToggleRef.current.failed &&
          pendingTvToggleRef.current.value === tvEnabledToSave
        ) {
          pendingTvToggleRef.current = null;
        }
      }, 2500);
      broadcastAutoRefreshInterval(
        Number(persisted.auto_refresh_interval_sec) || DEFAULT_AUTO_REFRESH_SEC
      );
      if (setVibrationEnabled) {
        setVibrationEnabled(Boolean(persisted.notifications_vibration_enabled));
      }
      if (setNotificationsEnabled) {
        setNotificationsEnabled(Boolean(persisted.notifications_browser_enabled));
      }
      if (
        onToggleSound &&
        typeof soundEnabled === 'boolean' &&
        soundEnabled !== Boolean(persisted.notifications_audio_enabled)
      ) {
        onToggleSound();
      }
      if (json.globalTradingModeStatus) {
        setInternalModeStatus(json.globalTradingModeStatus);
      }
      if (json.configReadiness) {
        setConfigReadiness(json.configReadiness);
      }
      if (json.overview) {
        onFoOverviewUpdated?.(json.overview);
      }
      const msg =
        'Settings Console saved to Firestore Cloud Database and synced across all trading engines.';
      setLocalSuccess(msg);
      onNotify?.('success', msg);
      onSaved?.(persisted);
      return true;
    } catch (err: any) {
      pendingMasterAutoRef.current = null;
      const msg = formatPersistenceError(err);
      setLocalError(msg);
      onNotify?.('error', msg);
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleSaveAndApplyAll = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft || saving) return;
    await persistConfig(draft);
  };

  const handleInstantMasterAutoToggle = async (nextEnabled: boolean) => {
    if (!draft || saving) return;
    const prevEnabled = Boolean(savedConfig?.auto_trading_enabled ?? draft.auto_trading_enabled);
    const nextDraft: SystemTradingConfig = {
      ...draft,
      auto_trading_enabled: nextEnabled,
    };
    setDraft(nextDraft);
    const ok = await persistConfig(nextDraft);
    if (!ok) {
      setDraft((prev) => (prev ? { ...prev, auto_trading_enabled: prevEnabled } : prev));
    }
  };

  const handleResetUnsaved = () => {
    if (savedConfig) {
      setDraft(savedConfig);
      setLocalError(null);
      setLocalSuccess(null);
    }
  };

  const handleExecuteManualTrade = async () => {
    if (executingManual) return;
    const parsedLots = Math.max(1, Math.min(100, Math.round(Number(manualLots) || 1)));
    const entryVal = manualEntryPrice.trim() ? Number(manualEntryPrice) : undefined;
    const targetVal = manualTargetPrice.trim() ? Number(manualTargetPrice) : undefined;
    const slVal = manualStopLossPrice.trim() ? Number(manualStopLossPrice) : undefined;

    if (entryVal !== undefined && (!Number.isFinite(entryVal) || entryVal <= 0)) {
      onNotify?.('error', 'Custom entry price must be a positive number.');
      return;
    }
    if (targetVal !== undefined && (!Number.isFinite(targetVal) || targetVal <= 0)) {
      onNotify?.('error', 'Target price must be a positive number.');
      return;
    }
    if (slVal !== undefined && (!Number.isFinite(slVal) || slVal <= 0)) {
      onNotify?.('error', 'Stop-loss price must be a positive number.');
      return;
    }

    setExecutingManual(true);
    setLocalError(null);
    try {
      const res = await authFetch('/api/admin/manual-trade/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: manualSymbol,
          optionType: manualOptionType,
          lots: parsedLots,
          entryPrice: entryVal,
          targetPrice: targetVal,
          stopLossPrice: slVal,
          trailingSlEnabled: manualTrailingEnabled,
        }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        const errMsg = json?.error || 'Manual trade execution blocked.';
        setLocalError(errMsg);
        onNotify?.('error', errMsg);
        return;
      }
      const successMsg = json.message || 'Manual trade executed successfully.';
      setLocalSuccess(successMsg);
      onNotify?.('success', successMsg);
      setManualEntryPrice('');
      setManualTargetPrice('');
      setManualStopLossPrice('');
      await loadActivePositions();
      await loadRuleLogs();
      if (savedConfig) onSaved?.(savedConfig);
    } catch (err: any) {
      const errMsg = err?.message || 'Failed to execute manual trade.';
      setLocalError(errMsg);
      onNotify?.('error', errMsg);
    } finally {
      setExecutingManual(false);
    }
  };

  const handleModifyPosition = async (pos: UnifiedActivePositionOverrideItem) => {
    const rowDraft = positionDrafts[pos.id];
    if (!rowDraft) return;

    const targetNum = rowDraft.targetPrice.trim() ? Number(rowDraft.targetPrice) : undefined;
    const slNum = rowDraft.stopLossPrice.trim() ? Number(rowDraft.stopLossPrice) : undefined;

    if (targetNum !== undefined && (!Number.isFinite(targetNum) || targetNum <= 0)) {
      onNotify?.('error', 'Target price must be a positive number.');
      return;
    }
    if (slNum !== undefined && (!Number.isFinite(slNum) || slNum <= 0)) {
      onNotify?.('error', 'Stop-loss price must be a positive number.');
      return;
    }

    setModifyingPosId(pos.id);
    try {
      const res = await authFetch('/api/admin/manual-trade/modify-position', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: pos.source,
          positionId: pos.id,
          targetPrice: targetNum,
          stopLossPrice: slNum,
          trailingSlEnabled: rowDraft.trailingSlEnabled,
        }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Failed to update position parameters.');
      }
      onNotify?.('success', json.message || `Updated ${pos.tradingsymbol} risk parameters.`);
      await loadActivePositions();
      await loadRuleLogs();
    } catch (err: any) {
      onNotify?.('error', err?.message || 'Unable to modify open position.');
    } finally {
      setModifyingPosId(null);
    }
  };

  const handleRunDiagnostics = async () => {
    if (onRunVerificationSuite) {
      onRunVerificationSuite();
      return;
    }
    setInternalRunningChecks(true);
    try {
      const res = await authFetch('/api/admin/fo/run-verification-suite', { method: 'POST' });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) throw new Error(json?.error || 'Verification failed.');
      onNotify?.(
        json.preLiveTesting?.allPassed ? 'success' : 'error',
        json.preLiveTesting?.allPassed
          ? 'All 6 pre-live verification checks passed.'
          : 'Some pre-live verification checks require attention.'
      );
    } catch (err: any) {
      onNotify?.('error', err?.message || 'Failed to run verification checks.');
    } finally {
      setInternalRunningChecks(false);
    }
  };

  const handleForceLogoutAll = async () => {
    if (onForceLogoutSubscribers) {
      onForceLogoutSubscribers();
      return;
    }
    const execLogout = async () => {
      setInternalLogoutAllBusy(true);
      try {
        const res = await authFetch('/api/admin/subscribers/logout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ all: true }),
        });
        const json = await safeJsonResponse(res);
        if (!res.ok || !json?.success) throw new Error(json?.error || 'Operation failed.');
        onNotify?.('success', `Terminated ${json.loggedOutCount ?? 0} active subscriber session(s).`);
      } catch (err: any) {
        onNotify?.('error', err?.message || 'Unable to terminate sessions.');
      } finally {
        setInternalLogoutAllBusy(false);
      }
    };

    if (onConfirm) {
      onConfirm({
        title: 'Force Logout All Subscribers?',
        message:
          'Every currently logged-in subscriber will be signed out immediately and will need to sign in again.',
        confirmLabel: 'Logout All Subscribers',
        tone: 'danger',
        onConfirm: execLogout,
      });
    } else {
      await execLogout();
    }
  };

  const liveReadiness = modeStatus?.liveReadiness;
  const angelReady = Boolean(liveReadiness?.angelConnected && liveReadiness?.angelAuthenticated);
  const ipReady = Boolean(liveReadiness?.staticIpVerified);

  const computedRiskInr = useMemo(() => {
    if (!draft) return 0;
    const byPct = Math.round((draft.account_capital_inr * draft.risk_per_trade_pct) / 100);
    return Math.min(byPct, draft.max_risk_per_trade_inr);
  }, [draft]);

  const computedProfitLockTriggerInr = useMemo(() => {
    if (!draft) return 0;
    return Math.round((draft.account_capital_inr * draft.daily_profit_lock_trigger_pct) / 100);
  }, [draft]);

  const filteredRuleLogs = useMemo(() => {
    if (ruleLogFilter === 'ALL') return ruleLogs;
    return ruleLogs.filter((entry) => entry.category === ruleLogFilter);
  }, [ruleLogs, ruleLogFilter]);

  const effectiveSoundEnabled = soundEnabled ?? draft?.notifications_audio_enabled ?? true;
  const effectiveVibrationEnabled =
    vibrationEnabled ?? draft?.notifications_vibration_enabled ?? true;
  const effectiveBrowserNotifEnabled =
    notificationsEnabled ?? draft?.notifications_browser_enabled ?? false;

  const panelBody = (
    <form
      onSubmit={handleSaveAndApplyAll}
      className={`bg-[#0B0F19] border border-[#1E293B] rounded-xl overflow-hidden flex flex-col ${
        isModal ? 'w-full max-w-5xl max-h-[90vh] shadow-2xl' : 'w-full'
      }`}
    >
      {/* Top Header */}
      <div className="px-5 py-4 bg-[#131A26] border-b border-[#1E293B] flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <SlidersHorizontal size={17} className="text-[#10B981] shrink-0" />
            <h2 className="font-display text-base sm:text-lg font-bold text-white tracking-tight">
              Settings Console
            </h2>
            <TradingModeBadge mode={activeMode} compact />
            {configReadiness?.failClosedBlocked ? (
              <span className="inline-flex items-center gap-1 text-[11px] font-mono font-semibold text-[#EF4444]">
                <ShieldAlert size={12} />
                <span>Fail-Closed Active</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-[11px] font-mono font-semibold text-[#10B981] tabular-nums">
                <ShieldCheck size={12} />
                <span>Synced · v{draft?.version ?? savedConfig?.version ?? 1}</span>
              </span>
            )}
            {hasUnsavedChanges && (
              <span className="text-[11px] font-mono font-semibold text-amber-400">
                · Unsaved changes
              </span>
            )}
          </div>
          <p className="text-xs text-slate-400 mt-1">
            Single source of truth for Broker API, Strategy Rules, Risk &amp; Target Limits, Lot Sizing,
            and Polling — dynamically synced to every trading engine from Firestore.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={loading}
            onClick={() => loadConfig(true)}
            title="Reload latest persistent settings from Firestore"
            className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#1E293B] bg-[#0B0F19] hover:bg-[#1E293B] text-slate-200 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition-colors whitespace-nowrap"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
            <span>Reload</span>
          </button>
          <button
            type="submit"
            disabled={saving || loading || !draft}
            title="Save to Firestore and immediately apply across all engines"
            className="min-h-[36px] px-4 py-1.5 rounded-lg bg-[#10B981] hover:bg-emerald-500 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition-colors whitespace-nowrap"
          >
            <Save size={13} />
            <span>{saving ? 'Saving...' : 'Save & Apply All'}</span>
          </button>
          {isModal && onClose && (
            <button
              type="button"
              onClick={onClose}
              title="Close Settings Console"
              aria-label="Close Settings Console"
              className="min-h-[36px] min-w-[36px] rounded-lg border border-[#1E293B] bg-[#0B0F19] hover:bg-[#1E293B] text-slate-300 flex items-center justify-center cursor-pointer transition-colors"
            >
              <X size={15} />
            </button>
          )}
        </div>
      </div>

      {/* Master Execution Controls Strip (Always Visible in Settings Console) */}
      {draft && (
        <div className="px-5 py-3 bg-[#131A26]/70 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-4">
            {/* Master Auto-Execute Mode (Real-Time Sync Across All Subscribers) */}
            <div className="flex items-center gap-2.5">
              <Zap
                size={14}
                className={draft.auto_trading_enabled ? 'text-[#10B981]' : 'text-slate-500'}
              />
              <div className="text-xs">
                <span className="font-semibold text-white">Master Auto-Trading</span>
                <span
                  className={`ml-1.5 font-mono text-[11px] font-semibold ${
                    draft.auto_trading_enabled ? 'text-[#10B981]' : 'text-amber-300'
                  }`}
                >
                  {draft.auto_trading_enabled ? 'ON (All Subscribers)' : 'OFF (Admin Locked)'}
                </span>
              </div>
              <ToggleSwitch
                checked={draft.auto_trading_enabled}
                disabled={saving}
                onChange={(v) => handleInstantMasterAutoToggle(v)}
                label="Master Auto-Trading Mode (All Subscribers)"
              />
            </div>

            <div className="h-5 w-px bg-[#1E293B] hidden sm:block" />

            {/* Master Trading Mode (Paper / Live with Confirmation Modal) */}
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-slate-300 whitespace-nowrap">
                Trading Mode:
              </span>
              <div className="inline-flex rounded-lg border border-[#1E293B] bg-[#0B0F19] p-0.5">
                <button
                  type="button"
                  disabled={switchingGlobalMode || internalModeBusy}
                  onClick={() => handleStandaloneModeSwitch('PAPER')}
                  className={`px-3 py-1 rounded-md text-xs font-semibold cursor-pointer transition-colors whitespace-nowrap ${
                    activeMode === 'PAPER'
                      ? 'bg-[#10B981] text-slate-950'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Paper
                </button>
                <button
                  type="button"
                  disabled={switchingGlobalMode || internalModeBusy}
                  onClick={() => handleStandaloneModeSwitch('LIVE')}
                  className={`px-3 py-1 rounded-md text-xs font-semibold cursor-pointer transition-colors whitespace-nowrap ${
                    activeMode === 'LIVE'
                      ? 'bg-[#EF4444] text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Live
                </button>
              </div>
            </div>
          </div>

          {/* Clear Emergency Stop Button */}
          <div className="flex items-center gap-2">
            {emergencyStopActive && (
              <span className="text-[11px] font-mono font-semibold text-[#EF4444]">
                EMERGENCY STOP ACTIVE
              </span>
            )}
            <button
              type="button"
              disabled={clearingEmergencyStop}
              onClick={handleClearEmergencyStop}
              className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition-colors whitespace-nowrap ${
                emergencyStopActive
                  ? 'bg-[#EF4444] hover:bg-red-500 text-white border border-red-400/50'
                  : 'border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-amber-300'
              }`}
            >
              <ShieldAlert size={13} />
              <span>
                {clearingEmergencyStop ? 'Clearing...' : 'Clear Emergency Stop'}
              </span>
            </button>
          </div>
        </div>
      )}

      {/* Consolidated Navigation Bar */}
      <div className="px-5 pt-2.5 bg-[#0B0F19] border-b border-[#1E293B] flex items-center gap-1 overflow-x-auto">
        {TABS.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              title={`Open ${tab.label}`}
              className={`px-3.5 py-2.5 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap border-b-2 cursor-pointer transition-colors ${
                active
                  ? 'border-[#10B981] text-white'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              <Icon size={13} className={active ? 'text-[#10B981]' : 'text-slate-500'} />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Inline Feedback Banners */}
      {(localError || localSuccess || modeError || configReadiness?.failClosedBlocked) && (
        <div className="px-5 pt-3 space-y-2">
          {configReadiness?.failClosedBlocked && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200 flex items-center gap-2">
              <ShieldAlert size={14} className="text-amber-400 shrink-0" />
              <span>
                Fail-Closed Protection Active: Persistent settings could not be verified from Firestore.
                Automated entries are halted until cloud configuration loads cleanly.
              </span>
            </div>
          )}
          {(localError || modeError) && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200 flex items-center gap-2">
              <ShieldAlert size={14} className="text-rose-400 shrink-0" />
              <span>{localError || modeError}</span>
            </div>
          )}
          {localSuccess && (
            <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-200 flex items-center gap-2">
              <CheckCircle2 size={14} className="text-emerald-400 shrink-0" />
              <span>{localSuccess}</span>
            </div>
          )}
        </div>
      )}

      {/* Main Scrollable Content */}
      <div className={`p-5 space-y-5 ${isModal ? 'overflow-y-auto flex-1' : ''}`}>
        {loading || !draft ? (
          <div className="py-12 text-center text-xs text-slate-400 flex items-center justify-center gap-2">
            <RefreshCw size={14} className="animate-spin text-orange-400" />
            <span>Hydrating centralized Admin Settings from Firestore database...</span>
          </div>
        ) : (
          <>
            {/* ============================================================
                TAB 1: BROKER & API CONFIGURATION
            ============================================================ */}
            {activeTab === 'broker' && (
              <div className="space-y-5">
                {/* Master Paper / Live Trading Mode */}
                <div className="rounded-xl bg-[#070D19] border border-slate-800 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                        Master Execution Mode (Paper vs Live)
                      </h3>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        Controls order routing globally across Auto-Execution, Scanner, and Manual
                        Overrides. Live Mode requires verified Angel One SmartAPI + Static IP.
                      </p>
                    </div>
                    <div className="inline-flex rounded-lg border border-slate-700 bg-[#0B1221] p-0.5">
                      <button
                        type="button"
                        disabled={switchingGlobalMode || internalModeBusy}
                        onClick={() => handleStandaloneModeSwitch('PAPER')}
                        className={`px-3.5 py-1.5 rounded-md text-xs font-semibold cursor-pointer transition-colors ${
                          activeMode === 'PAPER'
                            ? 'bg-emerald-500 text-slate-950'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        Paper Mode
                      </button>
                      <button
                        type="button"
                        disabled={switchingGlobalMode || internalModeBusy}
                        onClick={() => handleStandaloneModeSwitch('LIVE')}
                        className={`px-3.5 py-1.5 rounded-md text-xs font-semibold cursor-pointer transition-colors ${
                          activeMode === 'LIVE'
                            ? 'bg-rose-500 text-white'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        Live Mode
                      </button>
                    </div>
                  </div>
                </div>

                {/* Angel One SmartAPI & Static IP Status Grid */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {/* Angel One SmartAPI Card */}
                  <div className="rounded-xl bg-[#070D19] border border-slate-800 p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Link2
                          size={15}
                          className={angelReady ? 'text-emerald-400' : 'text-rose-400'}
                        />
                        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                          Angel One SmartAPI Session
                        </h3>
                      </div>
                      <span
                        className={`font-mono text-xs font-semibold ${
                          angelReady ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {angelReady ? 'CONNECTED' : 'DISCONNECTED'}
                      </span>
                    </div>

                    <div className="text-xs text-slate-400 space-y-1 font-mono tabular-nums">
                      <div className="flex justify-between">
                        <span className="text-slate-500">Auth Status</span>
                        <span className={angelReady ? 'text-emerald-300' : 'text-slate-300'}>
                          {angelReady ? 'Authenticated' : 'Session Required'}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-500">Auto-Order Routing</span>
                        <span className="text-slate-200">
                          {activeMode === 'LIVE' && angelReady && ipReady
                            ? 'Angel One Live'
                            : 'Simulated Paper'}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setShowBrokerForm((v) => !v)}
                        className="min-h-[34px] px-3 py-1.5 rounded-lg bg-orange-500/15 hover:bg-orange-500/25 border border-orange-500/40 text-orange-300 text-xs font-semibold cursor-pointer transition-colors"
                      >
                        {showBrokerForm
                          ? 'Hide Credentials Form'
                          : angelReady
                          ? 'Update / Reconnect API'
                          : 'Connect Angel One'}
                      </button>
                      {angelReady && (
                        <button
                          type="button"
                          disabled={disconnectingBroker}
                          onClick={handleDisconnectAngelOne}
                          className="min-h-[34px] px-3 py-1.5 rounded-lg border border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition-colors"
                        >
                          <Unlink size={12} />
                          <span>{disconnectingBroker ? 'Disconnecting...' : 'Disconnect'}</span>
                        </button>
                      )}
                    </div>

                    {showBrokerForm && (
                      <div className="pt-3 border-t border-slate-800 space-y-2.5">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          <label className="space-y-1 block">
                            <span className="text-[11px] font-medium text-slate-300">
                              Client Code
                            </span>
                            <input
                              type="text"
                              value={clientCodeInput}
                              onChange={(e) => setClientCodeInput(e.target.value)}
                              placeholder="e.g. A123456"
                              className="w-full h-9 px-3 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs focus:outline-none focus:border-orange-500"
                            />
                          </label>
                          <label className="space-y-1 block">
                            <span className="text-[11px] font-medium text-slate-300">
                              MPIN / Password
                            </span>
                            <input
                              type="password"
                              value={mpinInput}
                              onChange={(e) => setMpinInput(e.target.value)}
                              placeholder="4-digit MPIN"
                              className="w-full h-9 px-3 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs focus:outline-none focus:border-orange-500"
                            />
                          </label>
                          <label className="space-y-1 block">
                            <span className="text-[11px] font-medium text-slate-300">
                              SmartAPI Key (Optional if saved)
                            </span>
                            <input
                              type="password"
                              value={apiKeyInput}
                              onChange={(e) => setApiKeyInput(e.target.value)}
                              placeholder="Angel One API Key"
                              className="w-full h-9 px-3 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs focus:outline-none focus:border-orange-500"
                            />
                          </label>
                          <label className="space-y-1 block">
                            <span className="text-[11px] font-medium text-slate-300">
                              6-Digit TOTP (or Base32 Secret below)
                            </span>
                            <input
                              type="text"
                              value={totpInput}
                              onChange={(e) => setTotpInput(e.target.value)}
                              placeholder="123456"
                              className="w-full h-9 px-3 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs focus:outline-none focus:border-orange-500"
                            />
                          </label>
                        </div>
                        <label className="space-y-1 block">
                          <span className="text-[11px] font-medium text-slate-300">
                            TOTP Base32 Secret (For automatic daily re-login)
                          </span>
                          <input
                            type="password"
                            value={totpSecretInput}
                            onChange={(e) => setTotpSecretInput(e.target.value)}
                            placeholder="Optional Base32 Secret Key"
                            className="w-full h-9 px-3 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs focus:outline-none focus:border-orange-500"
                          />
                        </label>
                        <button
                          type="button"
                          disabled={connectingBroker}
                          onClick={handleConnectAngelOne}
                          className="min-h-[34px] px-4 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold cursor-pointer disabled:opacity-50 transition-colors"
                        >
                          {connectingBroker ? 'Authenticating...' : 'Authenticate SmartAPI'}
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Static Outbound IP Verification Card */}
                  <div className="rounded-xl bg-[#070D19] border border-slate-800 p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Network
                          size={15}
                          className={ipReady ? 'text-emerald-400' : 'text-amber-400'}
                        />
                        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                          Fixed Static Outbound IP
                        </h3>
                      </div>
                      <span
                        className={`font-mono text-xs font-semibold ${
                          ipReady ? 'text-emerald-400' : 'text-amber-300'
                        }`}
                      >
                        {ipReady ? 'VERIFIED' : 'PENDING'}
                      </span>
                    </div>

                    <div className="text-xs text-slate-400 space-y-1 font-mono tabular-nums">
                      <div className="flex justify-between">
                        <span className="text-slate-500">Registered Static IP</span>
                        <span className="text-slate-200">
                          {liveReadiness?.configuredStaticIp || 'Configured in Vault'}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-500">Live Order Gate</span>
                        <span className={ipReady ? 'text-emerald-300' : 'text-amber-300'}>
                          {ipReady ? 'Unlocked (IP Whitelisted)' : 'Blocked until IP Verified'}
                        </span>
                      </div>
                    </div>

                    <div className="pt-1">
                      <button
                        type="button"
                        disabled={loadingGlobalMode || verifyingIp}
                        onClick={handleVerifyStaticIpAndApi}
                        className="min-h-[34px] px-3.5 py-1.5 rounded-lg border border-slate-700 bg-[#0B1221] hover:bg-slate-800 text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition-colors"
                      >
                        <ShieldCheck size={13} className="text-emerald-400" />
                        <span>
                          {verifyingIp || loadingGlobalMode
                            ? 'Verifying Static IP & API...'
                            : 'Verify Static IP & API'}
                        </span>
                      </button>
                    </div>
                  </div>
                </div>

                {/* Centralized Persistent Cloud Database (Firestore) */}
                <div className="rounded-xl bg-[#070D19] border border-slate-800 p-4 flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <Cloud
                        size={15}
                        className={firebaseUser ? 'text-emerald-400' : 'text-amber-400'}
                      />
                      <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                        Centralized Cloud Database Persistence (Firestore)
                      </h3>
                    </div>
                    <p className="text-[11px] text-slate-400">
                      All Admin Settings persist under a single global Firestore document so they
                      survive logout, browser clears, and server restarts.
                    </p>
                    <div className="text-[11px] font-mono text-slate-400 flex flex-wrap items-center gap-x-4 gap-y-1">
                      <span>
                        Status:{' '}
                        <strong
                          className={firebaseUser ? 'text-emerald-400' : 'text-amber-300'}
                        >
                          {firebaseUser
                            ? `LINKED (${firebaseUser.email || 'Verified Admin'})`
                            : 'GOOGLE AUTH REQUIRED TO WRITE'}
                        </strong>
                      </span>
                      {cloudSyncedAt && (
                        <span className="text-slate-500">
                          Cloud Synced: {formatDateTimeShort(cloudSyncedAt)}
                        </span>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={linkingCloud}
                    onClick={handleConnectCloudSync}
                    className={`min-h-[34px] px-3.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition-colors ${
                      firebaseUser
                        ? 'border border-slate-700 bg-[#0B1221] hover:bg-slate-800 text-slate-200'
                        : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold'
                    }`}
                  >
                    <Database size={13} />
                    <span>
                      {linkingCloud
                        ? 'Connecting...'
                        : firebaseUser
                        ? 'Switch Google Account'
                        : 'Connect Google Cloud Sync'}
                    </span>
                  </button>
                </div>
              </div>
            )}

            {/* ============================================================
                DEDICATED TAB: TRADING RULES CONTROL (Independent ON / OFF Switches)
            ============================================================ */}
            {activeTab === 'trading-rules-control' && (() => {
              const foRuleItemEnabled = Boolean(
                draft.rule_sets?.new_rules_items?.fo_price_action_confluence ??
                  draft.fo_entry_confluence?.enabled ??
                  true
              );
              const first5mOrbEnabled = Boolean(
                draft.rule_sets?.new_rules_items?.first_5m_orb ?? true
              );
              const tradingViewJayGaneshEnabled = Boolean(
                draft.rule_sets?.new_rules_items?.tradingview_jay_ganesh_v3 ?? false
              );
              const activeOldModulesCount = STRATEGY_MODULE_ITEMS.filter(
                (item) =>
                  (draft.strategy_modules?.[item.key] ?? DEFAULT_STRATEGY_MODULES[item.key]) === true
              ).length;
              const activeNewRulesCount = [
                foRuleItemEnabled,
                first5mOrbEnabled,
                tradingViewJayGaneshEnabled,
              ].filter(Boolean).length;
              const totalEnabledRules = activeOldModulesCount + activeNewRulesCount;
              const ruleSetStatusLabel =
                activeOldModulesCount > 0 && activeNewRulesCount > 0
                  ? 'HYBRID (LEGACY + NEW)'
                  : activeOldModulesCount > 0
                  ? 'LEGACY RULES'
                  : activeNewRulesCount > 0
                  ? 'NEW RULES'
                  : 'ALL PAUSED';
              const isLegacyOnly = activeOldModulesCount > 0 && activeNewRulesCount === 0;
              const isNewOnly = activeNewRulesCount > 0 && activeOldModulesCount === 0;

              return (
                <div className="space-y-6">
                  {/* SECTION A: Active Rule Set Engine (Top Banner) */}
                  <div className="rounded-xl bg-[#131A26] border border-[#1E293B] p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <ShieldCheck size={17} className="text-[#10B981] shrink-0" />
                        <h3 className="text-sm sm:text-base font-bold text-white tracking-tight">
                          Active Rule Set Engine
                        </h3>
                        <span
                          className={`font-mono text-[11px] font-bold px-2.5 py-0.5 rounded-md border tabular-nums ${
                            totalEnabledRules > 0
                              ? 'bg-[#10B981]/15 border-[#10B981]/45 text-[#10B981]'
                              : 'bg-[#EF4444]/15 border-[#EF4444]/45 text-[#EF4444]'
                          }`}
                        >
                          {ruleSetStatusLabel} · {totalEnabledRules}/8 ON
                        </span>
                      </div>
                      <p className="text-xs text-slate-400">
                        Switch between Legacy Rules and New Rules presets, or toggle any individual rule independently below.
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0" role="group" aria-label="Rule Set Engine Switch">
                      <div className="inline-flex rounded-xl border border-[#1E293B] bg-[#0B0F19] p-1">
                        <button
                          type="button"
                          onClick={() => applyIndependentRulePreset('OLD_ONLY')}
                          className={`min-h-[38px] px-4 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-colors whitespace-nowrap ${
                            isLegacyOnly
                              ? 'bg-[#10B981] text-slate-950'
                              : 'text-slate-300 hover:text-white'
                          }`}
                        >
                          Legacy Rules
                        </button>
                        <button
                          type="button"
                          onClick={() => applyIndependentRulePreset('NEW_ONLY')}
                          className={`min-h-[38px] px-4 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-colors whitespace-nowrap ${
                            isNewOnly
                              ? 'bg-[#10B981] text-slate-950'
                              : 'text-slate-300 hover:text-white'
                          }`}
                        >
                          New Rules
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={() => applyIndependentRulePreset('ALL_ON')}
                        className="min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-semibold border bg-[#0B0F19] border-[#1E293B] text-slate-300 hover:border-[#10B981]/50 hover:text-white cursor-pointer transition-colors"
                      >
                        Enable All
                      </button>
                      <button
                        type="button"
                        onClick={() => applyIndependentRulePreset('ALL_OFF')}
                        className="min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-semibold border bg-[#0B0F19] border-[#1E293B] text-slate-400 hover:border-[#EF4444]/50 hover:text-[#EF4444] cursor-pointer transition-colors"
                      >
                        Turn All OFF
                      </button>
                    </div>
                  </div>

                  {/* SECTION B: Existing Global Risk & Execution Rules (Clean 3x2 Card Grid) */}
                  <section aria-label="Global Risk and Execution Rules" className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-bold text-white tracking-tight">
                        Global Risk &amp; Execution Rules
                      </h3>
                      <span className="text-[11px] font-mono text-slate-400 tabular-nums">
                        Locked Trade Lots: {targetStrategyLots} {targetStrategyLots === 1 ? 'Lot' : 'Lots'}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                      {/* 1. Global Trailing Stop-Loss (TSL) */}
                      <div className="rounded-xl bg-[#131A26] border border-[#1E293B] p-4 flex flex-col justify-between gap-3">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="text-sm font-semibold text-white">
                              Global Trailing Stop-Loss (TSL)
                            </div>
                            <p className="text-xs text-slate-400 mt-1">
                              Auto-trails stop-loss upward on all open trades
                            </p>
                          </div>
                          <ToggleSwitch
                            checked={draft.trailing_sl_enabled !== false}
                            onChange={(v) => {
                              updateField('trailing_sl_enabled', v);
                              onSavedToast?.('Saved!');
                            }}
                            label="Global Trailing Stop-Loss"
                          />
                        </div>
                        <label className="pt-2.5 border-t border-[#1E293B] flex items-center justify-between gap-2 text-xs">
                          <span className="text-slate-400">Initial SL (xATR)</span>
                          <input
                            type="number"
                            step="any"
                            min={0.5}
                            max={4}
                            value={draft.initial_sl_atr_multiplier}
                            onChange={(e) =>
                              updateField('initial_sl_atr_multiplier', Number(e.target.value))
                            }
                            className="w-24 h-8 px-2.5 rounded-lg bg-[#0B0F19] border border-[#1E293B] text-white font-mono text-xs tabular-nums text-right focus:outline-none focus:border-[#10B981]"
                          />
                        </label>
                      </div>

                      {/* 2. Breakeven Lock */}
                      <div className="rounded-xl bg-[#131A26] border border-[#1E293B] p-4 flex flex-col justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-white">Breakeven Lock</div>
                          <p className="text-xs text-slate-400 mt-1">
                            Moves stop-loss to entry once profit reaches target R:R
                          </p>
                        </div>
                        <label className="pt-2.5 border-t border-[#1E293B] flex items-center justify-between gap-2 text-xs">
                          <span className="text-slate-400">Trigger R:R Ratio</span>
                          <input
                            type="number"
                            step="any"
                            min={0.5}
                            max={3}
                            value={draft.breakeven_trigger_rr}
                            onChange={(e) =>
                              updateField('breakeven_trigger_rr', Number(e.target.value))
                            }
                            className="w-24 h-8 px-2.5 rounded-lg bg-[#0B0F19] border border-[#1E293B] text-white font-mono text-xs tabular-nums text-right focus:outline-none focus:border-[#10B981]"
                          />
                        </label>
                      </div>

                      {/* 3. Daily Hard Square-Off */}
                      <div className="rounded-xl bg-[#131A26] border border-[#1E293B] p-4 flex flex-col justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-white">Daily Hard Square-Off</div>
                          <p className="text-xs text-slate-400 mt-1">
                            Intraday cutoff &amp; expiry rollover times (IST)
                          </p>
                        </div>
                        <div className="pt-2.5 border-t border-[#1E293B] grid grid-cols-2 gap-2.5 text-xs">
                          <label className="space-y-1">
                            <span className="text-[10px] text-slate-400 block">NSE Cutoff</span>
                            <input
                              type="time"
                              value={draft.nse_last_entry_time_ist}
                              onChange={(e) =>
                                updateField('nse_last_entry_time_ist', e.target.value)
                              }
                              className="w-full h-8 px-2 rounded-lg bg-[#0B0F19] border border-[#1E293B] text-white font-mono text-xs tabular-nums focus:outline-none focus:border-[#10B981]"
                            />
                          </label>
                          <label className="space-y-1">
                            <span className="text-[10px] text-slate-400 block">Expiry Rollover</span>
                            <input
                              type="time"
                              value={draft.expiry_rollover_time_ist}
                              onChange={(e) =>
                                updateField('expiry_rollover_time_ist', e.target.value)
                              }
                              className="w-full h-8 px-2 rounded-lg bg-[#0B0F19] border border-[#1E293B] text-white font-mono text-xs tabular-nums focus:outline-none focus:border-[#10B981]"
                            />
                          </label>
                        </div>
                      </div>

                      {/* 4. Daily Loss Limit (Kill Switch) */}
                      <div className="rounded-xl bg-[#131A26] border border-[#1E293B] p-4 flex flex-col justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-white">
                            Daily Loss Limit (Kill Switch)
                          </div>
                          <p className="text-xs text-slate-400 mt-1">
                            Stops new entries after reaching daily max loss cap
                          </p>
                        </div>
                        <label className="pt-2.5 border-t border-[#1E293B] flex items-center justify-between gap-2 text-xs">
                          <span className="text-red-300 font-medium">Max Loss (₹)</span>
                          <input
                            type="number"
                            step="any"
                            min={300}
                            max={500000}
                            value={draft.daily_max_loss_inr}
                            onChange={(e) =>
                              updateField('daily_max_loss_inr', Number(e.target.value))
                            }
                            className="w-28 h-8 px-2.5 rounded-lg bg-[#0B0F19] border border-[#EF4444]/40 text-red-200 font-mono text-xs font-semibold tabular-nums text-right focus:outline-none focus:border-[#EF4444]"
                          />
                        </label>
                      </div>

                      {/* 5. Daily Profit Lock */}
                      <div className="rounded-xl bg-[#131A26] border border-[#1E293B] p-4 flex flex-col justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-white">Daily Profit Lock</div>
                          <p className="text-xs text-slate-400 mt-1">
                            Locks hard profit floor &amp; protects {draft.daily_profit_lock_protect_pct}% peak surplus
                          </p>
                        </div>
                        <label className="pt-2.5 border-t border-[#1E293B] flex items-center justify-between gap-2 text-xs">
                          <span className="text-[#10B981] font-medium">Target Floor (₹)</span>
                          <input
                            type="number"
                            step="any"
                            min={100}
                            max={1000000}
                            value={draft.daily_profit_target_inr ?? 2000}
                            onChange={(e) =>
                              updateField('daily_profit_target_inr', Number(e.target.value))
                            }
                            className="w-28 h-8 px-2.5 rounded-lg bg-[#0B0F19] border border-[#10B981]/40 text-emerald-200 font-mono text-xs font-semibold tabular-nums text-right focus:outline-none focus:border-[#10B981]"
                          />
                        </label>
                      </div>

                      {/* 6. Post-Trade Cooldown */}
                      <div className="rounded-xl bg-[#131A26] border border-[#1E293B] p-4 flex flex-col justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-white">Post-Trade Cooldown</div>
                          <p className="text-xs text-slate-400 mt-1">
                            Pauses entries after consecutive stop-loss exits
                          </p>
                        </div>
                        <label className="pt-2.5 border-t border-[#1E293B] flex items-center justify-between gap-2 text-xs">
                          <span className="text-slate-400">Cooldown (minutes)</span>
                          <input
                            type="number"
                            min={5}
                            max={360}
                            value={draft.cooldown_after_2_losses_min}
                            onChange={(e) =>
                              updateField('cooldown_after_2_losses_min', Number(e.target.value))
                            }
                            className="w-24 h-8 px-2.5 rounded-lg bg-[#0B0F19] border border-[#1E293B] text-white font-mono text-xs tabular-nums text-right focus:outline-none focus:border-[#10B981]"
                          />
                        </label>
                      </div>
                    </div>
                  </section>

                  {/* Additional Existing Trading Rules (Each Independent ON / OFF) */}
                  <div className="rounded-xl border border-[#1E293B] bg-[#131A26] overflow-hidden">
                    <div className="px-4 py-3.5 bg-[#0B0F19]/60 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h4 className="text-xs sm:text-sm font-bold text-white">
                            Existing Trading Rules
                          </h4>
                          <span className="font-mono text-[11px] font-semibold px-2 py-0.5 rounded bg-[#10B981]/15 text-[#10B981] border border-[#10B981]/35 tabular-nums">
                            {activeOldModulesCount}/{STRATEGY_MODULE_ITEMS.length} ON
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-400 mt-0.5">
                          Toggle any strategy independently. Trade lots are controlled exclusively by Target &amp; Respective Lots Calculation ({targetStrategyLots} {targetStrategyLots === 1 ? 'lot' : 'lots'}).
                        </p>
                      </div>
                    </div>

                    <div className="p-4 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                      {STRATEGY_MODULE_ITEMS.map((mod) => {
                        const modOn =
                          (draft.strategy_modules?.[mod.key] ??
                            DEFAULT_STRATEGY_MODULES[mod.key]) === true;
                        return (
                          <div
                            key={mod.key}
                            className={`rounded-xl border p-3.5 flex flex-col justify-between gap-3 transition-colors ${
                              modOn
                                ? 'bg-[#0B0F19] border-[#10B981]/40'
                                : 'bg-[#0B0F19]/60 border-[#1E293B] opacity-85'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2.5">
                              <div className="min-w-0">
                                <div className="text-xs font-semibold text-white leading-snug">
                                  {mod.label}
                                </div>
                                <div className="text-[11px] text-slate-400 mt-0.5 leading-snug">
                                  {mod.subtitle}
                                </div>
                              </div>
                              <ToggleSwitch
                                checked={modOn}
                                onChange={(v) => updateStrategyModule(mod.key, v)}
                                label={`Toggle ${mod.label}`}
                              />
                            </div>
                            <div className="flex items-center justify-between text-[10px] font-mono pt-2 border-t border-[#1E293B]">
                              <span className="text-slate-500">Independent Rule</span>
                              <span
                                className={
                                  modOn
                                    ? 'text-[#10B981] font-bold'
                                    : 'text-[#EF4444] font-semibold'
                                }
                              >
                                {modOn ? 'ON · ACTIVE' : 'OFF · BYPASSED'}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* New Trading Rules (All Preserved with Independent ON / OFF Toggles) */}
                  <div className="rounded-xl border border-[#1E293B] bg-[#131A26] overflow-hidden">
                    <div className="px-4 py-3.5 bg-[#0B0F19]/60 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h4 className="text-xs sm:text-sm font-bold text-white">
                            New Trading Rules
                          </h4>
                          <span className="font-mono text-[11px] font-semibold px-2 py-0.5 rounded bg-[#10B981]/15 text-[#10B981] border border-[#10B981]/35 tabular-nums">
                            {activeNewRulesCount}/3 ON
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-400 mt-0.5">
                          Each new rule has its own independent ON / OFF switch and works standalone or alongside any existing rule.
                        </p>
                      </div>
                    </div>

                    <div className="p-4 space-y-3">
                      {/* New Rule 1: F&O 3-Pillar Confluence */}
                      <div
                        className={`rounded-xl border p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                          foRuleItemEnabled
                            ? 'bg-[#0B0F19] border-[#10B981]/35'
                            : 'bg-[#0B0F19]/60 border-[#1E293B] opacity-85'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xs font-semibold text-white">
                              F&amp;O Entry: Price Action, Volume &amp; Momentum (3-Pillar Confluence)
                            </span>
                            <span
                              className={`text-[10px] font-mono font-bold px-1.5 py-0.5 rounded ${
                                foRuleItemEnabled
                                  ? 'bg-[#10B981]/20 text-[#10B981]'
                                  : 'bg-[#1E293B] text-slate-400'
                              }`}
                            >
                              {foRuleItemEnabled ? 'ON · ACTIVE' : 'OFF · BYPASSED'}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-400 mt-1">
                            Evaluates NIFTY, BANKNIFTY, SENSEX &amp; NSE F&amp;O entries on 5m close with 15m bias (Body ≥{' '}
                            {draft.fo_entry_confluence?.breakout_body_atr_min ?? 1.3}x ATR, Wick ≥{' '}
                            {draft.fo_entry_confluence?.wick_rejection_min_pct ?? 40}%, Vol ≥{' '}
                            {draft.fo_entry_confluence?.volume_surge_multiplier ?? 1.8}x, ADX ≥{' '}
                            {draft.fo_entry_confluence?.adx_min_threshold ?? 20}). When OFF, cleanly bypassed.
                          </p>
                        </div>
                        <div className="flex items-center gap-3 shrink-0">
                          <button
                            type="button"
                            onClick={() => setActiveTab('rules')}
                            className="h-8 px-2.5 rounded-lg border border-[#1E293B] bg-[#131A26] hover:bg-[#1E293B] text-[11px] font-medium text-slate-200 cursor-pointer whitespace-nowrap"
                          >
                            Tune Thresholds
                          </button>
                          <ToggleSwitch
                            checked={foRuleItemEnabled}
                            onChange={(v) => updateNewRuleItem('fo_price_action_confluence', v)}
                            label="Toggle F&O 3-Pillar Confluence Rule"
                          />
                        </div>
                      </div>

                      {/* New Rule 2: 9:15–9:20 AM First 5-Min Candle Breakout */}
                      <div
                        className={`rounded-xl border p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                          first5mOrbEnabled
                            ? 'bg-[#0B0F19] border-[#10B981]/35'
                            : 'bg-[#0B0F19]/60 border-[#1E293B] opacity-85'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xs font-semibold text-white">
                              9:15–9:20 AM First 5-Min Candle Breakout (CE / PE)
                            </span>
                            <span
                              className={`text-[10px] font-mono font-bold px-1.5 py-0.5 rounded ${
                                first5mOrbEnabled
                                  ? 'bg-[#10B981]/20 text-[#10B981]'
                                  : 'bg-[#1E293B] text-slate-400'
                              }`}
                            >
                              {first5mOrbEnabled ? 'ON · ACTIVE' : 'OFF · BYPASSED'}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-400 mt-1">
                            Marks 9:15–9:20 AM IST candle High/Low; Green breakout buys CE, Red breakdown buys PE with 1R breakeven &amp; active step-trailing SL.
                          </p>
                        </div>
                        <div className="flex items-center gap-3 shrink-0">
                          <button
                            type="button"
                            onClick={() =>
                              window.dispatchEvent(
                                new CustomEvent('profitbull:open-settings-console', {
                                  detail: { subTab: 'strategies', strategyTab: 'first-5m-orb' },
                                })
                              )
                            }
                            className="h-8 px-2.5 rounded-lg border border-[#1E293B] bg-[#131A26] hover:bg-[#1E293B] text-[11px] font-medium text-[#10B981] cursor-pointer whitespace-nowrap"
                          >
                            Open Sandbox →
                          </button>
                          <ToggleSwitch
                            checked={first5mOrbEnabled}
                            onChange={(v) => updateNewRuleItem('first_5m_orb', v)}
                            label="Toggle 9:15-9:20 AM First 5-Min Candle Breakout Rule"
                          />
                        </div>
                      </div>

                      {/* New Rule 3: TradingView Webhook — Jay-Ganesh Multisignal V3 (BSE:SENSEX) */}
                      <div
                        className={`rounded-xl border p-3.5 flex flex-col gap-2.5 ${
                          tradingViewJayGaneshEnabled
                            ? 'bg-[#0B0F19] border-[#10B981]/45'
                            : 'bg-[#0B0F19]/60 border-[#1E293B] opacity-85'
                        }`}
                      >
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-xs font-semibold text-white">
                                TradingView Webhook — Jay-Ganesh Multisignal V3 (BSE:SENSEX)
                              </span>
                              <span
                                className={`text-[10px] font-mono font-bold px-1.5 py-0.5 rounded ${
                                  tradingViewJayGaneshEnabled
                                    ? 'bg-[#10B981]/20 text-[#10B981]'
                                    : 'bg-[#1E293B] text-slate-400'
                                }`}
                              >
                                {tradingViewJayGaneshEnabled ? 'ON · LIVE EXECUTION ON' : 'OFF · LOG-ONLY'}
                              </span>
                              {savingTvToggle && (
                                <span className="text-[10px] font-mono text-sky-300">
                                  Saving to Firestore...
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] text-slate-400 mt-1">
                              Routes authenticated BSE:SENSEX CE/PE webhook alerts directly via Angel One BFO &amp; Target Lots independently of SENSEX Scalping. Synced directly with Enable Live Webhook Execution below.
                            </p>
                          </div>
                          <div className="flex items-center gap-3 shrink-0">
                            <ToggleSwitch
                              checked={tradingViewJayGaneshEnabled}
                              disabled={savingTvToggle}
                              onChange={(v) => void handleToggleTradingViewJayGanesh(v)}
                              label="Toggle TradingView Jay-Ganesh Multisignal V3 Rule"
                            />
                          </div>
                        </div>
                        {tvToggleError && (
                          <div
                            role="alert"
                            className="rounded-lg border border-[#EF4444]/45 bg-[#EF4444]/15 px-3 py-2 text-[11px] text-red-100 break-words"
                          >
                            {tvToggleError}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* SECTION C: Trade Notifications & Sound Alerts (New UI Controls Only) */}
                  <TradeNotificationsSettingsCard
                    soundEnabled={effectiveSoundEnabled}
                    onToggleSound={onToggleSound}
                    notificationsEnabled={effectiveBrowserNotifEnabled}
                    setNotificationsEnabled={setNotificationsEnabled}
                    onSavedToast={onSavedToast}
                  />

                  {/* TradingView Webhook — Jay-Ganesh Multisignal V3 Setup, Payload & Logs */}
                  <TradingViewWebhookCard
                    onNotify={onNotify}
                    liveExecutionEnabled={tradingViewJayGaneshEnabled}
                    savingToggle={savingTvToggle}
                    toggleError={tvToggleError}
                    onToggleLiveExecution={handleToggleTradingViewJayGanesh}
                  />

                  {/* Bottom Save Bar */}
                  <div className="rounded-xl bg-[#131A26] border border-[#1E293B] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="text-xs text-slate-300">
                      <strong className="text-white">{totalEnabledRules} of 8</strong> independent rules active · Trade Lots locked to{' '}
                      <strong className="text-[#10B981] font-mono tabular-nums">
                        {targetStrategyLots} {targetStrategyLots === 1 ? 'Lot' : 'Lots'}
                      </strong>{' '}
                      from Target &amp; Respective Lots Calculation.
                    </div>

                    <button
                      type="submit"
                      disabled={saving || loading || !draft}
                      className="min-h-[40px] px-5 py-2 rounded-lg bg-[#10B981] hover:bg-emerald-500 text-slate-950 text-xs font-bold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 transition-colors"
                    >
                      <Save size={14} />
                      <span>{saving ? 'Saving Rules...' : 'Save & Apply Rules'}</span>
                    </button>
                  </div>

                  {/* SECTION D: System & Webhook Health (Bottom Bar) */}
                  <SystemWebhookHealthBar draft={draft} foOverview={foOverview} />
                </div>
              );
            })()}

            {/* ============================================================
                TAB 2: GLOBAL / SHARED RULES (Single Source of Truth)
            ============================================================ */}
            {activeTab === 'rules' && (
              <div className="space-y-5">
                <div className="rounded-xl bg-[#070D19] border border-slate-800 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-slate-300">
                    All shared Stop-Loss, Trailing SL, Capital, Risk/Trade, Daily Loss Cap, Lot Sizing, and Segment rules apply uniformly across enabled strategies.
                  </span>
                  <button
                    type="button"
                    onClick={() => setActiveTab('trading-rules-control')}
                    className="text-orange-400 hover:text-orange-300 font-semibold cursor-pointer whitespace-nowrap"
                  >
                    Manage Old / New Rules →
                  </button>
                </div>

                {/* Collapsible SENSEX Scalping Parameters (BSE BFO) */}
                <div className="rounded-xl bg-[#070D19] border border-slate-800 overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setSensexParamsExpanded((v) => !v)}
                    className="w-full px-4 py-3 bg-[#0B1221] hover:bg-[#0F182B] flex flex-wrap items-center justify-between gap-2 text-left cursor-pointer transition-colors"
                  >
                    <div className="flex items-center gap-2">
                      {sensexParamsExpanded ? (
                        <ChevronDown size={15} className="text-orange-400" />
                      ) : (
                        <ChevronRight size={15} className="text-orange-400" />
                      )}
                      <div>
                        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                          SENSEX Scalping Parameters (BSE BFO)
                        </h3>
                        <p className="text-[11px] text-slate-400 mt-0.5">
                          Protective LIMIT buffer, SL mode, spread cap, post-SL cooldown, scalping timeframe, and momentum surge gates.
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-3 font-mono text-[11px] text-slate-300 tabular-nums">
                      <span>
                        {(draft.sensex_scalping?.sl_mode ?? 'FIXED_POINTS') === 'ATR_1X'
                          ? '1.0x ATR SL'
                          : `${draft.sensex_scalping?.fixed_sl_points ?? 20}pt SL`}
                      </span>
                      <span className="text-slate-600">·</span>
                      <span>LIMIT ±{Number(draft.sensex_scalping?.limit_buffer_points ?? 1.5).toFixed(2)}pt</span>
                      <span className="text-slate-600">·</span>
                      <span>{draft.sensex_scalping?.scalping_timeframe ?? '1m'} TF</span>
                    </div>
                  </button>

                  {sensexParamsExpanded && (
                    <div className="p-4 border-t border-slate-800 space-y-3">
                      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3 text-xs">
                        <label className="space-y-1 block">
                          <span className="text-[11px] text-slate-400">SL Mode</span>
                          <select
                            value={draft.sensex_scalping?.sl_mode ?? 'FIXED_POINTS'}
                            onChange={(e) =>
                              updateSensexScalping(
                                'sl_mode',
                                e.target.value === 'ATR_1X' ? 'ATR_1X' : 'FIXED_POINTS'
                              )
                            }
                            className="w-full h-9 px-2 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs focus:outline-none focus:border-orange-500"
                          >
                            <option value="FIXED_POINTS">Fixed Pts</option>
                            <option value="ATR_1X">1.0x ATR(14)</option>
                          </select>
                        </label>

                        <label className="space-y-1 block">
                          <span className="text-[11px] text-slate-400">Fixed SL (pts)</span>
                          <input
                            type="number"
                            min={10}
                            max={40}
                            step="any"
                            value={draft.sensex_scalping?.fixed_sl_points ?? 20}
                            onChange={(e) =>
                              updateSensexScalping('fixed_sl_points', Number(e.target.value))
                            }
                            className="w-full h-9 px-2.5 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-orange-500"
                          />
                        </label>

                        <label className="space-y-1 block">
                          <span className="text-[11px] text-slate-400">LIMIT Buffer (pts)</span>
                          <input
                            type="number"
                            min={0.05}
                            max={10}
                            step="any"
                            value={draft.sensex_scalping?.limit_buffer_points ?? 1.5}
                            onChange={(e) =>
                              updateSensexScalping('limit_buffer_points', Number(e.target.value))
                            }
                            className="w-full h-9 px-2.5 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-orange-500"
                          />
                        </label>

                        <label className="space-y-1 block">
                          <span className="text-[11px] text-slate-400">Max Spread (pts)</span>
                          <input
                            type="number"
                            min={0.5}
                            max={10}
                            step="any"
                            value={draft.sensex_scalping?.max_spread_points ?? 2.5}
                            onChange={(e) =>
                              updateSensexScalping('max_spread_points', Number(e.target.value))
                            }
                            className="w-full h-9 px-2.5 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-orange-500"
                          />
                        </label>

                        <label className="space-y-1 block">
                          <span className="text-[11px] text-slate-400">SL Cooldown (min)</span>
                          <input
                            type="number"
                            min={5}
                            max={15}
                            step="any"
                            value={draft.sensex_scalping?.post_sl_cooldown_min ?? 7}
                            onChange={(e) =>
                              updateSensexScalping('post_sl_cooldown_min', Number(e.target.value))
                            }
                            className="w-full h-9 px-2.5 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-orange-500"
                          />
                        </label>

                        <label className="space-y-1 block">
                          <span className="text-[11px] text-slate-400">Scalping TF</span>
                          <select
                            value={draft.sensex_scalping?.scalping_timeframe ?? '1m'}
                            onChange={(e) =>
                              updateSensexScalping(
                                'scalping_timeframe',
                                e.target.value === '3m' ? '3m' : '1m'
                              )
                            }
                            className="w-full h-9 px-2 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs focus:outline-none focus:border-orange-500"
                          >
                            <option value="1m">1m Entry / 5m Trend</option>
                            <option value="3m">3m Entry / 5m Trend</option>
                          </select>
                        </label>

                        <label className="space-y-1 block">
                          <span className="text-[11px] text-slate-400">ADX Min</span>
                          <input
                            type="number"
                            min={10}
                            max={35}
                            step="any"
                            value={draft.sensex_scalping?.adx_min_threshold ?? 18}
                            onChange={(e) =>
                              updateSensexScalping('adx_min_threshold', Number(e.target.value))
                            }
                            className="w-full h-9 px-2.5 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-orange-500"
                          />
                        </label>

                        <label className="space-y-1 block">
                          <span className="text-[11px] text-slate-400">Vol Surge (x)</span>
                          <input
                            type="number"
                            min={1}
                            max={3}
                            step="any"
                            value={draft.sensex_scalping?.volume_multiplier_min ?? 1.2}
                            onChange={(e) =>
                              updateSensexScalping('volume_multiplier_min', Number(e.target.value))
                            }
                            className="w-full h-9 px-2.5 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-orange-500"
                          />
                        </label>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/70 text-xs">
                        <span className="text-slate-300">
                          Partial Profit Booking (50% Exit @ 1:1.5R, trail remainder on 9-EMA)
                        </span>
                        <ToggleSwitch
                          checked={draft.sensex_scalping?.partial_exit_enabled ?? true}
                          onChange={(v) => updateSensexScalping('partial_exit_enabled', v)}
                          label="SENSEX 50% Partial Exit at 1:1.5R"
                        />
                      </div>
                    </div>
                  )}
                </div>

                {/* F&O Entry: Price Action, Volume & Momentum (Strict 3-Pillar F&O Options Confluence) */}
                <div className="rounded-xl bg-[#070D19] border border-emerald-500/30 p-4 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-xs font-bold uppercase tracking-wider text-emerald-300">
                          F&amp;O Entry: Price Action, Volume &amp; Momentum
                        </h3>
                        <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-[10px] font-mono text-emerald-300">
                          NIFTY · BANKNIFTY · SENSEX · NSE F&amp;O Only
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        All 3 pillars must confirm on 5m candle close (+ 15m HTF trend bias) before firing an F&amp;O entry.
                        MCX rules, Trailing SL, Initial SL, Breakeven, Partial Book, Time Exit &amp; Daily Caps remain unchanged. Live reload updates scanner immediately without disturbing open trades.
                      </p>
                    </div>
                    <div className="flex items-center gap-2 text-xs">
                      <span className="text-slate-300 font-medium">3-Pillar Gate</span>
                      <ToggleSwitch
                        checked={draft.fo_entry_confluence?.enabled ?? true}
                        onChange={(v) => updateFoEntryConfluence('enabled', v)}
                        label="Enable F&O 3-Pillar Confluence Entry"
                      />
                    </div>
                  </div>

                  {/* Pillar A: Price Action Structure */}
                  <div className="rounded-lg bg-[#0B1221] border border-slate-800/90 p-3.5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-sky-300">
                        A. Price Action Structure (Breakout / Pullback Rejection &amp; No Chasing)
                      </span>
                      <div className="flex items-center gap-2 text-[11px] text-slate-300">
                        <span>Spot vs VWAP Align</span>
                        <ToggleSwitch
                          checked={draft.fo_entry_confluence?.require_vwap_alignment ?? true}
                          onChange={(v) => updateFoEntryConfluence('require_vwap_alignment', v)}
                          label="Require Spot vs VWAP Alignment"
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      <label className="block space-y-1">
                        <span className="text-[11px] text-slate-400">Breakout Body Min (×ATR14)</span>
                        <input
                          type="number"
                          step="any"
                          min={0.5}
                          max={3.0}
                          value={draft.fo_entry_confluence?.breakout_body_atr_min ?? 1.3}
                          onChange={(e) =>
                            updateFoEntryConfluence(
                              'breakout_body_atr_min',
                              Number(e.target.value || 1.3)
                            )
                          }
                          className="w-full px-2.5 py-1.5 rounded-lg bg-[#070D19] border border-slate-700 text-xs font-mono text-white"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-[11px] text-slate-400">Pullback Wick Rejection Min (%)</span>
                        <input
                          type="number"
                          step="any"
                          min={20}
                          max={70}
                          value={draft.fo_entry_confluence?.wick_rejection_min_pct ?? 40}
                          onChange={(e) =>
                            updateFoEntryConfluence(
                              'wick_rejection_min_pct',
                              Number(e.target.value || 40)
                            )
                          }
                          className="w-full px-2.5 py-1.5 rounded-lg bg-[#070D19] border border-slate-700 text-xs font-mono text-white"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-[11px] text-slate-400">Max Extension vs VWAP/EMA (×ATR)</span>
                        <input
                          type="number"
                          step="any"
                          min={0.5}
                          max={5.0}
                          value={draft.fo_entry_confluence?.max_extension_atr ?? 2.0}
                          onChange={(e) =>
                            updateFoEntryConfluence(
                              'max_extension_atr',
                              Number(e.target.value || 2.0)
                            )
                          }
                          className="w-full px-2.5 py-1.5 rounded-lg bg-[#070D19] border border-slate-700 text-xs font-mono text-white"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-[11px] text-slate-400">5m Swing Lookback (Candles)</span>
                        <input
                          type="number"
                          step="any"
                          min={3}
                          max={20}
                          value={draft.fo_entry_confluence?.swing_lookback_candles ?? 8}
                          onChange={(e) =>
                            updateFoEntryConfluence(
                              'swing_lookback_candles',
                              Number(e.target.value || 8)
                            )
                          }
                          className="w-full px-2.5 py-1.5 rounded-lg bg-[#070D19] border border-slate-700 text-xs font-mono text-white"
                        />
                      </label>
                    </div>
                  </div>

                  {/* Pillar B: Volume Confirmation */}
                  <div className="rounded-lg bg-[#0B1221] border border-slate-800/90 p-3.5 space-y-3">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-amber-300">
                      B. Volume Confirmation (20-Period Avg Surge &amp; Pullback Contraction)
                    </span>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <label className="block space-y-1">
                        <span className="text-[11px] text-slate-400">Volume Surge Multiplier (× Avg)</span>
                        <input
                          type="number"
                          step="any"
                          min={1.0}
                          max={5.0}
                          value={draft.fo_entry_confluence?.volume_surge_multiplier ?? 1.8}
                          onChange={(e) =>
                            updateFoEntryConfluence(
                              'volume_surge_multiplier',
                              Number(e.target.value || 1.8)
                            )
                          }
                          className="w-full px-2.5 py-1.5 rounded-lg bg-[#070D19] border border-slate-700 text-xs font-mono text-white"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-[11px] text-slate-400">Average Volume Lookback (Bars)</span>
                        <input
                          type="number"
                          step="any"
                          min={5}
                          max={50}
                          value={draft.fo_entry_confluence?.volume_lookback_candles ?? 20}
                          onChange={(e) =>
                            updateFoEntryConfluence(
                              'volume_lookback_candles',
                              Number(e.target.value || 20)
                            )
                          }
                          className="w-full px-2.5 py-1.5 rounded-lg bg-[#070D19] border border-slate-700 text-xs font-mono text-white"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-[11px] text-slate-400">Pullback Contraction Max (× Avg)</span>
                        <input
                          type="number"
                          step="any"
                          min={0.4}
                          max={1.5}
                          value={draft.fo_entry_confluence?.pullback_contraction_max_ratio ?? 1.0}
                          onChange={(e) =>
                            updateFoEntryConfluence(
                              'pullback_contraction_max_ratio',
                              Number(e.target.value || 1.0)
                            )
                          }
                          className="w-full px-2.5 py-1.5 rounded-lg bg-[#070D19] border border-slate-700 text-xs font-mono text-white"
                        />
                      </label>
                    </div>
                  </div>

                  {/* Pillar C: Momentum Confirmation */}
                  <div className="rounded-lg bg-[#0B1221] border border-slate-800/90 p-3.5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-purple-300">
                        C. Momentum Confirmation (ADX 14 Rising, RSI 14 Zones &amp; 5m EMA 9/21 Slope)
                      </span>
                      <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-300">
                        <div className="flex items-center gap-2">
                          <span>Require ADX Rising</span>
                          <ToggleSwitch
                            checked={draft.fo_entry_confluence?.require_adx_rising ?? true}
                            onChange={(v) => updateFoEntryConfluence('require_adx_rising', v)}
                            label="Require ADX Rising"
                          />
                        </div>
                        <div className="flex items-center gap-2">
                          <span>5m EMA 9/21 + Slope</span>
                          <ToggleSwitch
                            checked={draft.fo_entry_confluence?.require_ema9_ema21_alignment ?? true}
                            onChange={(v) =>
                              updateFoEntryConfluence('require_ema9_ema21_alignment', v)
                            }
                            label="Require 5m EMA 9/21 & Slope Alignment"
                          />
                        </div>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                      <label className="block space-y-1">
                        <span className="text-[11px] text-slate-400">ADX(14) Min</span>
                        <input
                          type="number"
                          step="any"
                          min={10}
                          max={45}
                          value={draft.fo_entry_confluence?.adx_min_threshold ?? 20}
                          onChange={(e) =>
                            updateFoEntryConfluence(
                              'adx_min_threshold',
                              Number(e.target.value || 20)
                            )
                          }
                          className="w-full px-2.5 py-1.5 rounded-lg bg-[#070D19] border border-slate-700 text-xs font-mono text-white"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-[11px] text-emerald-400">CE RSI Min</span>
                        <input
                          type="number"
                          step="any"
                          min={45}
                          max={68}
                          value={draft.fo_entry_confluence?.rsi_ce_min ?? 58}
                          onChange={(e) =>
                            updateFoEntryConfluence('rsi_ce_min', Number(e.target.value || 58))
                          }
                          className="w-full px-2.5 py-1.5 rounded-lg bg-[#070D19] border border-slate-700 text-xs font-mono text-white"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-[11px] text-emerald-400">CE RSI Max (OB Cap)</span>
                        <input
                          type="number"
                          step="any"
                          min={62}
                          max={85}
                          value={draft.fo_entry_confluence?.rsi_ce_max ?? 72}
                          onChange={(e) =>
                            updateFoEntryConfluence('rsi_ce_max', Number(e.target.value || 72))
                          }
                          className="w-full px-2.5 py-1.5 rounded-lg bg-[#070D19] border border-slate-700 text-xs font-mono text-white"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-[11px] text-rose-400">PE RSI Min (OS Floor)</span>
                        <input
                          type="number"
                          step="any"
                          min={15}
                          max={40}
                          value={draft.fo_entry_confluence?.rsi_pe_min ?? 28}
                          onChange={(e) =>
                            updateFoEntryConfluence('rsi_pe_min', Number(e.target.value || 28))
                          }
                          className="w-full px-2.5 py-1.5 rounded-lg bg-[#070D19] border border-slate-700 text-xs font-mono text-white"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-[11px] text-rose-400">PE RSI Max</span>
                        <input
                          type="number"
                          step="any"
                          min={32}
                          max={55}
                          value={draft.fo_entry_confluence?.rsi_pe_max ?? 42}
                          onChange={(e) =>
                            updateFoEntryConfluence('rsi_pe_max', Number(e.target.value || 42))
                          }
                          className="w-full px-2.5 py-1.5 rounded-lg bg-[#070D19] border border-slate-700 text-xs font-mono text-white"
                        />
                      </label>
                    </div>
                  </div>
                </div>

                {/* Core 7 Mandatory Rule Gates */}
                <div className="rounded-xl bg-[#070D19] border border-slate-800 p-4 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                        Active Auto-Execution Rule Gates (100% Required)
                      </h3>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        A signal triggers an order via Angel One SmartAPI only when 100% of enabled
                        rules pass. Any failed filter blocks execution and logs the exact reason.
                      </p>
                    </div>
                    <div className="flex items-center gap-4 text-xs">
                      <div className="flex items-center gap-2">
                        <span className="text-slate-300 font-medium">Auto-Trading</span>
                        <ToggleSwitch
                          checked={draft.auto_trading_enabled}
                          onChange={(v) => updateField('auto_trading_enabled', v)}
                          label="Auto Trading Engine"
                        />
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-slate-300 font-medium">Scanner</span>
                        <ToggleSwitch
                          checked={draft.scanner_enabled}
                          onChange={(v) => updateField('scanner_enabled', v)}
                          label="Signal Scanner"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Mandatory Boolean Rule Switches */}
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
                    <div className="rounded-lg bg-[#0B1221] border border-slate-800 p-3 flex items-center justify-between gap-2">
                      <div>
                        <div className="text-xs font-semibold text-white">
                          Candle-Close Confirm
                        </div>
                        <div className="text-[11px] text-slate-400">No intrabar triggers</div>
                      </div>
                      <ToggleSwitch
                        checked={draft.require_candle_close_confirmation}
                        onChange={(v) => updateField('require_candle_close_confirmation', v)}
                        label="Candle Close Confirmation"
                      />
                    </div>

                    <div className="rounded-lg bg-[#0B1221] border border-slate-800 p-3 flex items-center justify-between gap-2">
                      <div>
                        <div className="text-xs font-semibold text-white">
                          Sideways-Market Filter
                        </div>
                        <div className="text-[11px] text-slate-400">Rejects choppy ADX</div>
                      </div>
                      <ToggleSwitch
                        checked={draft.sideways_market_filter_enabled !== false}
                        onChange={(v) => updateField('sideways_market_filter_enabled', v)}
                        label="Sideways Market Filter"
                      />
                    </div>

                    <div className="rounded-lg bg-[#0B1221] border border-slate-800 p-3 flex items-center justify-between gap-2">
                      <div>
                        <div className="text-xs font-semibold text-white">Trailing Stop-Loss</div>
                        <div className="text-[11px] text-slate-400">Auto-trail active trades</div>
                      </div>
                      <ToggleSwitch
                        checked={draft.trailing_sl_enabled !== false}
                        onChange={(v) => updateField('trailing_sl_enabled', v)}
                        label="Trailing Stop Loss"
                      />
                    </div>

                    <div className="rounded-lg bg-[#0B1221] border border-slate-800 p-3 flex items-center justify-between gap-2">
                      <div>
                        <div className="text-xs font-semibold text-white">Spot vs VWAP</div>
                        <div className="text-[11px] text-slate-400">CE &gt; VWAP · PE &lt; VWAP</div>
                      </div>
                      <ToggleSwitch
                        checked={draft.require_vwap_alignment}
                        onChange={(v) => updateField('require_vwap_alignment', v)}
                        label="VWAP Alignment"
                      />
                    </div>
                  </div>

                  {/* Numeric Strategy Thresholds */}
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                    <label className="space-y-1 block">
                      <span className="text-[11px] font-medium text-slate-300">
                        Min R:R Ratio (1:X)
                      </span>
                      <input
                        type="number"
                        step="any"
                        min={1}
                        max={6}
                        value={draft.min_risk_reward_ratio ?? 2}
                        onChange={(e) =>
                          updateField('min_risk_reward_ratio', Number(e.target.value))
                        }
                        className="w-full h-9 px-2.5 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-orange-500"
                      />
                    </label>

                    <label className="space-y-1 block">
                      <span className="text-[11px] font-medium text-slate-300">
                        Min Signal Score
                      </span>
                      <input
                        type="number"
                        min={50}
                        max={100}
                        value={draft.min_signal_score}
                        onChange={(e) => updateField('min_signal_score', Number(e.target.value))}
                        className="w-full h-9 px-2.5 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-orange-500"
                      />
                    </label>

                    <label className="space-y-1 block">
                      <span className="text-[11px] font-medium text-slate-300">
                        Min ADX(14) Trend
                      </span>
                      <input
                        type="number"
                        step="any"
                        min={10}
                        max={50}
                        value={draft.adx_min_threshold}
                        onChange={(e) => updateField('adx_min_threshold', Number(e.target.value))}
                        className="w-full h-9 px-2.5 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-orange-500"
                      />
                    </label>

                    <label className="space-y-1 block">
                      <span className="text-[11px] font-medium text-slate-300">
                        Breakout Body (xATR)
                      </span>
                      <input
                        type="number"
                        step="any"
                        min={0.5}
                        max={3}
                        value={draft.breakout_body_atr_multiplier}
                        onChange={(e) =>
                          updateField('breakout_body_atr_multiplier', Number(e.target.value))
                        }
                        className="w-full h-9 px-2.5 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-orange-500"
                      />
                    </label>

                    <label className="space-y-1 block">
                      <span className="text-[11px] font-medium text-slate-300">
                        Daily Trade Cap
                      </span>
                      <input
                        type="number"
                        min={1}
                        max={100}
                        value={draft.max_trades_per_day}
                        onChange={(e) => updateField('max_trades_per_day', Number(e.target.value))}
                        className="w-full h-9 px-2.5 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-orange-500"
                      />
                    </label>

                    <label className="space-y-1 block">
                      <span className="text-[11px] font-medium text-slate-300">
                        Daily Max Loss (₹)
                      </span>
                      <input
                        type="number"
                        step="any"
                        min={200}
                        max={500000}
                        value={draft.daily_max_loss_inr}
                        onChange={(e) => updateField('daily_max_loss_inr', Number(e.target.value))}
                        className="w-full h-9 px-2.5 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-orange-500"
                      />
                    </label>
                  </div>

                  {/* Secondary Momentum & Session Filters */}
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 pt-1 border-t border-slate-800/80">
                    <label className="space-y-1 block">
                      <span className="text-[11px] font-medium text-slate-400">RSI Call Min</span>
                      <input
                        type="number"
                        min={45}
                        max={75}
                        value={draft.rsi_bullish_min}
                        onChange={(e) => updateField('rsi_bullish_min', Number(e.target.value))}
                        className="w-full h-9 px-2.5 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-orange-500"
                      />
                    </label>
                    <label className="space-y-1 block">
                      <span className="text-[11px] font-medium text-slate-400">RSI Put Max</span>
                      <input
                        type="number"
                        min={25}
                        max={55}
                        value={draft.rsi_bearish_max}
                        onChange={(e) => updateField('rsi_bearish_max', Number(e.target.value))}
                        className="w-full h-9 px-2.5 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-orange-500"
                      />
                    </label>
                    <label className="space-y-1 block">
                      <span className="text-[11px] font-medium text-slate-400">Vol Surge (x)</span>
                      <input
                        type="number"
                        step="any"
                        min={1}
                        max={5}
                        value={draft.volume_surge_multiplier}
                        onChange={(e) =>
                          updateField('volume_surge_multiplier', Number(e.target.value))
                        }
                        className="w-full h-9 px-2.5 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-orange-500"
                      />
                    </label>
                    <label className="space-y-1 block">
                      <span className="text-[11px] font-medium text-slate-400">NSE Open End</span>
                      <input
                        type="time"
                        value={draft.block_opening_end_ist}
                        onChange={(e) => updateField('block_opening_end_ist', e.target.value)}
                        className="w-full h-9 px-2.5 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs focus:outline-none focus:border-orange-500"
                      />
                    </label>
                    <label className="space-y-1 block">
                      <span className="text-[11px] font-medium text-slate-400">NSE Cutoff IST</span>
                      <input
                        type="time"
                        value={draft.nse_last_entry_time_ist}
                        onChange={(e) => updateField('nse_last_entry_time_ist', e.target.value)}
                        className="w-full h-9 px-2.5 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs focus:outline-none focus:border-orange-500"
                      />
                    </label>
                    <label className="space-y-1 block">
                      <span className="text-[11px] font-medium text-slate-400">MCX Cutoff IST</span>
                      <input
                        type="time"
                        value={draft.mcx_last_entry_time_ist}
                        onChange={(e) => updateField('mcx_last_entry_time_ist', e.target.value)}
                        className="w-full h-9 px-2.5 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs focus:outline-none focus:border-orange-500"
                      />
                    </label>
                  </div>

                  {/* Enabled Segments */}
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mr-1">
                      Segments:
                    </span>
                    {(
                      [
                        ['NIFTY', 'NIFTY'],
                        ['BANKNIFTY', 'BANKNIFTY'],
                        ['FINNIFTY', 'FINNIFTY'],
                        ['SENSEX', 'SENSEX'],
                        ['FO_STOCKS', 'F&O STOCKS'],
                        ['MCX_COMMODITY', 'MCX'],
                      ] as const
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => updateSegment(key, !draft.enabled_segments[key])}
                        className={`px-2.5 py-1 rounded-md border text-[11px] font-mono font-semibold cursor-pointer transition-colors ${
                          draft.enabled_segments[key]
                            ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                            : 'bg-[#0B1221] border-slate-800 text-slate-500'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Strike Selection, Exits & Portfolio Protection */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  {/* Strike & Dynamic Exits */}
                  <div className="rounded-xl bg-[#070D19] border border-slate-800 p-4 space-y-3">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                      Strike Liquidity, Execution &amp; Trailing Exits
                    </h3>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                      <label className="space-y-1 block">
                        <span className="text-[11px] text-slate-400">Delta Min</span>
                        <input
                          type="number"
                          step="any"
                          min={0.3}
                          max={0.75}
                          value={draft.target_delta_min}
                          onChange={(e) => updateField('target_delta_min', Number(e.target.value))}
                          className="w-full h-9 px-2.5 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-orange-500"
                        />
                      </label>
                      <label className="space-y-1 block">
                        <span className="text-[11px] text-slate-400">Delta Max</span>
                        <input
                          type="number"
                          step="any"
                          min={0.35}
                          max={0.85}
                          value={draft.target_delta_max}
                          onChange={(e) => updateField('target_delta_max', Number(e.target.value))}
                          className="w-full h-9 px-2.5 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-orange-500"
                        />
                      </label>
                      <label className="space-y-1 block">
                        <span className="text-[11px] text-slate-400">Max Spread (%)</span>
                        <input
                          type="number"
                          step="any"
                          min={0.2}
                          max={5}
                          value={draft.max_bid_ask_spread_pct}
                          onChange={(e) =>
                            updateField('max_bid_ask_spread_pct', Number(e.target.value))
                          }
                          className="w-full h-9 px-2.5 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-orange-500"
                        />
                      </label>
                      <label className="space-y-1 block">
                        <span className="text-[11px] text-slate-400">Initial SL (xATR)</span>
                        <input
                          type="number"
                          step="any"
                          min={0.5}
                          max={4}
                          value={draft.initial_sl_atr_multiplier}
                          onChange={(e) =>
                            updateField('initial_sl_atr_multiplier', Number(e.target.value))
                          }
                          className="w-full h-9 px-2.5 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-orange-500"
                        />
                      </label>
                      <label className="space-y-1 block">
                        <span className="text-[11px] text-slate-400">Breakeven R:R</span>
                        <input
                          type="number"
                          step="any"
                          min={0.5}
                          max={3}
                          value={draft.breakeven_trigger_rr}
                          onChange={(e) =>
                            updateField('breakeven_trigger_rr', Number(e.target.value))
                          }
                          className="w-full h-9 px-2.5 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-orange-500"
                        />
                      </label>
                      <label className="space-y-1 block">
                        <span className="text-[11px] text-slate-400">Partial Book R:R</span>
                        <input
                          type="number"
                          step="any"
                          min={1}
                          max={4}
                          value={draft.partial_book_rr}
                          onChange={(e) => updateField('partial_book_rr', Number(e.target.value))}
                          className="w-full h-9 px-2.5 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-orange-500"
                        />
                      </label>
                      <label className="space-y-1 block">
                        <span className="text-[11px] text-slate-400">Runner Trail Mode</span>
                        <select
                          value={draft.runner_trail_mode}
                          onChange={(e) =>
                            updateField(
                              'runner_trail_mode',
                              e.target.value as '5m_EMA_9' | 'EMA9_OR_CHANDELIER_1ATR'
                            )
                          }
                          className="w-full h-9 px-2 rounded-lg bg-[#0B1221] border border-slate-700 text-white text-xs focus:outline-none focus:border-orange-500"
                        >
                          <option value="EMA9_OR_CHANDELIER_1ATR">9-EMA / 1.0x Chandelier</option>
                          <option value="5m_EMA_9">5m 9-EMA Close</option>
                        </select>
                      </label>
                      <label className="space-y-1 block">
                        <span className="text-[11px] text-slate-400">Time Exit Candles</span>
                        <input
                          type="number"
                          min={3}
                          max={30}
                          value={draft.time_exit_candles}
                          onChange={(e) => updateField('time_exit_candles', Number(e.target.value))}
                          className="w-full h-9 px-2.5 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-orange-500"
                        />
                      </label>
                      <label className="space-y-1 block">
                        <span className="text-[11px] text-slate-400">Expiry Rollover</span>
                        <input
                          type="time"
                          value={draft.expiry_rollover_time_ist}
                          onChange={(e) => updateField('expiry_rollover_time_ist', e.target.value)}
                          className="w-full h-9 px-2.5 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs focus:outline-none focus:border-orange-500"
                        />
                      </label>
                    </div>

                    <div className="flex items-center justify-between pt-1 border-t border-slate-800/70 text-xs">
                      <span className="text-slate-300">
                        Limit-with-Chase ({draft.limit_chase_max_pct}% /{' '}
                        {draft.limit_chase_timeout_sec}s)
                      </span>
                      <ToggleSwitch
                        checked={draft.order_execution_type === 'LIMIT_WITH_CHASE'}
                        onChange={(v) =>
                          updateField('order_execution_type', v ? 'LIMIT_WITH_CHASE' : 'MARKET')
                        }
                        label="Limit with Chase"
                      />
                    </div>
                  </div>

                  {/* Entry Execution Guards (BUY Entries Only) */}
                  <div className="rounded-xl bg-[#070D19] border border-slate-800 p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                          Entry Execution Guards
                        </h3>
                        <p className="text-[11px] text-slate-400">
                          Applies to BUY entries only — SELL, exit, and stop-loss orders execute immediately.
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void persistConfig(draft)}
                        className="h-8 px-3 rounded-lg bg-orange-500 hover:bg-orange-400 disabled:opacity-50 text-slate-950 font-semibold text-xs transition-colors"
                      >
                        {saving ? 'Saving...' : 'Save Entry Guards'}
                      </button>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div className="rounded-lg bg-[#0B1221] border border-slate-800 p-3 space-y-2.5">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-medium text-slate-200">Enable Spread Guard</span>
                          <ToggleSwitch
                            checked={draft.enableSpreadGuard ?? true}
                            onChange={(v) => updateField('enableSpreadGuard', v)}
                            label="Enable Spread Guard"
                          />
                        </div>
                        <div className="grid grid-cols-2 gap-2.5">
                          <label className="space-y-1 block">
                            <span className="text-[11px] text-slate-400">Max Spread (Index ₹)</span>
                            <input
                              type="number"
                              step="0.05"
                              min={0.05}
                              max={100}
                              value={draft.maxSpreadIndex ?? 1.5}
                              onChange={(e) =>
                                updateField('maxSpreadIndex', Number(e.target.value))
                              }
                              className="w-full h-9 px-2.5 rounded-lg bg-[#070D19] border border-slate-700 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-orange-500"
                            />
                          </label>
                          <label className="space-y-1 block">
                            <span className="text-[11px] text-slate-400">Max Spread (MCX ₹)</span>
                            <input
                              type="number"
                              step="0.05"
                              min={0.05}
                              max={100}
                              value={draft.maxSpreadMcx ?? 3.0}
                              onChange={(e) => updateField('maxSpreadMcx', Number(e.target.value))}
                              className="w-full h-9 px-2.5 rounded-lg bg-[#070D19] border border-slate-700 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-orange-500"
                            />
                          </label>
                        </div>
                      </div>

                      <div className="rounded-lg bg-[#0B1221] border border-slate-800 p-3 space-y-2.5">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-medium text-slate-200">
                            Use Limit Order with Buffer (Entry Only)
                          </span>
                          <ToggleSwitch
                            checked={draft.useLimitEntry ?? true}
                            onChange={(v) => updateField('useLimitEntry', v)}
                            label="Use Limit Order with Buffer"
                          />
                        </div>
                        <div className="grid grid-cols-2 gap-2.5">
                          <label className="space-y-1 block">
                            <span className="text-[11px] text-slate-400">Limit Buffer (₹)</span>
                            <input
                              type="number"
                              step="0.05"
                              min={0}
                              max={50}
                              value={draft.limitEntryBuffer ?? 1.0}
                              onChange={(e) =>
                                updateField('limitEntryBuffer', Number(e.target.value))
                              }
                              className="w-full h-9 px-2.5 rounded-lg bg-[#070D19] border border-slate-700 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-orange-500"
                            />
                          </label>
                          <label className="space-y-1 block">
                            <span className="text-[11px] text-slate-400">
                              Auto-Cancel Timeout (sec)
                            </span>
                            <input
                              type="number"
                              step="1"
                              min={1}
                              max={60}
                              value={draft.limitCancelTimeoutSec ?? 4}
                              onChange={(e) =>
                                updateField('limitCancelTimeoutSec', Number(e.target.value))
                              }
                              className="w-full h-9 px-2.5 rounded-lg bg-[#070D19] border border-slate-700 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-orange-500"
                            />
                          </label>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Risk, Target Limits, Profit-Protection TSL & Drawdown */}
                  <div className="rounded-xl bg-[#070D19] border border-slate-800 p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                        Risk, Target Limits &amp; Profit-Protection TSL
                      </h3>
                      <span className="font-mono text-[11px] text-emerald-400 tabular-nums">
                        Risk/Trade: {formatInr(computedRiskInr)}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      <label className="space-y-1 block">
                        <span className="text-[11px] text-emerald-300 font-semibold">
                          Set Target Limit (₹)
                        </span>
                        <input
                          type="number"
                          step="any"
                          min={100}
                          max={1000000}
                          value={draft.daily_profit_target_inr ?? 2000}
                          onChange={(e) =>
                            updateField('daily_profit_target_inr', Number(e.target.value))
                          }
                          className="w-full h-9 px-2.5 rounded-lg bg-[#0B1221] border border-emerald-500/50 text-emerald-200 font-mono text-xs font-semibold tabular-nums focus:outline-none focus:border-emerald-400"
                        />
                      </label>
                      <label className="space-y-1 block">
                        <span className="text-[11px] text-rose-300 font-semibold">
                          Daily Max Loss (₹)
                        </span>
                        <input
                          type="number"
                          step="any"
                          min={300}
                          max={500000}
                          value={draft.daily_max_loss_inr}
                          onChange={(e) =>
                            updateField('daily_max_loss_inr', Number(e.target.value))
                          }
                          className="w-full h-9 px-2.5 rounded-lg bg-[#0B1221] border border-rose-500/40 text-rose-200 font-mono text-xs font-semibold tabular-nums focus:outline-none focus:border-rose-400"
                        />
                      </label>
                      <label className="space-y-1 block">
                        <span className="text-[11px] text-slate-400">Capital (₹)</span>
                        <input
                          type="number"
                          step="any"
                          min={10000}
                          max={50000000}
                          value={draft.account_capital_inr}
                          onChange={(e) =>
                            updateField('account_capital_inr', Number(e.target.value))
                          }
                          className="w-full h-9 px-2.5 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-orange-500"
                        />
                      </label>
                      <label className="space-y-1 block">
                        <span className="text-[11px] text-slate-400">Risk / Trade (%)</span>
                        <input
                          type="number"
                          step="any"
                          min={0.25}
                          max={5}
                          value={draft.risk_per_trade_pct}
                          onChange={(e) =>
                            updateField('risk_per_trade_pct', Number(e.target.value))
                          }
                          className="w-full h-9 px-2.5 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-orange-500"
                        />
                      </label>
                      <label className="space-y-1 block">
                        <span className="text-[11px] text-slate-400">Max Risk Cap (₹)</span>
                        <input
                          type="number"
                          step="any"
                          min={200}
                          max={100000}
                          value={draft.max_risk_per_trade_inr}
                          onChange={(e) =>
                            updateField('max_risk_per_trade_inr', Number(e.target.value))
                          }
                          className="w-full h-9 px-2.5 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-orange-500"
                        />
                      </label>
                      <label className="space-y-1 block">
                        <span className="text-[11px] text-slate-400">Max Concurrent Trades</span>
                        <input
                          type="number"
                          min={1}
                          max={10}
                          value={draft.max_concurrent_trades ?? draft.max_open_positions}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            setDraft((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    max_concurrent_trades: val,
                                    max_open_positions: val,
                                  }
                                : prev
                            );
                          }}
                          className="w-full h-9 px-2.5 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-orange-500"
                        />
                      </label>
                      <label className="space-y-1 block">
                        <span className="text-[11px] text-slate-400">Consec. Losses</span>
                        <input
                          type="number"
                          min={1}
                          max={10}
                          value={draft.max_consecutive_losses}
                          onChange={(e) =>
                            updateField('max_consecutive_losses', Number(e.target.value))
                          }
                          className="w-full h-9 px-2.5 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-orange-500"
                        />
                      </label>
                      <label className="space-y-1 block">
                        <span className="text-[11px] text-slate-400">Cooldown (min)</span>
                        <input
                          type="number"
                          min={5}
                          max={360}
                          value={draft.cooldown_after_2_losses_min}
                          onChange={(e) =>
                            updateField('cooldown_after_2_losses_min', Number(e.target.value))
                          }
                          className="w-full h-9 px-2.5 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-orange-500"
                        />
                      </label>
                    </div>

                    {/* Profit-Protection Trailing Mode Policy + Drawdown Compact Row */}
                    <div className="pt-2 border-t border-slate-800/70 space-y-2.5">
                      <div className="rounded-lg bg-emerald-500/8 border border-emerald-500/25 px-3 py-2 text-[11px] text-emerald-200/90 leading-relaxed">
                        <strong className="text-emerald-300">Profit-Protection Trailing Mode:</strong>{' '}
                        Reaching {formatInr(draft.daily_profit_target_inr ?? 2000)} does{' '}
                        <strong>not</strong> auto-exit. It locks {formatInr(draft.daily_profit_target_inr ?? 2000)}{' '}
                        as a mandatory hard profit floor, trails SL upward dynamically, and immediately
                        squares off all open positions if P/L reverses back to touch the floor.
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="text-slate-300">
                          Peak Surplus Protection: {draft.daily_profit_lock_protect_pct}% above target
                          (Ref: {formatInr(computedProfitLockTriggerInr)}) · No Recovery Averaging
                        </span>
                        <ToggleSwitch
                          checked={draft.no_recovery_averaging}
                          onChange={(v) => updateField('no_recovery_averaging', v)}
                          label="No Recovery Averaging"
                        />
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-1.5 text-slate-300">
                          <TrendingDown size={13} className="text-orange-400" />
                          <span>Drawdown Mode</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <input
                            type="number"
                            min={1}
                            max={50}
                            disabled={!draft.drawdown_mode_enabled}
                            value={draft.drawdown_trade_count}
                            onChange={(e) =>
                              updateField('drawdown_trade_count', Number(e.target.value))
                            }
                            aria-label="Drawdown trade count"
                            className="w-16 h-8 px-2 rounded-md bg-[#0B1221] border border-slate-700 text-white font-mono text-xs tabular-nums disabled:opacity-45"
                          />
                          <span className="text-[11px] text-slate-500">trades</span>
                          <span className="px-2 py-1 rounded-md bg-[#0B1221] border border-slate-800 text-[11px] font-mono text-emerald-300 tabular-nums">
                            {targetStrategyLots}L (Target Calc)
                          </span>
                          <ToggleSwitch
                            checked={draft.drawdown_mode_enabled}
                            onChange={(v) => updateField('drawdown_mode_enabled', v)}
                            label="Drawdown Protection"
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Live Rule Evaluation & Auto-Execution Activity Log */}
                <div className="rounded-xl bg-[#070D19] border border-slate-800 overflow-hidden">
                  <div className="px-4 py-3 bg-[#0B1221] border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Activity size={14} className="text-orange-400" />
                      <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                        Live Rule Evaluation &amp; Auto-Execution Log
                      </h3>
                      <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                        ({filteredRuleLogs.length})
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {(
                        [
                          ['ALL', 'All'],
                          ['RULE_BLOCKED', 'Blocked'],
                          ['AUTO_EXECUTION', 'Auto-Executed'],
                          ['MANUAL_OVERRIDE', 'Manual'],
                        ] as const
                      ).map(([key, label]) => (
                        <button
                          key={key}
                          type="button"
                          onClick={() => setRuleLogFilter(key)}
                          className={`px-2 py-1 rounded-md text-[11px] font-medium cursor-pointer transition-colors ${
                            ruleLogFilter === key
                              ? 'bg-orange-500/20 text-orange-300 border border-orange-500/40'
                              : 'text-slate-400 hover:text-white border border-transparent'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                      <button
                        type="button"
                        disabled={loadingRuleLogs}
                        onClick={loadRuleLogs}
                        className="p-1.5 rounded-md border border-slate-700 bg-[#070D19] hover:bg-slate-800 text-slate-300 cursor-pointer"
                        title="Refresh Rule Activity Log"
                      >
                        <RefreshCw size={12} className={loadingRuleLogs ? 'animate-spin' : ''} />
                      </button>
                    </div>
                  </div>

                  <div className="max-h-56 overflow-y-auto divide-y divide-slate-800/70">
                    {filteredRuleLogs.length === 0 ? (
                      <div className="px-4 py-6 text-xs text-slate-500 text-center">
                        No rule evaluation or execution events logged yet.
                      </div>
                    ) : (
                      filteredRuleLogs.slice(0, 25).map((log) => (
                        <div
                          key={log.id}
                          className="px-4 py-2.5 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-1.5"
                        >
                          <div className="min-w-0">
                            <span
                              className={`font-mono text-[11px] font-semibold mr-2 ${
                                log.category === 'AUTO_EXECUTION'
                                  ? 'text-emerald-400'
                                  : log.category === 'MANUAL_OVERRIDE'
                                  ? 'text-sky-400'
                                  : log.category === 'RULE_BLOCKED' || log.severity === 'CRITICAL'
                                  ? 'text-amber-400'
                                  : 'text-slate-400'
                              }`}
                            >
                              [{log.category}]
                            </span>
                            <span className="text-slate-200">{log.message}</span>
                          </div>
                          <span className="font-mono text-[11px] text-slate-500 whitespace-nowrap shrink-0 tabular-nums">
                            {formatDateTimeShort(log.timestamp)}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* ============================================================
                TAB 3: MANUAL TRADE & LOT SETTINGS
            ============================================================ */}
            {activeTab === 'manual' && (
              <div className="space-y-5">
                {/* 1. Single Source of Truth for Trade Lots: Target & Respective Lots Calculation */}
                <div className="rounded-xl bg-[#070D19] border border-emerald-500/35 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="text-xs font-bold uppercase tracking-wider text-emerald-300">
                        Trade Lot Sizing — Target &amp; Respective Lots Calculation (Single Source of Truth)
                      </h3>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        All automated and live trades across Admin and synced subscribers strictly use the lot quantity calculated by Target &amp; Respective Lots Calculation. Duplicate lot overrides are disabled.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        window.dispatchEvent(
                          new CustomEvent('profitbull:open-settings-console', {
                            detail: { subTab: 'daily-target' },
                          })
                        )
                      }
                      className="min-h-[34px] px-3.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap"
                    >
                      <span>Open Target &amp; Lots Calculator →</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="rounded-lg bg-[#0B1221] border border-emerald-500/30 p-3">
                      <span className="text-[10px] uppercase tracking-wider text-slate-400">
                        Active Trade Lots (Enforced)
                      </span>
                      <div className="font-mono text-lg font-bold text-emerald-400 mt-0.5 tabular-nums">
                        {targetStrategyLots} {targetStrategyLots === 1 ? 'Lot' : 'Lots'} / Trade
                      </div>
                    </div>
                    <div className="rounded-lg bg-[#0B1221] border border-slate-800 p-3">
                      <span className="text-[10px] uppercase tracking-wider text-slate-400">
                        Configured Daily Profit Target
                      </span>
                      <div className="font-mono text-lg font-bold text-white mt-0.5 tabular-nums">
                        ₹{(targetStrategyMeta?.dailyTargetInr ?? 5000).toLocaleString('en-IN')}
                      </div>
                    </div>
                    <div className="rounded-lg bg-[#0B1221] border border-slate-800 p-3">
                      <span className="text-[10px] uppercase tracking-wider text-slate-400">
                        Reference Instrument
                      </span>
                      <div className="font-mono text-lg font-bold text-slate-200 mt-0.5 tabular-nums">
                        {targetStrategyMeta?.instrument ?? 'NIFTY'} ({targetStrategyMeta?.lotSize ?? 75} qty/lot)
                      </div>
                    </div>
                  </div>
                </div>

                {/* 2. Manual Trade Trigger */}
                <div className="rounded-xl bg-[#070D19] border border-slate-800 p-4 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                        Manual Trade Execution Trigger
                      </h3>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        Manually initiate an option trade in active{' '}
                        <strong className="text-slate-200">{activeMode}</strong> mode. Live mode
                        still enforces Angel One SmartAPI + Static IP verification.
                      </p>
                    </div>
                    <TradingModeBadge mode={activeMode} compact />
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                    <label className="space-y-1 block">
                      <span className="text-[11px] font-medium text-slate-300">Symbol</span>
                      <select
                        value={manualSymbol}
                        onChange={(e) =>
                          setManualSymbol(
                            e.target.value as 'NIFTY' | 'BANKNIFTY' | 'FINNIFTY' | 'SENSEX'
                          )
                        }
                        className="w-full h-9 px-2.5 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs focus:outline-none focus:border-orange-500"
                      >
                        <option value="NIFTY">NIFTY</option>
                        <option value="BANKNIFTY">BANKNIFTY</option>
                        <option value="FINNIFTY">FINNIFTY</option>
                        <option value="SENSEX">SENSEX</option>
                      </select>
                    </label>

                    <label className="space-y-1 block">
                      <span className="text-[11px] font-medium text-slate-300">Option Type</span>
                      <select
                        value={manualOptionType}
                        onChange={(e) => setManualOptionType(e.target.value as 'CE' | 'PE')}
                        className="w-full h-9 px-2.5 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs focus:outline-none focus:border-orange-500"
                      >
                        <option value="CE">CALL (CE)</option>
                        <option value="PE">PUT (PE)</option>
                      </select>
                    </label>

                    <label className="space-y-1 block">
                      <span className="text-[11px] font-medium text-slate-300">
                        Lots (Target Calc)
                      </span>
                      <input
                        type="number"
                        readOnly
                        value={targetStrategyLots}
                        title="Controlled exclusively by Target & Respective Lots Calculation"
                        className="w-full h-9 px-2.5 rounded-lg bg-slate-900/80 border border-emerald-500/40 text-emerald-300 font-mono text-xs font-bold tabular-nums cursor-not-allowed"
                      />
                    </label>

                    <label className="space-y-1 block">
                      <span className="text-[11px] font-medium text-slate-300">
                        Entry ₹ (Optional)
                      </span>
                      <input
                        type="number"
                        step="any"
                        min={1}
                        placeholder="Live LTP"
                        value={manualEntryPrice}
                        onChange={(e) => setManualEntryPrice(e.target.value)}
                        className="w-full h-9 px-2.5 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-orange-500"
                      />
                    </label>

                    <label className="space-y-1 block">
                      <span className="text-[11px] font-medium text-slate-300">
                        Target ₹ (Optional)
                      </span>
                      <input
                        type="number"
                        step="any"
                        min={1}
                        placeholder="Auto 1:2 R:R"
                        value={manualTargetPrice}
                        onChange={(e) => setManualTargetPrice(e.target.value)}
                        className="w-full h-9 px-2.5 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-orange-500"
                      />
                    </label>

                    <label className="space-y-1 block">
                      <span className="text-[11px] font-medium text-slate-300">
                        Stop-Loss ₹ (Optional)
                      </span>
                      <input
                        type="number"
                        step="any"
                        min={1}
                        placeholder="Auto 1.5x ATR"
                        value={manualStopLossPrice}
                        onChange={(e) => setManualStopLossPrice(e.target.value)}
                        className="w-full h-9 px-2.5 rounded-lg bg-[#0B1221] border border-slate-700 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-orange-500"
                      />
                    </label>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <div className="flex items-center gap-2 text-xs text-slate-300">
                      <ToggleSwitch
                        checked={manualTrailingEnabled}
                        onChange={setManualTrailingEnabled}
                        label="Enable Trailing SL for manual trade"
                      />
                      <span>Enable Trailing Stop-Loss on this trade</span>
                    </div>
                    <button
                      type="button"
                      disabled={executingManual}
                      onClick={handleExecuteManualTrade}
                      className={`min-h-[36px] px-4 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition-colors ${
                        activeMode === 'LIVE'
                          ? 'bg-rose-500 hover:bg-rose-400 text-white'
                          : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'
                      }`}
                    >
                      <Play size={13} />
                      <span>
                        {executingManual
                          ? 'Executing...'
                          : `Execute ${activeMode} ${manualSymbol} ${manualOptionType}`}
                      </span>
                    </button>
                  </div>
                </div>

                {/* 3. Active Open Positions Target / SL / Trailing Override Table */}
                <div className="rounded-xl bg-[#070D19] border border-slate-800 overflow-hidden">
                  <div className="px-4 py-3 bg-[#0B1221] border-b border-slate-800 flex items-center justify-between gap-2">
                    <div>
                      <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                        Active Open Trades — Target, Stop-Loss &amp; Trailing SL Override
                      </h3>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        Adjust Target, Stop-Loss, or Trailing SL on open positions immediately.
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={loadingPositions}
                      onClick={loadActivePositions}
                      className="min-h-[30px] px-2.5 py-1 rounded-md border border-slate-700 bg-[#070D19] hover:bg-slate-800 text-slate-200 text-[11px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <RefreshCw size={12} className={loadingPositions ? 'animate-spin' : ''} />
                      <span>Refresh Positions</span>
                    </button>
                  </div>

                  {activePositions.length === 0 ? (
                    <div className="px-4 py-6 text-xs text-slate-500 text-center">
                      No active open positions at the moment.
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs border-collapse">
                        <thead>
                          <tr className="border-b border-slate-800 text-[11px] uppercase tracking-wider text-slate-400 bg-[#091020]">
                            <th className="py-2.5 px-3 font-semibold">Contract</th>
                            <th className="py-2.5 px-3 font-semibold">Mode / Qty</th>
                            <th className="py-2.5 px-3 font-semibold">Entry / LTP</th>
                            <th className="py-2.5 px-3 font-semibold">P&amp;L</th>
                            <th className="py-2.5 px-3 font-semibold">Target (₹)</th>
                            <th className="py-2.5 px-3 font-semibold">Stop-Loss (₹)</th>
                            <th className="py-2.5 px-3 font-semibold">Trail SL</th>
                            <th className="py-2.5 px-3 font-semibold text-right">Action</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/70">
                          {activePositions.map((pos) => {
                            const row = positionDrafts[pos.id] ?? {
                              targetPrice: pos.targetPrice ? String(pos.targetPrice) : '',
                              stopLossPrice: pos.stopLossPrice ? String(pos.stopLossPrice) : '',
                              trailingSlEnabled: pos.trailingSlEnabled !== false,
                            };
                            const isBusy = modifyingPosId === pos.id;
                            return (
                              <tr key={pos.id} className="hover:bg-[#0B1221]/70">
                                <td className="py-2.5 px-3 font-mono font-semibold text-white whitespace-nowrap">
                                  <div>{pos.tradingsymbol}</div>
                                  <div className="text-[10px] text-slate-500">
                                    {pos.source} · {pos.brokerOrderId || pos.id.slice(0, 12)}
                                  </div>
                                </td>
                                <td className="py-2.5 px-3 font-mono tabular-nums whitespace-nowrap">
                                  <span
                                    className={
                                      pos.executionMode === 'LIVE'
                                        ? 'text-rose-400 font-semibold'
                                        : 'text-emerald-400 font-semibold'
                                    }
                                  >
                                    {pos.executionMode}
                                  </span>
                                  <div className="text-[11px] text-slate-400">
                                    {pos.lots}L ({pos.quantity} qty)
                                  </div>
                                </td>
                                <td className="py-2.5 px-3 font-mono tabular-nums whitespace-nowrap text-slate-200">
                                  ₹{pos.entryPrice.toFixed(2)} / ₹{pos.currentPrice.toFixed(2)}
                                </td>
                                <td
                                  className={`py-2.5 px-3 font-mono font-semibold tabular-nums whitespace-nowrap ${
                                    pos.pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                                  }`}
                                >
                                  {formatInr(pos.pnl)}
                                </td>
                                <td className="py-2.5 px-3">
                                  <input
                                    type="number"
                                    step="any"
                                    min={1}
                                    value={row.targetPrice}
                                    onChange={(e) =>
                                      setPositionDrafts((prev) => ({
                                        ...prev,
                                        [pos.id]: { ...row, targetPrice: e.target.value },
                                      }))
                                    }
                                    className="w-24 h-8 px-2 rounded-md bg-[#0B1221] border border-slate-700 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-orange-500"
                                  />
                                </td>
                                <td className="py-2.5 px-3">
                                  <input
                                    type="number"
                                    step="any"
                                    min={0.5}
                                    value={row.stopLossPrice}
                                    onChange={(e) =>
                                      setPositionDrafts((prev) => ({
                                        ...prev,
                                        [pos.id]: { ...row, stopLossPrice: e.target.value },
                                      }))
                                    }
                                    className="w-24 h-8 px-2 rounded-md bg-[#0B1221] border border-slate-700 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-orange-500"
                                  />
                                </td>
                                <td className="py-2.5 px-3">
                                  <ToggleSwitch
                                    checked={row.trailingSlEnabled}
                                    onChange={(v) =>
                                      setPositionDrafts((prev) => ({
                                        ...prev,
                                        [pos.id]: { ...row, trailingSlEnabled: v },
                                      }))
                                    }
                                    label={`Trailing SL for ${pos.tradingsymbol}`}
                                  />
                                </td>
                                <td className="py-2.5 px-3 text-right">
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => handleModifyPosition(pos)}
                                    className="px-3 py-1.5 rounded-md bg-orange-500 hover:bg-orange-400 text-slate-950 text-[11px] font-bold cursor-pointer disabled:opacity-50 transition-colors"
                                  >
                                    {isBusy ? 'Saving...' : 'Update'}
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* ============================================================
                TAB 4: SYSTEM & POLLING PREFERENCES
            ============================================================ */}
            {activeTab === 'system' && (
              <div className="space-y-5">
                {/* Auto-Refresh Polling Interval */}
                <div className="rounded-xl bg-[#070D19] border border-slate-800 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Clock size={15} className="text-orange-400" />
                      <div>
                        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                          Auto-Refresh Polling Interval
                        </h3>
                        <p className="text-[11px] text-slate-400 mt-0.5">
                          Defaults to 10 seconds out of the box with overlap-safe background locks so
                          active inputs never reset or flicker.
                        </p>
                      </div>
                    </div>
                    <span className="font-mono text-xs font-bold text-emerald-400 tabular-nums">
                      Active: {draft.auto_refresh_interval_sec ?? DEFAULT_AUTO_REFRESH_SEC}s
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    {[5, 10, 15, 30, 60].map((sec) => {
                      const selected =
                        (draft.auto_refresh_interval_sec ?? DEFAULT_AUTO_REFRESH_SEC) === sec;
                      return (
                        <button
                          key={sec}
                          type="button"
                          onClick={() => updateField('auto_refresh_interval_sec', sec)}
                          className={`px-3 py-1.5 rounded-lg border text-xs font-mono font-semibold cursor-pointer transition-colors ${
                            selected
                              ? 'bg-orange-500 text-slate-950 border-orange-500'
                              : 'bg-[#0B1221] border-slate-700 text-slate-300 hover:border-slate-500'
                          }`}
                        >
                          {sec === 10 ? '10s (Default)' : `${sec}s`}
                        </button>
                      );
                    })}
                    <div className="flex items-center gap-1.5 ml-auto">
                      <span className="text-[11px] text-slate-400">Custom (5–60s):</span>
                      <input
                        type="number"
                        min={5}
                        max={60}
                        value={draft.auto_refresh_interval_sec ?? DEFAULT_AUTO_REFRESH_SEC}
                        onChange={(e) =>
                          updateField(
                            'auto_refresh_interval_sec',
                            Math.max(5, Math.min(60, Math.round(Number(e.target.value) || 10)))
                          )
                        }
                        className="w-18 h-8 px-2 rounded-md bg-[#0B1221] border border-slate-700 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-orange-500"
                      />
                    </div>
                  </div>
                </div>

                {/* Notifications & Market Feed Mode */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="rounded-xl bg-[#070D19] border border-slate-800 p-4 space-y-3">
                    <div className="flex items-center gap-2">
                      <Bell size={14} className="text-orange-400" />
                      <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                        Device &amp; Signal Notifications
                      </h3>
                    </div>

                    <div className="space-y-3 pt-1 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="text-slate-200">Audio Alerts</span>
                        <ToggleSwitch
                          checked={effectiveSoundEnabled}
                          onChange={(next) => {
                            updateField('notifications_audio_enabled', next);
                            if (onToggleSound && next !== soundEnabled) onToggleSound();
                          }}
                          label="Audio Alerts"
                        />
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-slate-200">Vibration on Mobile</span>
                        <ToggleSwitch
                          checked={effectiveVibrationEnabled}
                          onChange={(next) => {
                            updateField('notifications_vibration_enabled', next);
                            setVibrationEnabled?.(next);
                          }}
                          label="Vibration Alerts"
                        />
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-slate-200">Browser Notifications</span>
                        <ToggleSwitch
                          checked={effectiveBrowserNotifEnabled}
                          onChange={(next) => {
                            updateField('notifications_browser_enabled', next);
                            setNotificationsEnabled?.(next);
                          }}
                          label="Browser Notifications"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Market Feed Mode + Diagnostics */}
                  <div className="rounded-xl bg-[#070D19] border border-slate-800 p-4 space-y-4">
                    {sessionMode && onSetSessionMode && (
                      <div className="space-y-2">
                        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                          Market Data Feed Source
                        </h3>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => onSetSessionMode('LIVE')}
                            className={`px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer transition-colors ${
                              sessionMode === 'LIVE'
                                ? 'bg-emerald-500/20 border-emerald-500/45 text-emerald-300'
                                : 'bg-[#0B1221] border-slate-700 text-slate-400 hover:text-white'
                            }`}
                          >
                            Live NSE / MCX Feed
                          </button>
                          <button
                            type="button"
                            onClick={() => onSetSessionMode('REPLAY')}
                            className={`px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer transition-colors ${
                              sessionMode === 'REPLAY'
                                ? 'bg-orange-500/20 border-orange-500/45 text-orange-300'
                                : 'bg-[#0B1221] border-slate-700 text-slate-400 hover:text-white'
                            }`}
                          >
                            Historical Replay
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="space-y-2 pt-2 border-t border-slate-800/80">
                      <div className="flex items-center gap-2">
                        <ShieldCheck size={14} className="text-emerald-400" />
                        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                          Pre-Live Diagnostics &amp; Session Security
                        </h3>
                      </div>
                      <p className="text-[11px] text-slate-400">
                        Admin settings stay permanently persisted in Firestore Cloud Database even
                        after logout or server restarts.
                      </p>
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <button
                          type="button"
                          disabled={runningVerificationSuite || internalRunningChecks}
                          onClick={handleRunDiagnostics}
                          className="min-h-[34px] px-3 py-1.5 rounded-lg border border-slate-700 bg-[#0B1221] hover:bg-slate-800 text-xs font-semibold text-slate-100 cursor-pointer disabled:opacity-50 transition-colors"
                        >
                          {runningVerificationSuite || internalRunningChecks
                            ? 'Running Checks...'
                            : 'Run Pre-Live Checks'}
                        </button>
                        <button
                          type="button"
                          disabled={forcingLogoutSubscribers || internalLogoutAllBusy}
                          onClick={handleForceLogoutAll}
                          className="min-h-[34px] px-3 py-1.5 rounded-lg border border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/20 text-xs font-semibold text-rose-300 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition-colors"
                        >
                          <LogOut size={12} />
                          <span>Force Logout Subscribers</span>
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Persistent Footer */}
      <div className="px-5 py-3 bg-[#080E1B] border-t border-slate-800 flex flex-wrap items-center justify-between gap-3 text-[11px]">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-400 font-mono">
          <span className="inline-flex items-center gap-1.5">
            <Database size={12} className="text-emerald-400" />
            <span>
              Firestore v{savedConfig?.version ?? 1} · Last persisted:{' '}
              {savedConfig?.updatedAt ? formatDateTimeShort(savedConfig.updatedAt) : '—'}
            </span>
          </span>
          <span className={firebaseUser ? 'text-emerald-400' : 'text-amber-300'}>
            {firebaseUser
              ? `Cloud Sync: ${firebaseUser.email}`
              : 'Cloud Sync: Google sign-in prompts on Save'}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {hasUnsavedChanges && (
            <button
              type="button"
              onClick={handleResetUnsaved}
              className="min-h-[32px] px-3 py-1 rounded-lg border border-slate-700 bg-[#0F182B] hover:bg-slate-800 text-slate-300 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RotateCcw size={12} />
              <span>Discard Changes</span>
            </button>
          )}
          <button
            type="submit"
            disabled={saving || loading || !draft}
            className="min-h-[32px] px-4 py-1 rounded-lg bg-orange-500 hover:bg-orange-400 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Save size={12} />
            <span>{saving ? 'Saving...' : 'Save & Apply All'}</span>
          </button>
        </div>
      </div>
    </form>
  );

  const liveConfirmModal = pendingLiveConfirm ? (
    <div
      className="fixed inset-0 z-[60] bg-black/80 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Confirm Live Trading Mode"
    >
      <div className="w-full max-w-md rounded-xl bg-[#0B1221] border border-rose-500/45 p-5 space-y-4 shadow-2xl">
        <div className="flex items-start gap-3">
          <ShieldAlert size={20} className="text-rose-400 shrink-0 mt-0.5" />
          <div>
            <h3 className="text-sm font-bold text-white">Enable LIVE Real-Money Trading?</h3>
            <p className="text-xs text-slate-300 mt-1 leading-relaxed">
              Switching to LIVE mode routes orders from all enabled Strategy Modules directly to Angel One SmartAPI using real funds. Verified Static IP and SmartAPI session are required.
            </p>
          </div>
        </div>
        <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-800">
          <button
            type="button"
            onClick={() => setPendingLiveConfirm(false)}
            className="h-9 px-3.5 rounded-lg border border-slate-700 bg-[#0F182B] hover:bg-slate-800 text-xs font-medium text-slate-200 cursor-pointer"
          >
            Stay in Paper Mode
          </button>
          <button
            type="button"
            disabled={internalModeBusy}
            onClick={async () => {
              setPendingLiveConfirm(false);
              await executeStandaloneModeSwitch('LIVE');
            }}
            className="h-9 px-4 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
          >
            Confirm LIVE Mode
          </button>
        </div>
      </div>
    </div>
  ) : null;

  if (isModal) {
    return (
      <>
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-3 sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-label="Master Trading Control Panel"
        >
          {panelBody}
        </div>
        {liveConfirmModal}
      </>
    );
  }

  return (
    <>
      {panelBody}
      {liveConfirmModal}
    </>
  );
};
