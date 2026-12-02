import React, { useState } from 'react';
import {
  AlgoEngineState,
  AlgoTradeOrder,
  SmartApiRoutingContract,
} from '../types/scanner';
import {
  Bot,
  Play,
  Pause,
  AlertOctagon,
  ArrowUpRight,
  ArrowDownRight,
  CheckCircle2,
  Sliders,
  RotateCcw,
  ShieldCheck,
  Zap,
  Activity,
  Layers,
  Key,
  Lock,
  Copy,
  AlertCircle,
  Volume2,
  RefreshCw,
  Landmark,
  Coins,
  Minimize2,
  Maximize2,
  Plus,
  X,
  BookOpen,
} from 'lucide-react';
import { alertSoundManager } from '../utils/audioAlert';
import { authFetch, safeJsonResponse } from '../utils/authClient';
import { FODailyTradingPanel } from './FODailyTradingPanel';
import { AutoTradingDiagnosticPanel } from './AutoTradingDiagnosticPanel';
import { AngelOrderBookPanel } from './AngelOrderBookPanel';
import { AngelStaticIpHelper } from './AngelStaticIpHelper';
import {
  SubscriberStockCardList,
  SubscriberCardItem,
} from './SubscriberStockCardList';

export type AlgoSubTabKey = 'positions' | 'logs' | 'history' | 'settings' | 'broker' | 'angel-book';

interface AlgoTradingDashboardProps {
  algoState: AlgoEngineState;
  isAdminSession?: boolean;
  onRefreshData: () => void;
  initialSubTab?: AlgoSubTabKey;
  initialSubTabNonce?: number;
}

export const AlgoTradingDashboard: React.FC<AlgoTradingDashboardProps> = ({
  algoState,
  isAdminSession = false,
  onRefreshData,
  initialSubTab,
  initialSubTabNonce,
}) => {
  const [activeSubTab, setActiveSubTab] = useState<AlgoSubTabKey>(initialSubTab || 'positions');
  const [modeNotice, setModeNotice] = useState<string | null>(null);
  const [isToggling, setIsToggling] = useState<boolean>(false);
  const [closingId, setClosingId] = useState<string | null>(null);
  const [isSquaringOff, setIsSquaringOff] = useState<boolean>(false);
  const [confirmExitAll, setConfirmExitAll] = useState<boolean>(false);
  const [confirmResetAccount, setConfirmResetAccount] = useState<boolean>(false);
  const [confirmDisconnectBroker, setConfirmDisconnectBroker] = useState<boolean>(false);

  React.useEffect(() => {
    if (initialSubTab) {
      setActiveSubTab(initialSubTab);
    }
  }, [initialSubTab, initialSubTabNonce]);

  // Manual/Logged Trade entry panel
  const [showPlaceTrade, setShowPlaceTrade] = useState<boolean>(false);
  const [tradeSymbol, setTradeSymbol] = useState<string>('');
  const [tradeStockName, setTradeStockName] = useState<string>('');
  const [tradeTypeInput, setTradeTypeInput] = useState<'BUY' | 'SELL'>('BUY');
  const [tradeQty, setTradeQty] = useState<string>('25');
  const [tradeEntryPrice, setTradeEntryPrice] = useState<string>('');
  const [tradeExitPrice, setTradeExitPrice] = useState<string>('');
  const [isPlacingTrade, setIsPlacingTrade] = useState<boolean>(false);
  const [placeTradeFeedback, setPlaceTradeFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Settings form local state
  const [maxPositions, setMaxPositions] = useState<number>(algoState.maxOpenPositions);
  const [capitalPerTrade, setCapitalPerTrade] = useState<number>(algoState.capitalPerTrade);
  const [targetPct, setTargetPct] = useState<number>(algoState.targetPct);
  const [stopLossPct, setStopLossPct] = useState<number>(algoState.stopLossPct);
  const [trailingStopLossEnabled, setTrailingStopLossEnabled] = useState<boolean>(
    algoState.trailingStopLossEnabled ?? false
  );
  const [isTogglingTrailingSL, setIsTogglingTrailingSL] = useState<boolean>(false);
  const [savedSettingsSuccess, setSavedSettingsSuccess] = useState<boolean>(false);

  // SmartAPI Order Routing Contract local state
  const [contractVariety, setContractVariety] = useState<SmartApiRoutingContract['variety']>(
    algoState.routingContract?.variety ?? 'NORMAL'
  );
  const [contractExchange, setContractExchange] = useState<SmartApiRoutingContract['exchange']>(
    algoState.routingContract?.exchange ?? 'AUTO'
  );
  const [contractProductType, setContractProductType] = useState<SmartApiRoutingContract['producttype']>(
    algoState.routingContract?.producttype ?? 'INTRADAY'
  );
  const [contractOrderType, setContractOrderType] = useState<SmartApiRoutingContract['ordertype']>(
    algoState.routingContract?.ordertype ?? 'MARKET'
  );
  const [contractDuration, setContractDuration] = useState<SmartApiRoutingContract['duration']>(
    algoState.routingContract?.duration ?? 'DAY'
  );
  const [isSavingContract, setIsSavingContract] = useState<boolean>(false);
  const [savedContractSuccess, setSavedContractSuccess] = useState<boolean>(false);
  const [contractError, setContractError] = useState<string | null>(null);

  // Minimize / Maximize preferences persisted in localStorage
  const readMinPref = (key: string) => {
    try {
      return localStorage.getItem(key) === 'true';
    } catch {
      return false;
    }
  };
  const [isRiskRatioMinimized, setIsRiskRatioMinimized] = useState<boolean>(() => readMinPref('min_risk_ratio'));
  const [isApiAuthMinimized, setIsApiAuthMinimized] = useState<boolean>(() => readMinPref('min_api_auth'));
  const [isContractMinimized, setIsContractMinimized] = useState<boolean>(() => readMinPref('min_routing_contract'));
  const [isTokenDirMinimized, setIsTokenDirMinimized] = useState<boolean>(() => readMinPref('min_token_dir'));

  const toggleSectionMin = (
    key: string,
    setter: React.Dispatch<React.SetStateAction<boolean>>
  ) => {
    setter((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(key, String(next));
      } catch {
        // Ignore storage error
      }
      return next;
    });
  };

  const setAllApiConfigMinimized = (minimized: boolean) => {
    setIsApiAuthMinimized(minimized);
    setIsContractMinimized(minimized);
    setIsTokenDirMinimized(minimized);
    try {
      localStorage.setItem('min_api_auth', String(minimized));
      localStorage.setItem('min_routing_contract', String(minimized));
      localStorage.setItem('min_token_dir', String(minimized));
    } catch {
      // Ignore storage error
    }
  };

  // Sync trailing SL & routing contract state if updated externally
  React.useEffect(() => {
    if (typeof algoState.trailingStopLossEnabled === 'boolean') {
      setTrailingStopLossEnabled(algoState.trailingStopLossEnabled);
    }
    if (algoState.routingContract) {
      setContractVariety(algoState.routingContract.variety);
      setContractExchange(algoState.routingContract.exchange);
      setContractProductType(algoState.routingContract.producttype);
      setContractOrderType(algoState.routingContract.ordertype);
      setContractDuration(algoState.routingContract.duration);
    }
    setTargetPct(algoState.targetPct);
    setStopLossPct(algoState.stopLossPct);
  }, [algoState.trailingStopLossEnabled, algoState.routingContract, algoState.targetPct, algoState.stopLossPct]);

  // Real Account Money sizing state
  const [useRealAccountMoney, setUseRealAccountMoney] = useState<boolean>(algoState.useRealAccountMoney ?? true);
  const [realMoneyAllocatedPct, setRealMoneyAllocatedPct] = useState<number>(algoState.realMoneyAllocatedPct ?? 25);
  const [isSyncingFunds, setIsSyncingFunds] = useState<boolean>(false);
  const [tradeSourceFilter, setTradeSourceFilter] = useState<'ALL' | 'API' | 'PAPER'>('ALL');
  const [isSyncingOrderBook, setIsSyncingOrderBook] = useState<boolean>(false);
  const [orderBookSyncFeedback, setOrderBookSyncFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Angel One SmartAPI connection local state
  const [clientCodeInput, setClientCodeInput] = useState<string>(algoState.brokerStatus?.clientCode || '');
  const [mpinInput, setMpinInput] = useState<string>('');
  const [totpInput, setTotpInput] = useState<string>('');
  const [totpSecretInput, setTotpSecretInput] = useState<string>('');
  const [isConnectingBroker, setIsConnectingBroker] = useState<boolean>(false);
  const [brokerFeedback, setBrokerFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [apiKeyInput, setApiKeyInput] = useState<string>('');
  const [isCopied, setIsCopied] = useState<boolean>(false);

  const handleToggleRealMoneyMode = async (enabled: boolean, pct?: number) => {
    const nextPct = pct ?? realMoneyAllocatedPct;
    setUseRealAccountMoney(enabled);
    if (pct !== undefined) setRealMoneyAllocatedPct(pct);
    try {
      await authFetch('/api/algo/real-money', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ useRealMoney: enabled, allocatedPct: nextPct }),
      });
      onRefreshData();
    } catch (e) {
      console.error('Failed to update real money mode:', e);
    }
  };

  const handleSyncRMSFunds = async () => {
    setIsSyncingFunds(true);
    try {
      await authFetch('/api/algo/angel/sync-funds', { method: 'POST' });
      onRefreshData();
    } catch (e) {
      console.error('Failed to sync Angel funds:', e);
    } finally {
      setIsSyncingFunds(false);
    }
  };

  const handleSyncOrderBookHistory = async () => {
    setIsSyncingOrderBook(true);
    setOrderBookSyncFeedback(null);
    try {
      const res = await authFetch('/api/algo/angel/reconcile-orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await safeJsonResponse(res);
      if (!res.ok || data?.success === false) {
        setOrderBookSyncFeedback({
          type: 'error',
          message: data?.error || 'Order Book synchronization failed.',
        });
      } else {
        setOrderBookSyncFeedback({
          type: 'success',
          message:
            data?.message ||
            `Synced ${data?.syncedCount ?? 0} order(s), imported ${data?.importedCount ?? 0} API fill(s), closed ${data?.closedCount ?? 0} position(s).`,
        });
      }
      onRefreshData();
    } catch (e: any) {
      setOrderBookSyncFeedback({
        type: 'error',
        message: e?.message || 'Unable to synchronize Angel One Order Book.',
      });
    } finally {
      setIsSyncingOrderBook(false);
    }
  };

  // Toggle Bot Enabled
  const handleToggleBot = async () => {
    setIsToggling(true);
    try {
      await authFetch('/api/algo/toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !algoState.isEnabled }),
      });
      onRefreshData();
    } catch (err) {
      console.error('Failed to toggle bot:', err);
    } finally {
      setIsToggling(false);
    }
  };

  // Switch Execution Mode
  const handleSwitchMode = async (mode: 'PAPER_TRADING' | 'BROKER_LIVE') => {
    setModeNotice(null);
    try {
      const res = await authFetch('/api/algo/mode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode }),
      });
      const data = await safeJsonResponse(res);
      if (data?.warning) {
        setModeNotice(data.warning);
      } else if (!res.ok) {
        setModeNotice(data?.error || 'Unable to switch execution mode.');
      }
      onRefreshData();
    } catch (err: any) {
      console.error('Failed to switch mode:', err);
      setModeNotice(err?.message || 'Network error switching execution mode.');
    }
  };

  // Close Position Manually
  const handleClosePosition = async (positionId: string) => {
    setClosingId(positionId);
    try {
      await authFetch('/api/algo/close-position', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ positionId }),
      });
      onRefreshData();
    } catch (err) {
      console.error('Failed to close position:', err);
    } finally {
      setClosingId(null);
    }
  };

  // Emergency Square-Off / Exit All Positions
  const handleSquareOffAll = async () => {
    if (!confirmExitAll) {
      setConfirmExitAll(true);
      setTimeout(() => setConfirmExitAll(false), 4000);
      return;
    }
    setConfirmExitAll(false);
    setIsSquaringOff(true);
    try {
      await authFetch('/api/algo/square-off-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      onRefreshData();
    } catch (err) {
      console.error('Failed to square off all:', err);
    } finally {
      setIsSquaringOff(false);
    }
  };

  // Toggle Trailing Stop-Loss
  const handleToggleTrailingSL = async (nextEnabled?: boolean) => {
    const targetState = typeof nextEnabled === 'boolean' ? nextEnabled : !trailingStopLossEnabled;
    setTrailingStopLossEnabled(targetState);
    setIsTogglingTrailingSL(true);
    try {
      await authFetch('/api/algo/trailing-sl', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: targetState }),
      });
      onRefreshData();
    } catch (err) {
      console.error('Failed to toggle trailing stop-loss:', err);
    } finally {
      setIsTogglingTrailingSL(false);
    }
  };

  // Save Settings
  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await authFetch('/api/algo/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          maxOpenPositions: Number(maxPositions),
          capitalPerTrade: Number(capitalPerTrade),
          targetPct: Number(targetPct),
          stopLossPct: Number(stopLossPct),
          trailingStopLossEnabled,
        }),
      });
      setSavedSettingsSuccess(true);
      setTimeout(() => setSavedSettingsSuccess(false), 2500);
      onRefreshData();
    } catch (err) {
      console.error('Failed to update algo settings:', err);
    }
  };

  // Save SmartAPI Order Routing Contract manual overrides
  const handleSaveRoutingContract = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingContract(true);
    setContractError(null);
    setSavedContractSuccess(false);
    try {
      const res = await authFetch('/api/algo/angel/routing-contract', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          variety: contractVariety,
          exchange: contractExchange,
          producttype: contractProductType,
          ordertype: contractOrderType,
          duration: contractDuration,
          targetPct: Number(targetPct),
          stopLossPct: Number(stopLossPct),
        }),
      });
      const data = await safeJsonResponse(res);
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to update SmartAPI Order Routing Contract');
      }
      setSavedContractSuccess(true);
      setTimeout(() => setSavedContractSuccess(false), 3000);
      onRefreshData();
    } catch (err: any) {
      setContractError(err?.message || 'Error updating contract');
    } finally {
      setIsSavingContract(false);
    }
  };

  const handleResetRoutingContract = async () => {
    setIsSavingContract(true);
    setContractError(null);
    setSavedContractSuccess(false);
    try {
      const res = await authFetch('/api/algo/angel/routing-contract', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reset: true }),
      });
      const data = await safeJsonResponse(res);
      if (res.ok && data.success) {
        setSavedContractSuccess(true);
        setTimeout(() => setSavedContractSuccess(false), 2500);
        onRefreshData();
      }
    } catch (err: any) {
      setContractError(err?.message || 'Failed to reset contract');
    } finally {
      setIsSavingContract(false);
    }
  };

  // Start New Session / Clear Trades
  const handleResetAccount = async () => {
    setConfirmResetAccount(false);
    try {
      await authFetch('/api/algo/new-session', { method: 'POST' });
      onRefreshData();
    } catch (err) {
      console.error('Failed to start new session:', err);
    }
  };

  const handlePlaceTrade = async (e: React.FormEvent) => {
    e.preventDefault();
    const sym = tradeSymbol.trim().toUpperCase();
    const qty = Number(tradeQty);
    const entry = Number(tradeEntryPrice);
    const exitVal = tradeExitPrice.trim() ? Number(tradeExitPrice) : null;
    if (!sym || !Number.isFinite(qty) || qty <= 0 || !Number.isFinite(entry) || entry <= 0) {
      setPlaceTradeFeedback({
        type: 'error',
        message: 'Enter a valid symbol, positive quantity, and entry price.',
      });
      return;
    }
    if (exitVal !== null && (!Number.isFinite(exitVal) || exitVal <= 0)) {
      setPlaceTradeFeedback({ type: 'error', message: 'Exit price must be positive when provided.' });
      return;
    }
    setIsPlacingTrade(true);
    setPlaceTradeFeedback(null);
    try {
      const res = await authFetch('/api/algo/place-trade', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: sym,
          stockName: tradeStockName.trim() || sym,
          tradeType: tradeTypeInput,
          quantity: qty,
          entryPrice: entry,
          exitPrice: exitVal,
          executionMode: algoState.executionMode,
        }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        setPlaceTradeFeedback({ type: 'error', message: json?.error || 'Failed to record trade.' });
        return;
      }
      setPlaceTradeFeedback({
        type: 'success',
        message: `${tradeTypeInput} ${sym} (${qty} qty) recorded to your private trading ledger.`,
      });
      setTradeSymbol('');
      setTradeStockName('');
      setTradeEntryPrice('');
      setTradeExitPrice('');
      onRefreshData();
    } catch (err: any) {
      setPlaceTradeFeedback({ type: 'error', message: err?.message || 'Network error recording trade.' });
    } finally {
      setIsPlacingTrade(false);
    }
  };

  // Angel One Broker Handlers
  const handleConnectAngelOne = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!clientCodeInput.trim() || !mpinInput.trim()) {
      setBrokerFeedback({ type: 'error', message: 'Angel One Client Code and MPIN are required.' });
      return;
    }
    setIsConnectingBroker(true);
    setBrokerFeedback(null);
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
      const data = await safeJsonResponse(res);
      if (res.ok && data.success) {
        setBrokerFeedback({ type: 'success', message: data.message });
        onRefreshData();
      } else {
        setBrokerFeedback({ type: 'error', message: data.error || data.message || 'Connection failed.' });
      }
    } catch (err: any) {
      setBrokerFeedback({ type: 'error', message: err.message || 'Network error connecting to Angel One.' });
    } finally {
      setIsConnectingBroker(false);
    }
  };

  const handleDisconnectAngelOne = async () => {
    setConfirmDisconnectBroker(false);
    try {
      await authFetch('/api/algo/angel/clear-credentials', { method: 'POST' });
      setClientCodeInput('');
      setMpinInput('');
      setTotpInput('');
      setTotpSecretInput('');
      setApiKeyInput('');
      setBrokerFeedback({ type: 'success', message: 'Angel One credentials cleared and broker disconnected.' });
      onRefreshData();
    } catch (e: any) {
      setBrokerFeedback({ type: 'error', message: e.message });
    }
  };

  const handleCopyApiKey = () => {
    const key = algoState.brokerStatus?.apiKeyMasked;
    if (key && !key.includes('No API Key')) {
      navigator.clipboard.writeText(key);
      setIsCopied(true);
      setTimeout(() => setIsCopied(false), 2000);
    }
  };

  const uniqueActivePositions = React.useMemo(() => {
    const seen = new Set<string>();
    return (algoState.activePositions || []).filter((p) => {
      if (!p?.id || seen.has(p.id)) return false;
      seen.add(p.id);
      return true;
    });
  }, [algoState.activePositions]);

  const uniqueTradeHistory = React.useMemo(() => {
    const seen = new Set<string>();
    return (algoState.tradeHistory || []).filter((t) => {
      if (!t?.id || seen.has(t.id)) return false;
      seen.add(t.id);
      return true;
    });
  }, [algoState.tradeHistory]);

  const filteredTradeHistory = React.useMemo(() => {
    return uniqueTradeHistory.filter((t) => {
      const isRealApi =
        Boolean(t.brokerOrderId) &&
        !String(t.brokerOrderId).startsWith('PAPER-') &&
        !String(t.brokerOrderId).startsWith('AO-ORD-');
      if (tradeSourceFilter === 'API') return isRealApi;
      if (tradeSourceFilter === 'PAPER') return !isRealApi;
      return true;
    });
  }, [uniqueTradeHistory, tradeSourceFilter]);

  const uniqueDecisionLogs = React.useMemo(() => {
    const seen = new Set<string>();
    return (algoState.decisionLogs || []).filter((l) => {
      if (!l?.id || seen.has(l.id)) return false;
      seen.add(l.id);
      return true;
    });
  }, [algoState.decisionLogs]);

  const totalPnl = algoState.totalRealizedPnl + algoState.totalUnrealizedPnl;
  const isRealBrokerAuthenticated = Boolean(
    algoState.brokerStatus?.isConnected &&
      algoState.brokerStatus?.isRealSessionAuthenticated !== false
  );
  const isConfirmedAutoTradingActive = Boolean(
    algoState.autoTradingDiagnostic?.isConfirmedAutoTradingActive
  );

  const effectiveSubTab =
    !isAdminSession && (activeSubTab === 'logs' || activeSubTab === 'settings')
      ? 'positions'
      : activeSubTab;

  return (
    <div className="space-y-5">
      {isAdminSession && (
        <AutoTradingDiagnosticPanel
          diagnostic={algoState.autoTradingDiagnostic || algoState.foDashboard?.autoTradingDiagnostic}
          onRefreshParent={onRefreshData}
        />
      )}

      {algoState.foDashboard && (
        <FODailyTradingPanel
          foDashboard={algoState.foDashboard}
          isAdminSession={isAdminSession}
          onRefreshData={onRefreshData}
        />
      )}

      {/* Top Controller Bar */}
      <section className="p-4 sm:p-5 rounded-2xl bg-[#0c1426] border border-slate-800/80">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-800/80">
          <div className="flex items-center gap-3">
            <div className={`p-2.5 rounded-xl ${
              isConfirmedAutoTradingActive
                ? 'bg-emerald-500/15 text-emerald-400'
                : 'bg-slate-800 text-slate-400'
            }`}>
              <Bot size={22} />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 className="font-display text-base sm:text-lg font-bold text-white tracking-tight">
                  {isAdminSession ? 'Auto Trading Bot' : 'Auto Trade Details'}
                </h2>
                <span className={`text-xs font-mono font-semibold ${
                  isConfirmedAutoTradingActive
                    ? 'text-emerald-400'
                    : algoState.executionMode === 'PAPER_TRADING' && algoState.isEnabled
                    ? 'text-amber-300'
                    : 'text-rose-400'
                }`}>
                  {isConfirmedAutoTradingActive
                    ? 'AUTO TRADING ACTIVE'
                    : !isRealBrokerAuthenticated && algoState.executionMode === 'BROKER_LIVE'
                    ? 'Broker Auth Required (Signal Only)'
                    : algoState.executionMode === 'PAPER_TRADING' && algoState.isEnabled
                    ? 'Paper Simulation Running'
                    : 'Paused (Signal Only)'}
                </span>
              </div>
              <p className="text-xs text-slate-400 mt-0.5">
                {isAdminSession
                  ? 'Autonomous ATM option buying triggered when shortlisted stocks breach 9:25 AM opening levels.'
                  : 'Automated trade execution, live open positions, and closed auto-trade history for qualified stocks.'}
              </p>
            </div>
          </div>

          {/* Action CTAs */}
          <div className="flex flex-wrap items-center gap-2">
            {/* Mode Switcher */}
            <div className="flex items-center bg-[#080f1f] p-1 rounded-xl border border-slate-800/80 text-xs font-medium">
              <button
                type="button"
                onClick={() => handleSwitchMode('PAPER_TRADING')}
                className={`min-h-[36px] px-3 py-1.5 rounded-lg transition-colors cursor-pointer ${
                  algoState.executionMode === 'PAPER_TRADING'
                    ? 'bg-slate-700 text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                Paper Trading
              </button>
              <button
                type="button"
                onClick={() => handleSwitchMode('BROKER_LIVE')}
                className={`min-h-[36px] flex items-center gap-1.5 px-3 py-1.5 rounded-lg transition-colors cursor-pointer ${
                  algoState.executionMode === 'BROKER_LIVE'
                    ? 'bg-amber-600 text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <ShieldCheck size={13} className={algoState.brokerStatus?.isConnected ? 'text-emerald-300' : 'text-amber-300'} />
                Angel One Live
              </button>
            </div>

            {/* Trailing Stop-Loss Quick Toggle */}
            <button
              type="button"
              onClick={() => handleToggleTrailingSL()}
              disabled={isTogglingTrailingSL}
              role="switch"
              aria-checked={trailingStopLossEnabled}
              title="Dynamically raise stop-loss as price moves favorably to protect gains"
              className={`min-h-[40px] flex items-center gap-2 px-3 py-1.5 rounded-xl border text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                trailingStopLossEnabled
                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                  : 'bg-[#080f1f] border-slate-800 text-slate-400 hover:text-white'
              }`}
            >
              <ShieldCheck size={14} className={trailingStopLossEnabled ? 'text-emerald-400' : 'text-slate-500'} />
              <span>Trailing SL: {trailingStopLossEnabled ? 'On' : 'Off'}</span>
            </button>

            {/* Arm / Pause Switch */}
            <button
              type="button"
              onClick={handleToggleBot}
              disabled={isToggling}
              className={`min-h-[40px] flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                algoState.isEnabled
                  ? 'bg-rose-600 hover:bg-rose-500 text-white'
                  : 'bg-emerald-600 hover:bg-emerald-500 text-white'
              }`}
            >
              {algoState.isEnabled ? <Pause size={14} /> : <Play size={14} />}
              {algoState.isEnabled ? 'Pause Bot' : 'Arm Bot'}
            </button>

            {/* Emergency Exit All */}
            {algoState.activePositions.length > 0 && (
              <button
                type="button"
                onClick={handleSquareOffAll}
                disabled={isSquaringOff}
                className={`min-h-[40px] flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl border text-xs font-semibold transition-colors cursor-pointer ${
                  confirmExitAll
                    ? 'bg-rose-600 border-rose-400 text-white'
                    : 'bg-rose-950/60 hover:bg-rose-900 border-rose-600/50 text-rose-300'
                }`}
              >
                <AlertOctagon size={13} />
                {confirmExitAll
                  ? `Confirm Exit All (${algoState.activePositions.length})`
                  : `Exit All (${algoState.activePositions.length})`}
              </button>
            )}
            {/* Record / Place Private Trade */}
            <button
              type="button"
              onClick={() => {
                setShowPlaceTrade((v) => !v);
                setPlaceTradeFeedback(null);
              }}
              className="min-h-[40px] flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-[#080f1f] hover:bg-slate-800 border border-slate-700 text-cyan-300 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {showPlaceTrade ? <X size={13} /> : <Plus size={13} />}
              <span>{showPlaceTrade ? 'Close Trade Form' : 'Record Trade'}</span>
            </button>
          </div>
        </div>

        {showPlaceTrade && (
          <form
            onSubmit={handlePlaceTrade}
            className="mt-4 p-4 rounded-xl bg-[#080f1f] border border-slate-800 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-white">
                Record Private Trade Entry ({algoState.executionMode === 'BROKER_LIVE' ? 'Broker Live' : 'Paper Trading'})
              </div>
              <div className="text-[11px] text-slate-400">
                Saved privately to your subscriber account only.
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
              <input
                type="text"
                placeholder="Symbol (e.g. RELIANCE)"
                value={tradeSymbol}
                onChange={(e) => setTradeSymbol(e.target.value.toUpperCase())}
                className="h-9 px-3 rounded-lg bg-[#060b16] border border-slate-700 text-xs font-mono text-white uppercase"
              />
              <input
                type="text"
                placeholder="Stock Name (optional)"
                value={tradeStockName}
                onChange={(e) => setTradeStockName(e.target.value)}
                className="h-9 px-3 rounded-lg bg-[#060b16] border border-slate-700 text-xs text-white"
              />
              <select
                value={tradeTypeInput}
                onChange={(e) => setTradeTypeInput(e.target.value as 'BUY' | 'SELL')}
                className="h-9 px-2.5 rounded-lg bg-[#060b16] border border-slate-700 text-xs font-mono text-white"
              >
                <option value="BUY">BUY</option>
                <option value="SELL">SELL</option>
              </select>
              <input
                type="number"
                min={1}
                placeholder="Quantity"
                value={tradeQty}
                onChange={(e) => setTradeQty(e.target.value)}
                className="h-9 px-3 rounded-lg bg-[#060b16] border border-slate-700 text-xs font-mono text-white"
              />
              <input
                type="number"
                step="0.05"
                min={0.05}
                placeholder="Entry Price ₹"
                value={tradeEntryPrice}
                onChange={(e) => setTradeEntryPrice(e.target.value)}
                className="h-9 px-3 rounded-lg bg-[#060b16] border border-slate-700 text-xs font-mono text-white"
              />
              <div className="flex gap-2">
                <input
                  type="number"
                  step="0.05"
                  min={0.05}
                  placeholder="Exit ₹ (Blank=Open)"
                  value={tradeExitPrice}
                  onChange={(e) => setTradeExitPrice(e.target.value)}
                  className="w-full h-9 px-2.5 rounded-lg bg-[#060b16] border border-slate-700 text-xs font-mono text-white"
                />
                <button
                  type="submit"
                  disabled={isPlacingTrade}
                  className="h-9 px-3.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold whitespace-nowrap cursor-pointer"
                >
                  {isPlacingTrade ? 'Saving...' : 'Save'}
                </button>
              </div>
            </div>
            {placeTradeFeedback && (
              <div
                className={`text-xs ${
                  placeTradeFeedback.type === 'success' ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {placeTradeFeedback.message}
              </div>
            )}
          </form>
        )}

        {/* Hairline-Divided Portfolio Metrics Strip */}
        <div className="mt-4 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 divide-y sm:divide-y-0 sm:divide-x divide-slate-800/80 bg-[#080f1f] rounded-xl font-mono">
          <div className="p-3.5">
            <span className="text-xs text-slate-400 block font-sans">Initial Capital</span>
            <span className="text-sm sm:text-base font-bold text-white tabular-nums mt-0.5 block">
              ₹{algoState.initialCapital.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
            </span>
            <span className="text-[11px] text-slate-500 block mt-0.5 font-sans">Base allocation</span>
          </div>

          <div className="p-3.5">
            <span className="text-xs text-slate-400 block font-sans">Available Cash</span>
            <span className="text-sm sm:text-base font-bold text-white tabular-nums mt-0.5 block">
              ₹{algoState.availableCapital.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
            </span>
            <span className="text-[11px] text-emerald-400 block mt-0.5 font-sans">Ready to deploy</span>
          </div>

          <div className="p-3.5">
            <span className="text-xs text-slate-400 block font-sans">Margin Utilized</span>
            <span className="text-sm sm:text-base font-bold text-white tabular-nums mt-0.5 block">
              ₹{algoState.usedMargin.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
            </span>
            <span className="text-[11px] text-slate-500 block mt-0.5 font-sans">
              {algoState.activePositions.length} / {algoState.maxOpenPositions} open slots
            </span>
          </div>

          <div className="p-3.5">
            <span className="text-xs text-slate-400 block font-sans">Unrealized P&amp;L</span>
            <span className={`text-sm sm:text-base font-bold tabular-nums mt-0.5 block ${
              algoState.totalUnrealizedPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
            }`}>
              {algoState.totalUnrealizedPnl >= 0 ? '+' : ''}₹{algoState.totalUnrealizedPnl.toFixed(2)}
            </span>
            <span className="text-[11px] text-slate-500 block mt-0.5 font-sans">Open positions</span>
          </div>

          <div className="p-3.5">
            <span className="text-xs text-slate-400 block font-sans">Realized P&amp;L</span>
            <span className={`text-sm sm:text-base font-bold tabular-nums mt-0.5 block ${
              algoState.totalRealizedPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
            }`}>
              {algoState.totalRealizedPnl >= 0 ? '+' : ''}₹{algoState.totalRealizedPnl.toFixed(2)}
            </span>
            <span className="text-[11px] text-slate-500 block mt-0.5 font-sans">
              Net {totalPnl >= 0 ? '+' : ''}₹{totalPnl.toFixed(0)}
            </span>
          </div>

          <div className="p-3.5">
            <span className="text-xs text-slate-400 block font-sans">Target Hit Rate</span>
            <span className="text-sm sm:text-base font-bold text-emerald-400 tabular-nums mt-0.5 block">
              {algoState.tradeHistory.length > 0
                ? `${((algoState.tradeHistory.filter(t => t.status === 'TARGET_HIT').length / algoState.tradeHistory.length) * 100).toFixed(0)}%`
                : '—'}
            </span>
            <span className="text-[11px] text-slate-500 block mt-0.5 font-sans">
              {algoState.tradeHistory.filter(t => t.status === 'TARGET_HIT').length} targets hit
            </span>
          </div>
        </div>

        {/* Angel One Broker Mode Notice */}
        {algoState.executionMode === 'BROKER_LIVE' && (
          <div className="mt-4 p-3.5 rounded-xl bg-[#080f1f] border border-amber-500/30 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-lg bg-amber-500/15 text-amber-400">
                <ShieldCheck size={16} />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-white">Angel One Live Broker Mode</span>
                  <span className={`text-xs font-mono font-semibold ${
                    algoState.brokerStatus?.isConnected ? 'text-emerald-400' : 'text-slate-400'
                  }`}>
                    · {algoState.brokerStatus?.isConnected ? 'Connected' : 'Disconnected'}
                  </span>
                </div>
                <div className="text-xs text-slate-400 font-mono mt-0.5">
                  Key: <strong className="text-amber-300">{algoState.brokerStatus?.apiKeyMasked || 'None'}</strong> · Client: <strong className="text-slate-200">{algoState.brokerStatus?.clientCode || 'None'}</strong> · Margin: <strong className="text-emerald-400">₹{(algoState.brokerStatus?.availableMargin || 0).toLocaleString('en-IN')}</strong>
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setActiveSubTab('angel-book')}
                className="min-h-[36px] px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 font-semibold text-xs inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <BookOpen size={13} className="text-emerald-400" />
                Angel Book
              </button>
              <button
                type="button"
                onClick={() => setActiveSubTab('broker')}
                className="min-h-[36px] px-3.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-semibold text-xs transition-colors cursor-pointer"
              >
                Configure Angel One
              </button>
            </div>
          </div>
        )}

        {modeNotice && (
          <div className="mt-3 px-3.5 py-2.5 rounded-xl bg-amber-950/40 border border-amber-500/35 text-xs text-amber-200 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertCircle size={14} className="text-amber-400 shrink-0" />
              <span>{modeNotice}</span>
            </div>
            <button
              type="button"
              onClick={() => setModeNotice(null)}
              className="text-slate-400 hover:text-white text-xs cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}
      </section>

      {/* Sub Tabs Navigation */}
      <div className="flex items-center gap-2 border-b border-slate-800/80 pb-2 overflow-x-auto no-scrollbar">
        <button
          type="button"
          onClick={() => setActiveSubTab('positions')}
          className={`min-h-[40px] px-3.5 py-1.5 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap flex items-center gap-1.5 cursor-pointer ${
            effectiveSubTab === 'positions'
              ? 'bg-[#0c1426] text-white border border-emerald-500/40'
              : 'text-slate-400 hover:text-white'
          }`}
        >
          <Activity size={14} className={effectiveSubTab === 'positions' ? 'text-emerald-400' : ''} />
          Active Positions ({algoState.activePositions.length})
        </button>

        {isAdminSession && (
          <button
            type="button"
            onClick={() => setActiveSubTab('logs')}
            className={`min-h-[40px] px-3.5 py-1.5 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap flex items-center gap-1.5 cursor-pointer ${
              effectiveSubTab === 'logs'
                ? 'bg-[#0c1426] text-white border border-emerald-500/40'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <Zap size={14} className={effectiveSubTab === 'logs' ? 'text-emerald-400' : ''} />
            Decision Stream ({algoState.decisionLogs.length})
          </button>
        )}

        <button
          type="button"
          onClick={() => setActiveSubTab('history')}
          className={`min-h-[40px] px-3.5 py-1.5 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap flex items-center gap-1.5 cursor-pointer ${
            effectiveSubTab === 'history'
              ? 'bg-[#0c1426] text-white border border-emerald-500/40'
              : 'text-slate-400 hover:text-white'
          }`}
        >
          <Layers size={14} className={effectiveSubTab === 'history' ? 'text-emerald-400' : ''} />
          Closed Trades ({algoState.tradeHistory.length})
        </button>

        <button
          type="button"
          onClick={() => setActiveSubTab('angel-book')}
          className={`min-h-[40px] px-3.5 py-1.5 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap flex items-center gap-1.5 cursor-pointer ${
            effectiveSubTab === 'angel-book'
              ? 'bg-[#0c1426] text-white border border-emerald-500/40'
              : 'text-slate-400 hover:text-white'
          }`}
        >
          <BookOpen size={14} className={effectiveSubTab === 'angel-book' ? 'text-emerald-400' : 'text-emerald-500/80'} />
          Angel Book (Order Book)
        </button>

        <button
          type="button"
          onClick={() => setActiveSubTab('broker')}
          className={`min-h-[40px] px-3.5 py-1.5 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap flex items-center gap-1.5 cursor-pointer ${
            effectiveSubTab === 'broker'
              ? 'bg-[#0c1426] text-white border border-amber-500/40'
              : 'text-slate-400 hover:text-white'
          }`}
        >
          <ShieldCheck size={14} className={algoState.brokerStatus?.isConnected ? 'text-emerald-400' : 'text-amber-400'} />
          Angel One SmartAPI
        </button>

        {isAdminSession && (
          <button
            type="button"
            onClick={() => setActiveSubTab('settings')}
            className={`min-h-[40px] px-3.5 py-1.5 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap flex items-center gap-1.5 cursor-pointer ${
              effectiveSubTab === 'settings'
                ? 'bg-[#0c1426] text-white border border-emerald-500/40'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <Sliders size={14} className={effectiveSubTab === 'settings' ? 'text-emerald-400' : ''} />
            Risk Settings
          </button>
        )}
      </div>

      {/* SUB-TAB: ANGEL BOOK (LIVE API ORDER BOOK) */}
      {effectiveSubTab === 'angel-book' && (
        <AngelOrderBookPanel
          isConnectedHint={isRealBrokerAuthenticated}
          onOpenBrokerConfig={() => setActiveSubTab('broker')}
          onReconciled={onRefreshData}
        />
      )}

      {/* SUB-TAB 1: ACTIVE LIVE POSITIONS */}
      {effectiveSubTab === 'positions' && (
        <div className="space-y-4">
          {algoState.activePositions.length === 0 ? (
            <div className="p-8 text-center bg-[#0c1426] border border-slate-800 rounded-2xl">
              <div className="w-12 h-12 rounded-full bg-slate-900 border border-slate-800 flex items-center justify-center mx-auto text-emerald-400 mb-3">
                <Bot size={22} />
              </div>
              <h3 className="text-sm font-bold text-white tracking-wide">
                No Open Auto Trades
              </h3>
              <p className="text-xs text-slate-400 max-w-md mx-auto mt-1">
                {isAdminSession
                  ? 'The algo trading bot is currently monitoring the shortlisted stocks. As soon as a stock breaches its 9:15–9:25 AM completed reference candle level with all 4 filters satisfied, the engine will automatically enter a BUY or SELL position.'
                  : 'Your auto-trade engine is standing by. Active positions will appear here automatically once a qualified trade executes.'}
              </p>
            </div>
          ) : (
            <>
              {!isAdminSession ? (
                <SubscriberStockCardList
                  alwaysShowActions={true}
                  items={uniqueActivePositions.map((pos): SubscriberCardItem => {
                    const isOption = pos.instrumentType === 'ATM_OPTION';
                    const entryVal = isOption
                      ? pos.optionPremium || pos.entryPrice
                      : pos.entryPrice;
                    const liveVal = isOption
                      ? pos.currentOptionPremium ?? pos.currentPrice
                      : pos.liveSpotPrice ?? pos.currentPrice;
                    const diff = pos.side === 'BUY' ? liveVal - entryVal : entryVal - liveVal;
                    return {
                      id: pos.id,
                      symbol: pos.symbol,
                      displayTitle: pos.optionSymbol || pos.symbol,
                      subtitle: `${pos.name}${pos.strikePrice ? ` · Strike ₹${pos.strikePrice}` : ''}`,
                      quantity: pos.quantity,
                      avgPrice: entryVal,
                      livePrice: liveVal,
                      dayChange: diff,
                      dayChangePct: pos.pnlPercent,
                      currentValue: liveVal * pos.quantity,
                      todayPnl: pos.netPnl ?? pos.pnl,
                      unrealizedPnl: pos.pnl,
                      unrealizedPnlPct: pos.pnlPercent,
                      leftLabel: 'Current Value',
                      centerLabel: "Today's P&L",
                      rightLabel: 'Unrealized P&L',
                      spotPrice: pos.liveSpotPrice ?? pos.underlyingSpotPrice,
                      targetPrice: pos.premiumTarget || pos.targetPrice,
                      stopLossPrice: pos.premiumStopLoss || pos.stopLossPrice,
                      updatedAt: pos.priceUpdatedAt || pos.entryTime,
                      actionLabel: closingId === pos.id ? 'Exiting...' : 'Exit Position',
                      actionVariant: 'rose',
                      actionDisabled: closingId === pos.id,
                      onAction: () => handleClosePosition(pos.id),
                    };
                  })}
                />
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {uniqueActivePositions.map((pos) => {
                    const isBuy = pos.side === 'BUY';
                    const isProfitable = pos.pnl >= 0;

                    return (
                      <div
                        key={pos.id}
                        className="p-5 rounded-2xl bg-[#0c1426] border border-slate-800 shadow-xl relative overflow-hidden"
                      >
                        {/* Position Header */}
                        <div className="flex items-center justify-between pb-3 border-b border-slate-800/80">
                          <div className="flex items-center gap-2">
                            <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold font-mono ${
                              pos.optionType === 'PE'
                                ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                                : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                            }`}>
                              {pos.optionType === 'PE' ? <ArrowDownRight size={14} /> : <ArrowUpRight size={14} />}
                              {pos.optionType ? `BUY ${pos.optionType === 'CE' ? 'CALL (CE)' : 'PUT (PE)'}` : (isBuy ? 'BUY (LONG)' : 'SELL (SHORT)')}
                            </span>
                            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-300">
                              {pos.numberOfLots ? `${pos.numberOfLots} Lots (${pos.quantity} Qty)` : `${pos.quantity} Qty`}
                            </span>
                          </div>

                          <span className="text-[11px] text-slate-400 font-mono">
                            Entered {pos.entryTime}
                          </span>
                        </div>

                        {pos.brokerOrderId && (
                          <div className="mt-2.5 px-2.5 py-1 rounded-lg bg-amber-950/40 border border-amber-600/30 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-amber-300">
                            <div className="flex items-center gap-1.5">
                              <ShieldCheck size={12} className="text-amber-400" />
                              <span>Angel One SmartAPI</span>
                            </div>
                            <div className="flex items-center gap-2">
                              <span className="font-bold">{pos.brokerOrderId}</span>
                              {pos.orderBookStatus && (
                                <span
                                  title={pos.orderBookText || `Order Book: ${pos.orderBookStatus}`}
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                    pos.orderBookStatus === 'COMPLETE'
                                      ? 'bg-emerald-500/20 text-emerald-300'
                                      : pos.orderBookStatus === 'REJECTED' || pos.orderBookStatus === 'CANCELLED'
                                      ? 'bg-rose-500/20 text-rose-300'
                                      : 'bg-cyan-500/20 text-cyan-300'
                                  }`}
                                >
                                  {pos.orderBookStatus}
                                </span>
                              )}
                            </div>
                          </div>
                        )}

                        {/* Stock & Live Price */}
                        <div className="pt-3 flex items-start justify-between">
                          <div>
                            <h4 className="text-base font-bold text-white tracking-tight flex items-center gap-2">
                              <span>{pos.optionSymbol || pos.symbol}</span>
                              {pos.strikePrice && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-500/20 text-blue-300 font-mono">
                                  ATM Strike: ₹{pos.strikePrice}
                                </span>
                              )}
                            </h4>
                            <div className="text-xs text-slate-400 truncate max-w-[200px]">
                              {pos.name}
                            </div>
                          </div>

                          <div className="text-right font-mono">
                            <div className="text-xs text-slate-400">{pos.instrumentType === 'ATM_OPTION' ? 'Live Premium' : 'Current LTP'}</div>
                            <div className="text-lg font-bold text-white tabular-nums">
                              ₹{(pos.instrumentType === 'ATM_OPTION'
                                ? (pos.currentOptionPremium ?? pos.currentPrice)
                                : (pos.liveSpotPrice ?? pos.currentPrice)).toFixed(2)}
                            </div>
                          </div>
                        </div>

                        {/* Execution Parameters Grid */}
                        <div className="mt-4 grid grid-cols-4 gap-2 p-3 rounded-xl bg-[#080f1f] border border-slate-800/80 font-mono text-xs">
                          <div>
                            <span className="text-[10px] text-slate-500 uppercase block font-sans">
                              {pos.instrumentType === 'ATM_OPTION' ? 'Entry Prem' : 'Avg Entry'}
                            </span>
                            <span className="font-bold text-slate-200 tabular-nums">
                              ₹{(pos.instrumentType === 'ATM_OPTION' ? (pos.optionPremium || pos.entryPrice) : pos.entryPrice).toFixed(2)}
                            </span>
                          </div>

                          <div>
                            <span className="text-[10px] text-emerald-500 uppercase block font-sans">
                              {pos.instrumentType === 'ATM_OPTION' ? 'Prem Target' : `Target (+${algoState.targetPct}%)`}
                            </span>
                            <span className="font-bold text-emerald-400 tabular-nums">
                              ₹{(pos.premiumTarget || pos.targetPrice).toFixed(2)}
                            </span>
                          </div>

                          <div>
                            <span className="text-[10px] text-rose-500 uppercase block font-sans">
                              {pos.instrumentType === 'ATM_OPTION' ? 'Prem SL' : `Stop-Loss (-${algoState.stopLossPct}%)`}
                              {(pos.trailingStopActivated || trailingStopLossEnabled) && (
                                <span className="text-emerald-400 font-semibold"> · Trailing</span>
                              )}
                            </span>
                            <span className="font-bold text-rose-400 tabular-nums">
                              ₹{(pos.premiumStopLoss || pos.stopLossPrice).toFixed(2)}
                            </span>
                          </div>

                          <div>
                            <span className="text-[10px] text-slate-400 uppercase block font-sans">
                              Spot LTP
                            </span>
                            <span className="font-bold text-cyan-300 tabular-nums">
                              ₹{(pos.liveSpotPrice ?? pos.currentPrice).toFixed(2)}
                            </span>
                          </div>
                        </div>

                        {/* Live P&L and Close Button */}
                        <div className="mt-4 pt-3 border-t border-slate-800/80 flex items-center justify-between">
                          <div>
                            <span className="text-[10px] text-slate-500 uppercase block">
                              Live Floating P&L
                            </span>
                            <div className={`text-base font-bold font-mono tabular-nums ${
                              isProfitable ? 'text-emerald-400' : 'text-rose-400'
                            }`}>
                              {isProfitable ? '+' : ''}₹{pos.pnl.toFixed(2)} ({isProfitable ? '+' : ''}{pos.pnlPercent}%)
                            </div>
                          </div>

                          <button
                            onClick={() => handleClosePosition(pos.id)}
                            disabled={closingId === pos.id}
                            className="px-3.5 py-1.5 rounded-xl bg-rose-600/20 hover:bg-rose-600 text-rose-300 hover:text-white border border-rose-500/40 text-xs font-bold font-mono transition-all flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                            title={`Exit position ${pos.optionSymbol || pos.symbol}`}
                          >
                            <AlertOctagon size={12} />
                            <span>{closingId === pos.id ? 'Exiting...' : 'Exit Position'}</span>
                          </button>
                        </div>

                        {/* Matched Criteria Chips */}
                        <div className="mt-3 pt-2 border-t border-slate-800/60 flex flex-wrap gap-1.5">
                          {pos.matchedCriteria.map((c, i) => (
                            <span key={i} className="text-[9px] px-2 py-0.5 rounded bg-slate-900 border border-slate-800 text-slate-400 font-mono">
                              {c}
                            </span>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

            {/* Bottom Exit From All Positions Button */}
            <div className="pt-2 flex flex-col sm:flex-row items-center gap-2">
              <button
                onClick={handleSquareOffAll}
                disabled={isSquaringOff}
                className={`w-full py-3 px-4 rounded-xl text-white font-bold text-xs sm:text-sm flex items-center justify-center gap-2 transition-all shadow-lg cursor-pointer disabled:opacity-50 ${
                  confirmExitAll
                    ? 'bg-rose-700 hover:bg-rose-600 ring-2 ring-rose-400'
                    : 'bg-rose-600 hover:bg-rose-500'
                }`}
                title="Exit from all open positions immediately"
              >
                <AlertOctagon size={16} />
                <span>
                  {isSquaringOff
                    ? 'Exiting From All Open Positions...'
                    : confirmExitAll
                    ? `Click Again to Confirm Exit From All (${algoState.activePositions.length}) Positions`
                    : `Exit From All Positions (${algoState.activePositions.length} Open)`}
                </span>
              </button>
              {confirmExitAll && (
                <button
                  type="button"
                  onClick={() => setConfirmExitAll(false)}
                  className="w-full sm:w-auto px-4 py-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold text-xs shrink-0 cursor-pointer"
                >
                  Cancel
                </button>
              )}
            </div>
          </>
        )}
      </div>
    )}

      {/* SUB-TAB 2: AUTONOMOUS DECISION STREAM (Admin Only) */}
      {isAdminSession && effectiveSubTab === 'logs' && (
        <div className="p-4 sm:p-5 rounded-2xl bg-[#0c1426] border border-slate-800 space-y-3">
          <div className="flex items-center justify-between pb-3 border-b border-slate-800">
            <h3 className="text-sm sm:text-base font-bold text-white tracking-tight flex items-center gap-2">
              <Zap size={16} className="text-amber-400" />
              Autonomous Decision Audit Stream
            </h3>
            <span className="text-xs font-mono text-slate-400">
              Live Evaluation History
            </span>
          </div>

          <div className="space-y-2.5 max-h-[500px] overflow-y-auto font-mono text-xs pr-1">
            {uniqueDecisionLogs.map((log) => {
              const isOrder = log.action === 'ORDER_PLACED';
              const isTarget = log.action === 'TARGET_REACHED';
              const isStop = log.action === 'SL_TRIGGERED';

              return (
                <div
                  key={log.id}
                  className={`p-3 rounded-xl border transition-colors ${
                    isOrder
                      ? 'bg-emerald-950/20 border-emerald-800/40'
                      : isTarget
                      ? 'bg-emerald-950/30 border-emerald-500/50'
                      : isStop
                      ? 'bg-rose-950/30 border-rose-800/40'
                      : 'bg-[#080f1f] border-slate-800'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 pb-1 text-[11px]">
                    <span className="font-bold text-white flex items-center gap-1.5">
                      <span className={`w-1.5 h-1.5 rounded-full ${
                        isTarget ? 'bg-emerald-400' : isStop ? 'bg-rose-400' : 'bg-amber-400'
                      }`} />
                      {log.symbol}
                    </span>
                    <span className="text-slate-500">{log.timestamp}</span>
                  </div>
                  <div className={`font-semibold text-xs mt-0.5 ${
                    isTarget ? 'text-emerald-300' : isStop ? 'text-rose-300' : 'text-slate-200'
                  }`}>
                    {log.message}
                  </div>
                  <div className="text-[11px] text-slate-400 font-sans mt-1">
                    {log.details}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* SUB-TAB 3: CLOSED TRADES HISTORY */}
      {effectiveSubTab === 'history' && (
        <div className="p-4 sm:p-5 rounded-2xl bg-[#0c1426] border border-slate-800 space-y-3 overflow-x-auto">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-800 text-xs font-mono">
            <div className="flex flex-wrap items-center gap-3">
              <div className="font-sans font-bold text-white text-sm">
                API &amp; Bot Trade History ({filteredTradeHistory.length})
              </div>
              <div className="flex items-center bg-[#080f1f] p-0.5 rounded-lg border border-slate-800 text-[11px] font-sans">
                {(
                  [
                    { id: 'ALL', label: 'All' },
                    { id: 'API', label: 'Angel API' },
                    { id: 'PAPER', label: 'Paper' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setTradeSourceFilter(opt.id)}
                    className={`px-2.5 py-1 rounded-md font-semibold whitespace-nowrap cursor-pointer transition-colors ${
                      tradeSourceFilter === opt.id
                        ? 'bg-emerald-500 text-slate-950'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={handleSyncOrderBookHistory}
                disabled={isSyncingOrderBook}
                className="min-h-[30px] px-2.5 py-1 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/40 text-cyan-200 font-sans font-semibold text-xs inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw size={12} className={isSyncingOrderBook ? 'animate-spin' : ''} />
                <span>{isSyncingOrderBook ? 'Syncing Order Book...' : 'Sync Order Book & API History'}</span>
              </button>
              <span className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800 text-slate-300">
                Realized P&amp;L:{' '}
                <strong className={algoState.totalRealizedPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                  {algoState.totalRealizedPnl >= 0 ? '+' : ''}₹{algoState.totalRealizedPnl.toFixed(2)}
                </strong>
              </span>
              <span className="px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-bold">
                Target Hit Achieve:{' '}
                {filteredTradeHistory.length > 0
                  ? `${((filteredTradeHistory.filter((t) => t.status === 'TARGET_HIT').length / filteredTradeHistory.length) * 100).toFixed(1)}% (${filteredTradeHistory.filter((t) => t.status === 'TARGET_HIT').length}/${filteredTradeHistory.length})`
                  : '0.0% (0/0)'}
              </span>
            </div>
          </div>

          {orderBookSyncFeedback && (
            <div
              className={`px-3 py-2 rounded-lg border text-xs flex items-center justify-between gap-2 ${
                orderBookSyncFeedback.type === 'success'
                  ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-200'
                  : 'bg-amber-950/40 border-amber-500/40 text-amber-200'
              }`}
            >
              <span>{orderBookSyncFeedback.message}</span>
              <button
                type="button"
                onClick={() => setOrderBookSyncFeedback(null)}
                className="text-[11px] font-mono opacity-80 hover:opacity-100 cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          {filteredTradeHistory.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-400">
              {uniqueTradeHistory.length === 0
                ? 'No closed trades recorded yet for your account. Use "Sync Order Book & API History" to pull executed Angel One SmartAPI fills.'
                : 'No trades match the selected source filter.'}
            </div>
          ) : (
          <table className="w-full text-left border-collapse text-xs font-mono">
            <thead>
              <tr className="border-b border-slate-800 text-[11px] uppercase tracking-wider text-slate-400">
                <th className="py-2.5 px-3">Symbol / Order ID</th>
                <th className="py-2.5 px-2">Side</th>
                <th className="py-2.5 px-2">Qty</th>
                <th className="py-2.5 px-2 text-right">Entry (₹)</th>
                <th className="py-2.5 px-2 text-right">Exit (₹)</th>
                <th className="py-2.5 px-2 text-right">Net P&L (₹)</th>
                <th className="py-2.5 px-2 text-right">P&L %</th>
                <th className="py-2.5 px-3 text-center">Status / Order Book</th>
                <th className="py-2.5 px-2">Entry / Exit</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {filteredTradeHistory.map((trade) => {
                const isWin = trade.pnl >= 0;
                const isRealApi =
                  Boolean(trade.brokerOrderId) &&
                  !String(trade.brokerOrderId).startsWith('PAPER-') &&
                  !String(trade.brokerOrderId).startsWith('AO-ORD-');
                return (
                  <tr key={trade.id} className="hover:bg-slate-800/20">
                    <td className="py-3 px-3 font-bold text-white font-sans">
                      <div>{trade.optionSymbol || trade.symbol}</div>
                      {isRealApi ? (
                        <div className="text-[10px] text-amber-400 font-mono flex items-center gap-1.5 mt-0.5">
                          <ShieldCheck size={10} />
                          <span>{trade.brokerOrderId}</span>
                        </div>
                      ) : (
                        <div className="text-[10px] text-slate-500 font-mono">Paper Sim</div>
                      )}
                    </td>
                    <td className="py-3 px-2">
                      <span className={`font-bold text-xs ${
                        trade.optionType === 'PE'
                          ? 'text-rose-400'
                          : 'text-emerald-400'
                      }`}>
                        {trade.optionType ? `BUY ${trade.optionType}` : trade.side}
                      </span>
                    </td>
                    <td className="py-3 px-2 text-slate-300">
                      {trade.numberOfLots ? `${trade.numberOfLots}L (${trade.quantity})` : trade.quantity}
                    </td>
                    <td className="py-3 px-2 text-right text-slate-200 tabular-nums">
                      {trade.entryPrice.toFixed(2)}
                    </td>
                    <td className="py-3 px-2 text-right font-bold text-white tabular-nums">
                      {trade.exitPrice?.toFixed(2) || '—'}
                    </td>
                    <td className={`py-3 px-2 text-right font-bold tabular-nums ${
                      isWin ? 'text-emerald-400' : 'text-rose-400'
                    }`}>
                      {isWin ? '+' : ''}₹{trade.pnl.toFixed(2)}
                    </td>
                    <td className={`py-3 px-2 text-right font-bold tabular-nums ${
                      isWin ? 'text-emerald-400' : 'text-rose-400'
                    }`}>
                      {isWin ? '+' : ''}{trade.pnlPercent}%
                    </td>
                    <td className="py-3 px-3 text-center">
                      <div className={`text-[11px] font-bold ${
                        trade.status === 'TARGET_HIT'
                          ? 'text-emerald-400'
                          : trade.status === 'SL_HIT'
                          ? 'text-rose-400'
                          : 'text-slate-300'
                      }`}>
                        {trade.status.replace('_', ' ')}
                      </div>
                      {trade.orderBookStatus && (
                        <div
                          title={trade.orderBookText || `Order Book: ${trade.orderBookStatus}`}
                          className={`text-[10px] font-mono mt-0.5 ${
                            trade.orderBookStatus === 'COMPLETE'
                              ? 'text-emerald-400/90'
                              : trade.orderBookStatus === 'REJECTED' || trade.orderBookStatus === 'CANCELLED'
                              ? 'text-rose-400/90'
                              : 'text-cyan-300/90'
                          }`}
                        >
                          OB: {trade.orderBookStatus}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-2 text-[11px] text-slate-400 whitespace-nowrap">
                      {trade.entryTime} → {trade.exitTime || 'Open'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          )}
        </div>
      )}

      {/* SUB-TAB 4: ALGO RISK SETTINGS & RATIO (Admin Only) */}
      {isAdminSession && effectiveSubTab === 'settings' && (
        <div className="p-5 rounded-2xl bg-[#0c1426] border border-slate-800 max-w-xl">
          <div className={`flex flex-wrap items-center justify-between gap-2 ${isRiskRatioMinimized ? '' : 'pb-3 border-b border-slate-800'}`}>
            <div>
              <h3 className="text-sm sm:text-base font-bold text-white tracking-tight flex items-center gap-2">
                <Sliders size={16} className="text-emerald-400" />
                Automated Trading Risk &amp; Ratio Parameters
              </h3>
              {isRiskRatioMinimized && (
                <div className="mt-1.5 text-[11px] font-mono text-slate-300 flex flex-wrap items-center gap-2">
                  <span>Max Pos: <strong className="text-white">{maxPositions}</strong></span>
                  <span className="text-slate-600">|</span>
                  <span>Target/SL Ratio: <strong className="text-emerald-400">+{targetPct}%</strong> / <strong className="text-rose-400">-{stopLossPct}%</strong> ({stopLossPct > 0 ? (targetPct / stopLossPct).toFixed(2) : '—'}:1)</span>
                  <span className="text-slate-600">|</span>
                  <span>Cash Ratio: <strong className="text-amber-300">{useRealAccountMoney ? `${realMoneyAllocatedPct}%` : 'Simulated'}</strong></span>
                </div>
              )}
            </div>
            <div className="flex items-center gap-2">
              {savedSettingsSuccess && (
                <span className="text-xs font-bold text-emerald-400 flex items-center gap-1 font-mono">
                  <CheckCircle2 size={13} />
                  Settings Saved
                </span>
              )}
              <button
                type="button"
                onClick={() => toggleSectionMin('min_risk_ratio', setIsRiskRatioMinimized)}
                className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[11px] font-semibold transition-colors cursor-pointer"
                title={isRiskRatioMinimized ? 'Maximize Risk & Ratio Settings' : 'Minimize Risk & Ratio Settings'}
              >
                {isRiskRatioMinimized ? <Maximize2 size={12} /> : <Minimize2 size={12} />}
                <span>{isRiskRatioMinimized ? 'Maximize' : 'Minimize'}</span>
              </button>
            </div>
          </div>

          {!isRiskRatioMinimized && (
          <form onSubmit={handleSaveSettings} className="mt-4 space-y-4 text-xs font-mono">
            <div>
              <label className="text-slate-300 block mb-1">
                Max Concurrent Open Positions:
              </label>
              <input
                type="number"
                min="1"
                max="10"
                value={maxPositions}
                onChange={(e) => setMaxPositions(parseInt(e.target.value) || 1)}
                className="w-full px-3 py-2 rounded-xl bg-[#080f1f] border border-slate-800 text-white font-mono focus:outline-none focus:border-emerald-500"
              />
              <span className="text-[10px] text-slate-500 font-sans block mt-0.5">
                Controls maximum exposure (e.g. 2 to 4 concurrent stocks).
              </span>
            </div>

            <div>
              <label className="text-slate-300 block mb-1">
                Capital Sizing per Trade (₹ INR):
              </label>
              <input
                type="number"
                step="10000"
                min="10000"
                value={capitalPerTrade}
                onChange={(e) => setCapitalPerTrade(parseInt(e.target.value) || 50000)}
                className="w-full px-3 py-2 rounded-xl bg-[#080f1f] border border-slate-800 text-white font-mono focus:outline-none focus:border-emerald-500"
              />
              <span className="text-[10px] text-slate-500 font-sans block mt-0.5">
                Automatically determines share quantity based on stock LTP.
              </span>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-slate-300 block mb-1">
                  Profit Target (%):
                </label>
                <input
                  type="number"
                  step="0.1"
                  min="0.5"
                  max="10"
                  value={targetPct}
                  onChange={(e) => setTargetPct(parseFloat(e.target.value) || 1.5)}
                  className="w-full px-3 py-2 rounded-xl bg-[#080f1f] border border-slate-800 text-white font-mono focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div>
                <label className="text-slate-300 block mb-1">
                  Stop Loss (%):
                </label>
                <input
                  type="number"
                  step="0.1"
                  min="0.3"
                  max="5"
                  value={stopLossPct}
                  onChange={(e) => setStopLossPct(parseFloat(e.target.value) || 0.8)}
                  className="w-full px-3 py-2 rounded-xl bg-[#080f1f] border border-slate-800 text-white font-mono focus:outline-none focus:border-emerald-500"
                />
              </div>
            </div>

            {/* Trailing Stop-Loss Configuration Toggle */}
            <div className="pt-3 border-t border-slate-800/80">
              <div className="flex items-center justify-between gap-3 p-3.5 rounded-xl bg-[#080f1f] border border-slate-800">
                <div className="flex items-start gap-2.5">
                  <ShieldCheck
                    size={18}
                    className={trailingStopLossEnabled ? 'text-emerald-400 shrink-0 mt-0.5' : 'text-slate-500 shrink-0 mt-0.5'}
                  />
                  <div>
                    <span className="text-xs font-bold text-white font-sans block">
                      Trailing Stop-Loss Protection
                    </span>
                    <span className="text-[11px] text-slate-400 font-sans block mt-0.5">
                      Dynamically raises the stop-loss exit level as favorable price movement occurs to lock in gains.
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={trailingStopLossEnabled}
                  disabled={isTogglingTrailingSL}
                  onClick={() => handleToggleTrailingSL()}
                  className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 focus:outline-none ${
                    trailingStopLossEnabled ? 'bg-emerald-600' : 'bg-slate-700'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition duration-200 ${
                      trailingStopLossEnabled ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>
            </div>

            {/* Real Money Sizing & Angel One Account Integration */}
            <div className="pt-3 border-t border-slate-800/80 space-y-3">
              <div className="flex items-center justify-between p-3 rounded-xl bg-amber-950/20 border border-amber-500/30">
                <div className="flex items-center gap-2.5">
                  <Coins size={18} className="text-amber-400 shrink-0" />
                  <div>
                    <span className="text-xs font-bold text-white block">Real Money Sizing from Angel Account</span>
                    <span className="text-[10px] text-amber-200/70 font-sans">
                      Automatically sizes orders based on Angel One live cash margin
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => handleToggleRealMoneyMode(!useRealAccountMoney)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold font-mono transition-all ${
                    useRealAccountMoney && isRealBrokerAuthenticated
                      ? 'bg-emerald-600 text-white shadow-sm'
                      : 'bg-slate-800 text-slate-400 hover:text-white'
                  }`}
                >
                  {useRealAccountMoney && isRealBrokerAuthenticated
                    ? 'REAL MONEY ACTIVE'
                    : useRealAccountMoney
                    ? 'AUTH REQUIRED'
                    : 'SIMULATED'}
                </button>
              </div>

              {useRealAccountMoney && (
                <div className="p-3.5 rounded-xl bg-[#080f1f] border border-slate-800 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <label className="text-slate-300 text-xs">
                      Angel Account Cash Allocation per Trade:
                    </label>
                    <span className="text-xs font-bold text-amber-300 font-mono">
                      {realMoneyAllocatedPct}% of Live Cash
                    </span>
                  </div>
                  <input
                    type="range"
                    min="5"
                    max="100"
                    step="5"
                    value={realMoneyAllocatedPct}
                    onChange={(e) => handleToggleRealMoneyMode(true, parseInt(e.target.value))}
                    className="w-full accent-amber-500"
                  />
                  <div className="flex items-center justify-between text-[11px] text-slate-400 font-mono">
                    <span>Angel Cash: ₹{(algoState.brokerStatus?.availableCash || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                    <span className="text-emerald-400 font-bold">
                      Allocated Sizing: ₹{(((algoState.brokerStatus?.availableCash || 0) * realMoneyAllocatedPct) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                    </span>
                  </div>
                </div>
              )}
            </div>

            {/* Target Hit High-Volume Audio Test */}
            <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between p-3 rounded-xl bg-slate-900/60 border border-slate-800">
              <div className="flex items-center gap-2">
                <Volume2 size={16} className="text-emerald-400 shrink-0" />
                <div>
                  <span className="text-xs font-bold text-white block">Target Hit Sound Notification</span>
                  <span className="text-[10px] text-slate-400 font-sans">High-volume 5-tone fanfare + Speech announcement</span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => alertSoundManager.playTargetHitHighVolumeSound('DEMO-NIFTY', 1850.50, true)}
                className="px-3 py-1.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 border border-emerald-500/30 text-xs font-bold font-mono transition-all flex items-center gap-1.5"
              >
                <Volume2 size={12} />
                Test Loud Sound
              </button>
            </div>

            <div className="pt-2 flex flex-wrap items-center justify-between gap-2">
              {confirmResetAccount ? (
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-mono text-amber-300">Clear trades & reset session?</span>
                  <button
                    type="button"
                    onClick={handleResetAccount}
                    className="px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold font-sans cursor-pointer"
                  >
                    Confirm Reset
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmResetAccount(false)}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold font-sans cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmResetAccount(true)}
                  className="px-3 py-2 rounded-xl bg-cyan-950/80 hover:bg-cyan-900 text-cyan-300 border border-cyan-500/30 text-xs font-semibold flex items-center gap-1.5 transition-colors font-sans cursor-pointer"
                  title="Clear all trade data and start new session today with active Angel One API"
                >
                  <RotateCcw size={13} />
                  <span>New Session (Clear Trades)</span>
                </button>
              )}

              <button
                type="submit"
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition-all shadow-md font-sans"
              >
                Save Risk Parameters
              </button>
            </div>
          </form>
          )}
        </div>
      )}

      {/* SUB-TAB 5: ANGEL ONE SMARTAPI GATEWAY */}
      {effectiveSubTab === 'broker' && (
        <div className="space-y-5 animate-in fade-in duration-150">
          {/* Header Banner */}
          <div className="p-5 rounded-2xl bg-gradient-to-r from-[#0b132b] via-amber-950/20 to-[#0b132b] border border-amber-600/30 flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <div className="w-12 h-12 rounded-2xl bg-amber-500/20 border border-amber-500/40 text-amber-400 flex items-center justify-center shrink-0 shadow-lg shadow-amber-950/30">
                <ShieldCheck size={24} />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-base font-bold text-white tracking-tight">
                    Angel One SmartAPI Trading Gateway
                  </h3>
                  <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold uppercase tracking-wider ${
                    algoState.brokerStatus?.isConnected
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                      : 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                  }`}>
                    {algoState.brokerStatus?.isConnected ? 'SESSION ACTIVE' : 'API KEY LINKED'}
                  </span>
                </div>
                <p className="text-xs text-slate-400 mt-1">
                  {isAdminSession
                    ? 'Autonomous stock screening triggers automatically execute intraday equity orders on Angel One via SmartAPI.'
                    : 'Connect your Angel One SmartAPI account to automatically execute qualified trades.'}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 self-end md:self-auto font-mono">
              <button
                type="button"
                onClick={() =>
                  setAllApiConfigMinimized(!(isApiAuthMinimized && isContractMinimized))
                }
                className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer font-sans"
                title={
                  isApiAuthMinimized && isContractMinimized
                    ? 'Maximize all API configuration sections'
                    : 'Minimize all API configuration sections'
                }
              >
                {isApiAuthMinimized && isContractMinimized ? (
                  <Maximize2 size={13} />
                ) : (
                  <Minimize2 size={13} />
                )}
                <span>
                  {isApiAuthMinimized && isContractMinimized ? 'Maximize Config' : 'Minimize Config'}
                </span>
              </button>
              <button
                onClick={() => handleSwitchMode(algoState.executionMode === 'BROKER_LIVE' ? 'PAPER_TRADING' : 'BROKER_LIVE')}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all shadow-md flex items-center gap-1.5 ${
                  algoState.executionMode === 'BROKER_LIVE'
                    ? 'bg-amber-600 hover:bg-amber-500 text-white shadow-amber-950/40'
                    : 'bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700'
                }`}
              >
                <Zap size={14} />
                {algoState.executionMode === 'BROKER_LIVE' ? 'Live Routing: ENABLED' : 'Enable Live Routing'}
              </button>
            </div>
          </div>

          {/* Key Parameters 5-Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 font-mono text-xs">
            {/* Card 1: API Key */}
            <div className="p-4 rounded-xl bg-[#0c1426] border border-slate-800">
              <div className="flex items-center justify-between text-slate-400 mb-1 font-sans">
                <span className="text-[10px] uppercase tracking-wider flex items-center gap-1">
                  <Key size={12} className="text-amber-400" />
                  SmartAPI Key
                </span>
                <span className={`text-[9px] px-1.5 py-0.2 rounded font-mono ${
                  algoState.brokerStatus?.isConnected
                    ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                    : 'bg-slate-800 text-slate-400 border border-slate-700'
                }`}>
                  {algoState.brokerStatus?.isConnected ? 'Linked' : 'Not Linked'}
                </span>
              </div>
              <div className="flex items-center justify-between mt-2">
                <span className="font-bold text-white tracking-wider text-xs truncate max-w-[150px]">
                  {algoState.brokerStatus?.apiKeyMasked || 'No Key Configured'}
                </span>
                <div className="flex items-center gap-1">
                  <button
                    onClick={handleCopyApiKey}
                    title="Copy API Key"
                    className="p-1 rounded text-slate-400 hover:text-white"
                  >
                    {isCopied ? <CheckCircle2 size={13} className="text-emerald-400" /> : <Copy size={13} />}
                  </button>
                </div>
              </div>
              <span className="text-[10px] text-slate-500 font-sans block mt-1">
                {algoState.brokerStatus?.isConnected ? 'Configured on session' : 'Credentials cleared'}
              </span>
            </div>

            {/* Card 2: Account Client Code */}
            <div className="p-4 rounded-xl bg-[#0c1426] border border-slate-800">
              <span className="text-[10px] uppercase tracking-wider text-slate-400 block font-sans mb-1">
                Client User Code
              </span>
              <div className="text-sm font-bold text-white mt-2">
                {algoState.brokerStatus?.clientCode || 'Ready to Connect'}
              </div>
              <span className="text-[10px] text-slate-500 font-sans block mt-1">
                {algoState.brokerStatus?.accountName || 'Angel One Account'}
              </span>
            </div>

            {/* Card 3: RMS Total Available Margin */}
            <div className="p-4 rounded-xl bg-[#0c1426] border border-emerald-500/30 relative">
              <div className="flex items-center justify-between text-slate-400 mb-1 font-sans">
                <span className="text-[10px] uppercase tracking-wider text-emerald-400 font-bold flex items-center gap-1">
                  <Landmark size={12} />
                  Total RMS Margin
                </span>
                <button
                  type="button"
                  onClick={handleSyncRMSFunds}
                  disabled={isSyncingFunds}
                  title="Sync Angel One Funds"
                  className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-white transition-colors"
                >
                  <RefreshCw size={11} className={isSyncingFunds ? 'animate-spin text-emerald-400' : ''} />
                </button>
              </div>
              <div className="text-sm font-bold text-emerald-400 tabular-nums mt-1">
                ₹{(algoState.brokerStatus?.availableMargin ?? 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
              </div>
              <span className="text-[10px] text-slate-400 font-sans block mt-0.5">
                Cash: ₹{(algoState.brokerStatus?.availableCash ?? 0).toLocaleString('en-IN')}
              </span>
            </div>

            {/* Card 4: Collateral & Utilized */}
            <div className="p-4 rounded-xl bg-[#0c1426] border border-slate-800">
              <span className="text-[10px] uppercase tracking-wider text-slate-400 block font-sans mb-1">
                Collateral / Margin Used
              </span>
              <div className="text-xs font-bold text-slate-200 tabular-nums mt-2">
                ₹{(algoState.brokerStatus?.collateral ?? 0).toLocaleString('en-IN')}
                <span className="text-slate-500 font-normal"> / </span>
                <span className="text-rose-400">₹{(algoState.brokerStatus?.marginUsed ?? 0).toLocaleString('en-IN')}</span>
              </div>
              <span className="text-[10px] text-slate-500 font-sans block mt-1">Pledge + Stock Margin</span>
            </div>

            {/* Card 5: Real Money Execution */}
            <div className="p-4 rounded-xl bg-[#0c1426] border border-slate-800">
              <div className="flex items-center justify-between text-slate-400 mb-1 font-sans">
                <span className="text-[10px] uppercase tracking-wider">Real Money</span>
                <span className={`text-[9px] px-1.5 py-0.2 rounded font-bold ${
                  algoState.useRealAccountMoney ?? true
                    ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                    : 'bg-slate-800 text-slate-400'
                }`}>
                  {algoState.useRealAccountMoney ?? true ? 'ACTIVE' : 'SIM'}
                </span>
              </div>
              <div className="text-xs font-bold text-white mt-2">
                {algoState.realMoneyAllocatedPct ?? 25}% Cash Sizing
              </div>
              <span className="text-[10px] text-slate-500 font-sans block mt-1">
                apiconnect.angelone.in
              </span>
            </div>
          </div>

          {/* Interactive Connection / Credentials Panel */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* Connection Form / Active Status */}
            <div className={`${isAdminSession ? 'lg:col-span-7' : 'lg:col-span-12'} p-5 rounded-2xl bg-[#0c1426] border border-slate-800`}>
              <div className={`flex flex-wrap items-center justify-between gap-2 ${isApiAuthMinimized ? '' : 'pb-3 border-b border-slate-800'}`}>
                <div>
                  <h4 className="text-sm font-bold text-white tracking-tight flex items-center gap-2">
                    <Lock size={15} className="text-amber-400" />
                    Angel One Session Authentication (API Configuration)
                  </h4>
                  {isApiAuthMinimized && (
                    <div className="mt-1.5 text-[11px] font-mono text-slate-300 flex flex-wrap items-center gap-2">
                      <span>Client: <strong className="text-white">{algoState.brokerStatus?.clientCode || 'Not Set'}</strong></span>
                      <span className="text-slate-600">|</span>
                      <span>Key: <strong className="text-amber-300">{algoState.brokerStatus?.apiKeyMasked || 'None'}</strong></span>
                      <span className="text-slate-600">|</span>
                      <span className={algoState.brokerStatus?.isConnected ? 'text-emerald-400 font-bold' : 'text-slate-400'}>
                        {algoState.brokerStatus?.isConnected ? 'LIVE & SECURED' : 'DISCONNECTED'}
                      </span>
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  {algoState.brokerStatus?.isConnected && (
                    <span className="text-xs font-bold text-emerald-400 font-mono flex items-center gap-1">
                      <CheckCircle2 size={13} />
                      Connected
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => toggleSectionMin('min_api_auth', setIsApiAuthMinimized)}
                    className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[11px] font-semibold transition-colors cursor-pointer"
                    title={isApiAuthMinimized ? 'Maximize API Authentication Panel' : 'Minimize API Authentication Panel'}
                  >
                    {isApiAuthMinimized ? <Maximize2 size={12} /> : <Minimize2 size={12} />}
                    <span>{isApiAuthMinimized ? 'Maximize' : 'Minimize'}</span>
                  </button>
                </div>
              </div>

              {!isApiAuthMinimized && (
              <>
              {brokerFeedback && (
                <div className={`mt-3 p-3 rounded-xl border text-xs font-mono flex items-center gap-2 ${
                  brokerFeedback.type === 'success'
                    ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-300'
                    : 'bg-rose-950/40 border-rose-500/40 text-rose-300'
                }`}>
                  {brokerFeedback.type === 'success' ? <CheckCircle2 size={14} /> : <AlertCircle size={14} />}
                  <span>{brokerFeedback.message}</span>
                </div>
              )}

              <div className="mt-3">
                <AngelStaticIpHelper
                  initialIp={algoState.brokerStatus?.serverOutboundIp}
                  lastRejectedIp={algoState.brokerStatus?.lastRejectedIp}
                  usingStaticProxy={algoState.brokerStatus?.usingStaticProxy}
                  errorMessage={
                    brokerFeedback?.type === 'error'
                      ? brokerFeedback.message
                      : algoState.brokerStatus?.lastAuthError
                  }
                  compact
                />
              </div>

              {algoState.brokerStatus?.isConnected ? (
                <div className="mt-4 space-y-4 text-xs font-mono">
                  <div className="p-4 rounded-xl bg-[#080f1f] border border-emerald-500/30 space-y-2">
                    <div className="flex justify-between items-center">
                      <span className="text-slate-400">Authenticated Client:</span>
                      <strong className="text-white">{algoState.brokerStatus.clientCode}</strong>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-slate-400">Account Name:</span>
                      <strong className="text-slate-200">{algoState.brokerStatus.accountName}</strong>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-slate-400">Session Logged At:</span>
                      <strong className="text-slate-200">{algoState.brokerStatus.lastLoginTime}</strong>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-slate-400">SmartAPI Gateway:</span>
                      <span className="text-emerald-400">LIVE & SECURED</span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                    {confirmDisconnectBroker ? (
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] font-mono text-rose-300">Clear credentials?</span>
                        <button
                          type="button"
                          onClick={handleDisconnectAngelOne}
                          className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold font-sans"
                        >
                          Confirm Disconnect
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDisconnectBroker(false)}
                          className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold font-sans"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDisconnectBroker(true)}
                        className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-rose-400 border border-slate-700 text-xs font-semibold transition-colors font-sans"
                      >
                        Disconnect Session
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => handleSwitchMode('BROKER_LIVE')}
                      className={`px-4 py-2 rounded-xl text-xs font-bold transition-all shadow-md font-sans ${
                        algoState.executionMode === 'BROKER_LIVE' && isRealBrokerAuthenticated
                          ? 'bg-emerald-600 text-white'
                          : 'bg-amber-600 hover:bg-amber-500 text-white'
                      }`}
                    >
                      {algoState.executionMode === 'BROKER_LIVE' && isRealBrokerAuthenticated
                        ? 'Live Mode Selected (Auth Verified)'
                        : algoState.executionMode === 'BROKER_LIVE'
                        ? 'Live Mode Selected (Auth Required)'
                        : 'Select Live Execution Mode'}
                    </button>
                  </div>
                </div>
              ) : (
                <form onSubmit={handleConnectAngelOne} className="mt-4 space-y-3.5 text-xs font-mono">
                  <div>
                    <label className="text-slate-300 block mb-1">
                      Angel One SmartAPI Key:
                    </label>
                    <input
                      type="text"
                      placeholder="Enter SmartAPI Key"
                      value={apiKeyInput}
                      onChange={(e) => setApiKeyInput(e.target.value.trim())}
                      className="w-full px-3 py-2 rounded-xl bg-[#080f1f] border border-slate-800 text-white font-mono focus:outline-none focus:border-amber-500 placeholder:text-slate-600 text-xs"
                    />
                  </div>

                  <div>
                    <label className="text-slate-300 block mb-1">
                      Angel One Client Code (User ID):
                    </label>
                    <input
                      type="text"
                      placeholder="e.g. Client ID"
                      value={clientCodeInput}
                      onChange={(e) => setClientCodeInput(e.target.value.toUpperCase())}
                      className="w-full px-3 py-2 rounded-xl bg-[#080f1f] border border-slate-800 text-white font-mono uppercase focus:outline-none focus:border-amber-500 placeholder:text-slate-600"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="text-slate-300 block mb-1">
                        4-Digit MPIN / Password:
                      </label>
                      <input
                        type="password"
                        placeholder="••••"
                        maxLength={8}
                        value={mpinInput}
                        onChange={(e) => setMpinInput(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl bg-[#080f1f] border border-slate-800 text-white font-mono focus:outline-none focus:border-amber-500 placeholder:text-slate-600"
                      />
                    </div>

                    <div>
                      <label className="text-slate-300 block mb-1">
                        6-Digit TOTP (Authenticator App):
                      </label>
                      <input
                        type="text"
                        placeholder="e.g. 123456"
                        maxLength={6}
                        value={totpInput}
                        onChange={(e) => setTotpInput(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl bg-[#080f1f] border border-slate-800 text-white font-mono focus:outline-none focus:border-amber-500 placeholder:text-slate-600"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="text-slate-300 block mb-1">
                      TOTP Secret Key (Optional for auto-regeneration):
                    </label>
                    <input
                      type="text"
                      placeholder="e.g. JBSWY3DPEHPK3PXP"
                      value={totpSecretInput}
                      onChange={(e) => setTotpSecretInput(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl bg-[#080f1f] border border-slate-800 text-white font-mono focus:outline-none focus:border-amber-500 placeholder:text-slate-600 text-[11px]"
                    />
                    <span className="text-[10px] text-slate-500 font-sans block mt-0.5">
                      If provided, the algo bot automatically generates fresh 2FA codes for intraday sessions.
                    </span>
                  </div>

                  <div className="pt-2 flex items-center justify-end">
                    <button
                      type="submit"
                      disabled={isConnectingBroker}
                      className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold transition-all shadow-md font-sans cursor-pointer"
                    >
                      {isConnectingBroker ? 'Connecting to Angel One...' : 'Connect to Angel One'}
                    </button>
                  </div>
                </form>
              )}
              </>
              )}
            </div>

            {/* Right 5 cols: SmartAPI Order Parameters & Rules (Admin Only) */}
            {isAdminSession && (
            <div className="lg:col-span-5 p-5 rounded-2xl bg-[#0c1426] border border-slate-800 space-y-3">
              <div className={`flex flex-wrap items-center justify-between gap-2 ${isContractMinimized ? '' : 'pb-2 border-b border-slate-800'}`}>
                <div>
                  <h4 className="text-sm font-bold text-white tracking-tight flex items-center gap-2">
                    <Sliders size={15} className="text-emerald-400" />
                    SmartAPI Order Routing Contract
                  </h4>
                  {isContractMinimized && (
                    <div className="mt-1.5 text-[11px] font-mono text-slate-300 flex flex-wrap items-center gap-1.5">
                      <span>{contractVariety}</span>
                      <span className="text-slate-600">·</span>
                      <span>{contractExchange}</span>
                      <span className="text-slate-600">·</span>
                      <span className="text-emerald-400">{contractProductType}</span>
                      <span className="text-slate-600">·</span>
                      <span>{contractOrderType}</span>
                      <span className="text-slate-600">·</span>
                      <span className="text-emerald-400">+{targetPct}%</span>
                      <span>/</span>
                      <span className="text-rose-400">-{stopLossPct}%</span>
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  {savedContractSuccess && (
                    <span className="text-[11px] font-bold text-emerald-400 flex items-center gap-1 font-mono">
                      <CheckCircle2 size={12} />
                      Saved
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => toggleSectionMin('min_routing_contract', setIsContractMinimized)}
                    className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[11px] font-semibold transition-colors cursor-pointer"
                    title={isContractMinimized ? 'Maximize Order Routing Contract' : 'Minimize Order Routing Contract'}
                  >
                    {isContractMinimized ? <Maximize2 size={12} /> : <Minimize2 size={12} />}
                    <span>{isContractMinimized ? 'Maximize' : 'Minimize'}</span>
                  </button>
                </div>
              </div>

              {!isContractMinimized && (
              <>
              {contractError && (
                <div className="p-2.5 rounded-lg bg-rose-950/50 border border-rose-500/40 text-rose-300 text-[11px] font-mono">
                  {contractError}
                </div>
              )}

              <form onSubmit={handleSaveRoutingContract} className="space-y-2.5 text-xs font-mono">
                <div className="flex items-center justify-between gap-3 p-2 rounded-lg bg-[#080f1f] border border-slate-800/80">
                  <label htmlFor="contract-variety" className="text-slate-400 shrink-0">
                    Order Variety:
                  </label>
                  <select
                    id="contract-variety"
                    value={contractVariety}
                    onChange={(e) => setContractVariety(e.target.value as SmartApiRoutingContract['variety'])}
                    className="bg-slate-900 border border-slate-700 rounded-md px-2.5 py-1 text-white font-bold text-right focus:outline-none focus:border-emerald-500 cursor-pointer"
                  >
                    <option value="NORMAL">NORMAL</option>
                    <option value="STOPLOSS">STOPLOSS</option>
                    <option value="AMO">AMO</option>
                    <option value="ROBO">ROBO</option>
                  </select>
                </div>

                <div className="flex items-center justify-between gap-3 p-2 rounded-lg bg-[#080f1f] border border-slate-800/80">
                  <label htmlFor="contract-exchange" className="text-slate-400 shrink-0">
                    Exchange:
                  </label>
                  <select
                    id="contract-exchange"
                    value={contractExchange}
                    onChange={(e) => setContractExchange(e.target.value as SmartApiRoutingContract['exchange'])}
                    className="bg-slate-900 border border-slate-700 rounded-md px-2.5 py-1 text-white font-bold text-right focus:outline-none focus:border-emerald-500 cursor-pointer"
                  >
                    <option value="AUTO">AUTO (NFO / MCX / NSE)</option>
                    <option value="NFO">NFO (F&amp;O Options)</option>
                    <option value="MCX">MCX (Commodity F&amp;O)</option>
                    <option value="NSE">NSE (Equity Spot)</option>
                    <option value="BSE">BSE</option>
                    <option value="BFO">BFO</option>
                  </select>
                </div>

                <div className="flex items-center justify-between gap-3 p-2 rounded-lg bg-[#080f1f] border border-slate-800/80">
                  <label htmlFor="contract-product" className="text-slate-400 shrink-0">
                    Product Type:
                  </label>
                  <select
                    id="contract-product"
                    value={contractProductType}
                    onChange={(e) => setContractProductType(e.target.value as SmartApiRoutingContract['producttype'])}
                    className="bg-slate-900 border border-slate-700 rounded-md px-2.5 py-1 text-emerald-400 font-bold text-right focus:outline-none focus:border-emerald-500 cursor-pointer"
                  >
                    <option value="INTRADAY">INTRADAY (MIS)</option>
                    <option value="CARRYFORWARD">CARRYFORWARD (NRML)</option>
                    <option value="DELIVERY">DELIVERY (CNC)</option>
                  </select>
                </div>

                <div className="flex items-center justify-between gap-3 p-2 rounded-lg bg-[#080f1f] border border-slate-800/80">
                  <label htmlFor="contract-ordertype" className="text-slate-400 shrink-0">
                    Order Execution:
                  </label>
                  <select
                    id="contract-ordertype"
                    value={contractOrderType}
                    onChange={(e) => setContractOrderType(e.target.value as SmartApiRoutingContract['ordertype'])}
                    className="bg-slate-900 border border-slate-700 rounded-md px-2.5 py-1 text-white font-bold text-right focus:outline-none focus:border-emerald-500 cursor-pointer"
                  >
                    <option value="MARKET">MARKET</option>
                    <option value="LIMIT">LIMIT</option>
                    <option value="STOPLOSS_LIMIT">STOPLOSS_LIMIT</option>
                    <option value="STOPLOSS_MARKET">STOPLOSS_MARKET</option>
                  </select>
                </div>

                <div className="flex items-center justify-between gap-3 p-2 rounded-lg bg-[#080f1f] border border-slate-800/80">
                  <label htmlFor="contract-duration" className="text-slate-400 shrink-0">
                    Duration:
                  </label>
                  <select
                    id="contract-duration"
                    value={contractDuration}
                    onChange={(e) => setContractDuration(e.target.value as SmartApiRoutingContract['duration'])}
                    className="bg-slate-900 border border-slate-700 rounded-md px-2.5 py-1 text-slate-200 font-bold text-right focus:outline-none focus:border-emerald-500 cursor-pointer"
                  >
                    <option value="DAY">DAY</option>
                    <option value="IOC">IOC</option>
                  </select>
                </div>

                <div className="flex items-center justify-between gap-3 p-2 rounded-lg bg-[#080f1f] border border-slate-800/80">
                  <label htmlFor="contract-target" className="text-slate-400 shrink-0">
                    Take-Profit Target (%):
                  </label>
                  <div className="flex items-center gap-1">
                    <span className="text-emerald-400 font-bold">+</span>
                    <input
                      id="contract-target"
                      type="number"
                      step="0.1"
                      min="0.1"
                      max="50"
                      value={targetPct}
                      onChange={(e) => setTargetPct(parseFloat(e.target.value) || 0.5)}
                      className="w-20 bg-slate-900 border border-slate-700 rounded-md px-2 py-1 text-emerald-400 font-bold text-right tabular-nums focus:outline-none focus:border-emerald-500"
                    />
                    <span className="text-emerald-400 font-bold">%</span>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3 p-2 rounded-lg bg-[#080f1f] border border-slate-800/80">
                  <label htmlFor="contract-sl" className="text-slate-400 shrink-0">
                    Stop Loss (%):
                  </label>
                  <div className="flex items-center gap-1">
                    <span className="text-rose-400 font-bold">-</span>
                    <input
                      id="contract-sl"
                      type="number"
                      step="0.1"
                      min="0.1"
                      max="50"
                      value={stopLossPct}
                      onChange={(e) => setStopLossPct(parseFloat(e.target.value) || 0.3)}
                      className="w-20 bg-slate-900 border border-slate-700 rounded-md px-2 py-1 text-rose-400 font-bold text-right tabular-nums focus:outline-none focus:border-rose-500"
                    />
                    <span className="text-rose-400 font-bold">%</span>
                  </div>
                </div>

                <div className="pt-2 flex items-center justify-between gap-2 font-sans">
                  <button
                    type="button"
                    onClick={handleResetRoutingContract}
                    disabled={isSavingContract}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <RotateCcw size={12} />
                    Reset Defaults
                  </button>
                  <button
                    type="submit"
                    disabled={isSavingContract}
                    className="px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition-colors shadow-sm cursor-pointer disabled:opacity-50"
                  >
                    {isSavingContract ? 'Updating...' : 'Apply Contract Values'}
                  </button>
                </div>
              </form>
              </>
              )}
            </div>
            )}
          </div>

          {/* Live Angel Book — Order Book, Trade Book & Broker Positions */}
          <AngelOrderBookPanel
            isConnectedHint={isRealBrokerAuthenticated}
            compact={true}
            onReconciled={onRefreshData}
          />

          {/* Instrument Token Mapping Table (Admin Only) */}
          {isAdminSession && (
          <div className="p-5 rounded-2xl bg-[#0c1426] border border-slate-800">
            <div className={`flex flex-wrap items-center justify-between gap-2 ${isTokenDirMinimized ? '' : 'pb-3 border-b border-slate-800'}`}>
              <h4 className="text-sm font-bold text-white tracking-tight flex items-center gap-2">
                <span>Angel One NSE Instrument Token Directory</span>
                <span className="text-xs font-mono text-slate-400 font-normal">Active F&O Universe (15 Mapped)</span>
              </h4>
              <button
                type="button"
                onClick={() => toggleSectionMin('min_token_dir', setIsTokenDirMinimized)}
                className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[11px] font-semibold transition-colors cursor-pointer"
                title={isTokenDirMinimized ? 'Maximize Instrument Directory' : 'Minimize Instrument Directory'}
              >
                {isTokenDirMinimized ? <Maximize2 size={12} /> : <Minimize2 size={12} />}
                <span>{isTokenDirMinimized ? 'Maximize' : 'Minimize'}</span>
              </button>
            </div>
            {!isTokenDirMinimized && (
            <div className="mt-3 overflow-x-auto max-h-56 overflow-y-auto font-mono text-xs">
              <table className="w-full text-left">
                <thead>
                  <tr className="border-b border-slate-800 text-[11px] text-slate-400 uppercase">
                    <th className="py-2 px-3">Stock Symbol</th>
                    <th className="py-2 px-3">Trading Symbol</th>
                    <th className="py-2 px-3">Angel Token</th>
                    <th className="py-2 px-3">Exchange</th>
                    <th className="py-2 px-3">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60 text-slate-300">
                  {[
                    { s: 'RELIANCE', t: 'RELIANCE-EQ', id: '2885' },
                    { s: 'HDFCBANK', t: 'HDFCBANK-EQ', id: '1333' },
                    { s: 'ICICIBANK', t: 'ICICIBANK-EQ', id: '4963' },
                    { s: 'INFY', t: 'INFY-EQ', id: '1594' },
                    { s: 'TCS', t: 'TCS-EQ', id: '11536' },
                    { s: 'TATAMOTORS', t: 'TMPV-EQ', id: '3456' },
                    { s: 'SBIN', t: 'SBIN-EQ', id: '3045' },
                    { s: 'BAJFINANCE', t: 'BAJFINANCE-EQ', id: '317' },
                    { s: 'BHARTIARTL', t: 'BHARTIARTL-EQ', id: '10604' },
                    { s: 'LT', t: 'LT-EQ', id: '11483' },
                    { s: 'AXISBANK', t: 'AXISBANK-EQ', id: '5900' },
                    { s: 'TRENT', t: 'TRENT-EQ', id: '1964' },
                    { s: 'BEL', t: 'BEL-EQ', id: '383' },
                    { s: 'DIXON', t: 'DIXON-EQ', id: '21690' },
                    { s: 'INDUSINDBK', t: 'INDUSINDBK-EQ', id: '5258' },
                  ].map((item) => (
                    <tr key={item.s} className="hover:bg-slate-800/20">
                      <td className="py-2 px-3 font-bold text-white">{item.s}</td>
                      <td className="py-2 px-3 text-slate-300">{item.t}</td>
                      <td className="py-2 px-3 text-amber-300 font-bold">{item.id}</td>
                      <td className="py-2 px-3 text-slate-400">NSE</td>
                      <td className="py-2 px-3 text-emerald-400">Active Mapped</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            )}
          </div>
          )}
        </div>
      )}
    </div>
  );
};
