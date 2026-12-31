import React, { useState, useMemo } from 'react';
import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  Clock,
  FileText,
  Lock,
  Maximize2,
  Minimize2,
  Minus,
  OctagonAlert,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  TrendingUp,
} from 'lucide-react';
import {
  DailyTradingStatus,
  FOSignal,
  FOTradingDashboardData,
} from '../types/scanner';
import { authFetch, safeJsonResponse } from '../utils/authClient';
import { useSubscriberLanguage } from '../i18n/LanguageContext';
import {
  SubscriberStockCardList,
  SubscriberCardItem,
} from './SubscriberStockCardList';
import { TradingModeBadge } from './TradingModeBadge';

interface FODailyTradingPanelProps {
  foDashboard: FOTradingDashboardData;
  isAdminSession?: boolean;
  onRefreshData: () => void;
}

function getStatusMeta(status: DailyTradingStatus): {
  label: string;
  colorClass: string;
  surfaceClass: string;
  Icon: React.ComponentType<{ size?: number; className?: string }>;
} {
  switch (status) {
    case 'ACTIVE':
      return {
        label: 'ACTIVE',
        colorClass: 'text-emerald-400',
        surfaceClass: 'bg-emerald-500/10 border-emerald-500/35',
        Icon: Activity,
      };
    case 'RECOVERY MODE':
      return {
        label: 'RECOVERY MODE',
        colorClass: 'text-amber-300',
        surfaceClass: 'bg-amber-500/10 border-amber-500/35',
        Icon: AlertTriangle,
      };
    case 'PROFIT LOCKED':
      return {
        label: 'PROFIT LOCKED',
        colorClass: 'text-emerald-300',
        surfaceClass: 'bg-emerald-500/15 border-emerald-500/45',
        Icon: Lock,
      };
    case 'LOSS RECOVERED':
      return {
        label: 'LOSS RECOVERED',
        colorClass: 'text-cyan-300',
        surfaceClass: 'bg-cyan-500/10 border-cyan-500/35',
        Icon: CheckCircle2,
      };
    case 'DAILY LOSS LIMIT':
      return {
        label: 'DAILY LOSS LIMIT',
        colorClass: 'text-rose-400',
        surfaceClass: 'bg-rose-500/10 border-rose-500/40',
        Icon: ShieldAlert,
      };
    case 'SQUARE-OFF':
      return {
        label: 'SQUARE-OFF',
        colorClass: 'text-amber-300',
        surfaceClass: 'bg-amber-500/10 border-amber-500/35',
        Icon: AlertOctagon,
      };
    case 'DAY CLOSED':
      return {
        label: 'DAY CLOSED',
        colorClass: 'text-slate-300',
        surfaceClass: 'bg-slate-800/70 border-slate-700',
        Icon: Clock,
      };
    case 'READY':
    default:
      return {
        label: 'READY',
        colorClass: 'text-cyan-400',
        surfaceClass: 'bg-cyan-500/10 border-cyan-500/35',
        Icon: CheckCircle2,
      };
  }
}

export const FODailyTradingPanel: React.FC<FODailyTradingPanelProps> = ({
  foDashboard,
  isAdminSession = false,
  onRefreshData,
}) => {
  const { t } = useSubscriberLanguage();
  const {
    session,
    config,
    signals,
    top2HighVolumeSignals,
    apiHealth,
    maxActiveTrades = 2,
    openPositions,
    unresolvedAlerts,
  } = foDashboard;

  const [categoryFilter, setCategoryFilter] = useState<'ALL' | 'NIFTY' | 'BANKNIFTY' | 'FO_STOCK' | 'COMMODITY'>('ALL');
  const [signalSideMode, setSignalSideMode] = useState<'BUY' | 'SELL'>('BUY');
  const [executingSignalId, setExecutingSignalId] = useState<string | null>(null);
  const [isAutoExecuting, setIsAutoExecuting] = useState<boolean>(false);
  const [isAutoExecutingTop2, setIsAutoExecutingTop2] = useState<boolean>(false);
  const [isResettingDay, setIsResettingDay] = useState<boolean>(false);
  const [closingTradeId, setClosingTradeId] = useState<string | null>(null);
  const [isSquaringOff, setIsSquaringOff] = useState<boolean>(false);
  const [isVerifyingBroker, setIsVerifyingBroker] = useState<boolean>(false);
  const [actionBanner, setActionBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [signalsViewMode, setSignalsViewMode] = useState<'normal' | 'minimized' | 'maximized'>(() => {
    try {
      return localStorage.getItem('min_qualified_fo_stocks') === '1' ? 'minimized' : 'normal';
    } catch {
      return 'normal';
    }
  });

  React.useEffect(() => {
    try {
      localStorage.setItem('min_qualified_fo_stocks', signalsViewMode === 'minimized' ? '1' : '0');
    } catch {
      // ignore storage errors
    }
  }, [signalsViewMode]);

  React.useEffect(() => {
    if (signalsViewMode !== 'maximized') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSignalsViewMode('normal');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [signalsViewMode]);

  const isSignalsMinimized = signalsViewMode === 'minimized';
  const isSignalsMaximized = signalsViewMode === 'maximized';

  // Admin inline strategy configuration state
  const [showAdminConfig, setShowAdminConfig] = useState<boolean>(false);
  const [cfgRR, setCfgRR] = useState<number>(Math.max(2, config.riskRewardRatio || 2));
  const [cfgFixedLots, setCfgFixedLots] = useState<number>(config.fixedLots);
  const [cfgRiskPerTrade, setCfgRiskPerTrade] = useState<number>(config.riskAmountPerTradeInr || 1500);
  const [cfgSlPct, setCfgSlPct] = useState<number>(config.stopLossPct);
  const [cfgDailyLossLimit, setCfgDailyLossLimit] = useState<number>(config.dailyLossLimitInr);
  const [cfgMaxTrades, setCfgMaxTrades] = useState<number>(config.maxNormalTrades || 2);
  const [cfgMaxOpen, setCfgMaxOpen] = useState<number>(config.maxOpenPositions || 2);
  const [cfgSquareOffTime, setCfgSquareOffTime] = useState<string>(config.squareOffTime);
  const [cfgAutoEnabled, setCfgAutoEnabled] = useState<boolean>(config.isAutoEnabled);
  const [cfgScannerEnabled, setCfgScannerEnabled] = useState<boolean>(config.scannerEnabled !== false);
  const [cfgNoRecovery, setCfgNoRecovery] = useState<boolean>(config.noRecoveryAveraging !== false);
  const [cfgNifty, setCfgNifty] = useState<boolean>(config.instruments.NIFTY);
  const [cfgBankNifty, setCfgBankNifty] = useState<boolean>(config.instruments.BANKNIFTY);
  const [cfgFoStocks, setCfgFoStocks] = useState<boolean>(config.instruments.FO_STOCKS);
  const [cfgCommodity, setCfgCommodity] = useState<boolean>(config.instruments.COMMODITY !== false);
  const [savingConfig, setSavingConfig] = useState<boolean>(false);
  const [confirmInlineEmergencyStop, setConfirmInlineEmergencyStop] = useState<boolean>(false);
  const [emergencyBusy, setEmergencyBusy] = useState<boolean>(false);

  React.useEffect(() => {
    if (showAdminConfig) return;
    setCfgRR(Math.max(2, config.riskRewardRatio || 2));
    setCfgFixedLots(config.fixedLots);
    setCfgRiskPerTrade(config.riskAmountPerTradeInr || 1500);
    setCfgSlPct(config.stopLossPct);
    setCfgDailyLossLimit(config.dailyLossLimitInr);
    setCfgMaxTrades(config.maxNormalTrades || 2);
    setCfgMaxOpen(config.maxOpenPositions || 2);
    setCfgSquareOffTime(config.squareOffTime);
    setCfgAutoEnabled(config.isAutoEnabled);
    setCfgScannerEnabled(config.scannerEnabled !== false);
    setCfgNoRecovery(config.noRecoveryAveraging !== false);
    setCfgNifty(config.instruments.NIFTY);
    setCfgBankNifty(config.instruments.BANKNIFTY);
    setCfgFoStocks(config.instruments.FO_STOCKS);
    setCfgCommodity(config.instruments.COMMODITY !== false);
  }, [showAdminConfig, config]);

  const statusMeta = getStatusMeta(session.status);
  const StatusIcon = statusMeta.Icon;

  const uniqueOpenPositions = useMemo(() => {
    const seen = new Set<string>();
    return (openPositions || []).filter((p) => {
      if (!p?.id || seen.has(p.id)) return false;
      seen.add(p.id);
      return true;
    });
  }, [openPositions]);

  const uniqueAlerts = useMemo(() => {
    const seen = new Set<string>();
    return (unresolvedAlerts || []).filter((a) => {
      if (!a?.id || seen.has(a.id)) return false;
      seen.add(a.id);
      return true;
    });
  }, [unresolvedAlerts]);

  const filteredSignals = useMemo(() => {
    const seen = new Set<string>();
    return (signals || []).filter((s) => {
      if (!s?.signalId || seen.has(s.signalId)) return false;
      seen.add(s.signalId);
      return categoryFilter === 'ALL' ? true : s.category === categoryFilter;
    });
  }, [signals, categoryFilter]);

  const handleExecuteSignal = async (signal: FOSignal, overrideSide?: 'BUY' | 'SELL') => {
    const chosenSide = overrideSide || signalSideMode || signal.tradeSide;
    const execSignalId =
      chosenSide === 'SELL' ? `${signal.signalId}-SELL` : signal.signalId;
    setExecutingSignalId(signal.signalId);
    setActionBanner(null);
    try {
      const res = await authFetch('/api/fo/execute-signal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          signalId: execSignalId,
          symbol: signal.symbol,
          name: signal.name,
          optionType: signal.optionType,
          tradeSide: chosenSide,
          strikePrice: signal.strikePrice,
          optionSymbol: signal.optionSymbol,
          lotSize: signal.lotSize,
          underlyingSpot: signal.underlyingSpot,
          entryPrice: signal.entryPrice,
          isValidSignal: signal.isValidSignal,
          lots: config.fixedLots,
        }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        setActionBanner({ type: 'error', text: json?.error || 'Order blocked by risk rules.' });
        return;
      }
      const tr = json.trade;
      const execSym = tr?.optionSymbol || signal.optionSymbol;
      const execPrice = Number(tr?.entryPrice || signal.entryPrice || 0);
      const execQty = Number(tr?.quantity || signal.quantity || 0);
      const orderIdSuffix = tr?.brokerOrderId ? ` · Angel Order ID ${tr.brokerOrderId}` : '';
      setActionBanner({
        type: 'success',
        text: `Order Placed: ${chosenSide} ${execSym} @ ₹${execPrice.toFixed(2)} (${execQty} qty · 1:${config.riskRewardRatio} R:R${orderIdSuffix}).`,
      });
      onRefreshData();
    } catch (err: any) {
      setActionBanner({ type: 'error', text: err?.message || 'Unable to execute signal.' });
    } finally {
      setExecutingSignalId(null);
    }
  };

  const handleAutoExecuteNext = async () => {
    setIsAutoExecuting(true);
    setActionBanner(null);
    try {
      const res = await authFetch('/api/fo/auto-execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tradeSide: signalSideMode,
          category: categoryFilter === 'ALL' ? undefined : categoryFilter,
        }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        setActionBanner({ type: 'error', text: json?.error || 'Auto-execution blocked by risk rules.' });
        return;
      }
      const tr = json.trade;
      setActionBanner({
        type: 'success',
        text: `Auto-Executed Trade #${json.session?.totalTrades || 1}: INTRADAY ${tr?.tradeType} ${tr?.optionSymbol} @ ₹${Number(tr?.entryPrice || 0).toFixed(2)} (1:${config.riskRewardRatio} R:R). Monitoring Target/SL.`,
      });
      onRefreshData();
    } catch (err: any) {
      setActionBanner({ type: 'error', text: err?.message || 'Unable to auto-execute signal.' });
    } finally {
      setIsAutoExecuting(false);
    }
  };

  const handleAutoExecuteTop2HighVolume = async () => {
    setIsAutoExecutingTop2(true);
    setActionBanner(null);
    try {
      const res = await authFetch('/api/fo/auto-execute-top2', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tradeSide: signalSideMode }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        setActionBanner({
          type: 'error',
          text: json?.error || 'Top-2 High-Volume auto-execution blocked by safety controls.',
        });
        return;
      }
      const executed = Array.isArray(json.executedTrades) ? json.executedTrades : [];
      const skipped = Array.isArray(json.skippedReasons) ? json.skippedReasons : [];
      setActionBanner({
        type: executed.length > 0 ? 'success' : 'error',
        text:
          executed.length > 0
            ? `Auto-Executed ${executed.length} Top High-Volume trade(s): ${executed
                .map((tr: any) => `${tr.tradeType} ${tr.optionSymbol || tr.symbol} @ ₹${Number(tr.entryPrice || 0).toFixed(2)}`)
                .join(' · ')}.${skipped.length > 0 ? ` (${skipped.join('; ')})` : ''}`
            : skipped.join('; ') || 'No additional Top-2 high-volume trades executed.',
      });
      onRefreshData();
    } catch (err: any) {
      setActionBanner({ type: 'error', text: err?.message || 'Top-2 auto-execution failed.' });
    } finally {
      setIsAutoExecutingTop2(false);
    }
  };

  const handleResetNextDay = async () => {
    setIsResettingDay(true);
    setActionBanner(null);
    try {
      const res = await authFetch('/api/fo/reset-next-day', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        setActionBanner({ type: 'error', text: json?.error || 'Failed to reset rules for next trading day.' });
        return;
      }
      setActionBanner({
        type: 'success',
        text: 'Trading rules reset for next trading day (Status: READY · 2 Normal Trades Available · 0 Overnight Positions).',
      });
      onRefreshData();
    } catch (err: any) {
      setActionBanner({ type: 'error', text: err?.message || 'Next-day rule reset failed.' });
    } finally {
      setIsResettingDay(false);
    }
  };

  const handleClosePosition = async (
    tradeId: string,
    outcomeStatus?: 'TARGET_HIT' | 'SL_HIT' | 'MANUAL_EXIT',
    explicitExitPrice?: number
  ) => {
    setClosingTradeId(tradeId);
    setActionBanner(null);
    try {
      const res = await authFetch('/api/fo/close-position', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tradeId,
          status: outcomeStatus,
          exitPrice: typeof explicitExitPrice === 'number' ? explicitExitPrice : undefined,
        }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        setActionBanner({ type: 'error', text: json?.error || 'Failed to exit position.' });
        return;
      }
      setActionBanner({
        type: 'success',
        text: `Position closed (${json.trade?.tradeStatus?.replace(/_/g, ' ') || 'CLOSED'}). Session status: ${json.session?.status}.`,
      });
      onRefreshData();
    } catch (err: any) {
      setActionBanner({ type: 'error', text: err?.message || 'Unable to exit position.' });
    } finally {
      setClosingTradeId(null);
    }
  };

  const handleSquareOffAll = async () => {
    setIsSquaringOff(true);
    setActionBanner(null);
    try {
      const res = await authFetch('/api/fo/square-off', { method: 'POST' });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        setActionBanner({ type: 'error', text: json?.error || 'Square-off failed.' });
        return;
      }
      const rem = json.verification?.remainingCount || 0;
      setActionBanner({
        type: rem === 0 ? 'success' : 'error',
        text:
          rem === 0
            ? `Intraday square-off completed & verified (0 broker positions open).`
            : `Warning: ${rem} open position(s) still detected on broker. Admin alerted.`,
      });
      onRefreshData();
    } catch (err: any) {
      setActionBanner({ type: 'error', text: err?.message || 'Square-off request failed.' });
    } finally {
      setIsSquaringOff(false);
    }
  };

  const handleVerifyBroker = async () => {
    setIsVerifyingBroker(true);
    setActionBanner(null);
    try {
      const res = await authFetch('/api/fo/verify-squareoff', { method: 'POST' });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        setActionBanner({ type: 'error', text: json?.error || 'Broker verification failed.' });
        return;
      }
      const rem = json.verification?.remainingCount || 0;
      setActionBanner({
        type: rem === 0 ? 'success' : 'error',
        text:
          rem === 0
            ? 'Broker Verification Passed: 0 carry-forward or open intraday positions.'
            : `Broker Alert Raised: ${rem} open position(s) remain unclosed.`,
      });
      onRefreshData();
    } catch (err: any) {
      setActionBanner({ type: 'error', text: err?.message || 'Verification failed.' });
    } finally {
      setIsVerifyingBroker(false);
    }
  };

  const handleSaveAdminConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingConfig(true);
    setActionBanner(null);
    const enforcedRR = Math.max(2, Number(cfgRR) || 2);
    try {
      const res = await authFetch('/api/admin/fo/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          isAutoEnabled: cfgAutoEnabled,
          scannerEnabled: cfgScannerEnabled,
          instruments: {
            NIFTY: cfgNifty,
            BANKNIFTY: cfgBankNifty,
            FO_STOCKS: cfgFoStocks,
            COMMODITY: cfgCommodity,
          },
          riskRewardRatio: enforcedRR,
          fixedLots: cfgFixedLots,
          riskAmountPerTradeInr: cfgRiskPerTrade,
          stopLossPct: cfgSlPct,
          targetPct: Number((cfgSlPct * enforcedRR).toFixed(2)),
          dailyLossLimitInr: cfgDailyLossLimit,
          maxNormalTrades: cfgMaxTrades,
          maxRecoveryTrades: cfgNoRecovery ? 0 : 2,
          maxOpenPositions: cfgMaxOpen,
          noRecoveryAveraging: cfgNoRecovery,
          squareOffTime: cfgSquareOffTime,
        }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        setActionBanner({ type: 'error', text: json?.error || 'Failed to update F&O settings.' });
        return;
      }
      setActionBanner({
        type: 'success',
        text: `Strategy updated: Auto ${cfgAutoEnabled ? 'ON' : 'OFF'} · Scanner ${cfgScannerEnabled ? 'ON' : 'OFF'} · Risk ₹${cfgRiskPerTrade.toLocaleString('en-IN')}/trade · Max ${cfgMaxTrades} trades/day · 1:${enforcedRR} R:R.`,
      });
      setShowAdminConfig(false);
      onRefreshData();
    } catch (err: any) {
      setActionBanner({ type: 'error', text: err?.message || 'Error saving F&O config.' });
    } finally {
      setSavingConfig(false);
    }
  };

  const handleEmergencyStopInline = async () => {
    setEmergencyBusy(true);
    setActionBanner(null);
    try {
      const res = await authFetch('/api/admin/fo/emergency-stop', { method: 'POST' });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        setActionBanner({ type: 'error', text: json?.error || 'Emergency stop failed.' });
        return;
      }
      setConfirmInlineEmergencyStop(false);
      setActionBanner({
        type: 'success',
        text: `EMERGENCY STOP ALL TRADING activated. Auto Trading & Scanner halted; squared off ${json.result?.closedPositionsCount ?? 0} open position(s).`,
      });
      onRefreshData();
    } catch (err: any) {
      setActionBanner({ type: 'error', text: err?.message || 'Emergency stop request failed.' });
    } finally {
      setEmergencyBusy(false);
    }
  };

  const handleClearEmergencyStopInline = async () => {
    setEmergencyBusy(true);
    setActionBanner(null);
    try {
      const res = await authFetch('/api/admin/fo/resume-after-stop', { method: 'POST' });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        setActionBanner({ type: 'error', text: json?.error || 'Failed to clear Emergency Stop.' });
        return;
      }
      setActionBanner({
        type: 'success',
        text: 'Emergency Stop cleared. Re-enable Auto Trading in Admin Controls when ready.',
      });
      onRefreshData();
    } catch (err: any) {
      setActionBanner({ type: 'error', text: err?.message || 'Unable to clear Emergency Stop.' });
    } finally {
      setEmergencyBusy(false);
    }
  };

  const isProfitableLive = session.liveNetPnl >= 0;
  const isEmergencyStop = Boolean(config.emergencyStopActive);
  const isScannerOff = config.scannerEnabled === false;
  const uniqueTodayTrades = useMemo(() => {
    const seen = new Set<string>();
    return (foDashboard.todayTrades || []).filter((tr) => {
      if (!tr?.id || seen.has(tr.id)) return false;
      seen.add(tr.id);
      return true;
    });
  }, [foDashboard.todayTrades]);

  return (
    <section className="bg-[#0c1426] border border-slate-800/80 rounded-2xl overflow-hidden">
      {/* Header Strip */}
      <div className="px-5 py-4 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md border text-xs font-mono font-bold ${statusMeta.surfaceClass} ${statusMeta.colorClass}`}
            >
              <StatusIcon size={13} />
              <span>{statusMeta.label}</span>
            </span>
            <TradingModeBadge mode={config.executionMode} compact />
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md border text-[11px] font-mono font-bold ${
                foDashboard.autoTradingDiagnostic?.isConfirmedAutoTradingActive
                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                  : config.executionMode === 'PAPER_TRADING'
                  ? 'bg-slate-800/80 border-slate-700 text-slate-300'
                  : 'bg-rose-500/15 border-rose-500/40 text-rose-300'
              }`}
            >
              <ShieldCheck size={12} />
              <span>
                {foDashboard.autoTradingDiagnostic?.isConfirmedAutoTradingActive
                  ? 'AUTO TRADING ACTIVE'
                  : foDashboard.autoTradingDiagnostic?.verdict ||
                    (config.executionMode === 'PAPER_TRADING'
                      ? 'PAPER TRADING MODE'
                      : 'BROKER NOT AUTHENTICATED')}
              </span>
            </span>
          </div>
          <p className="text-xs text-slate-400">
            {isAdminSession
              ? `${t.fo.subheading} · R:R 1:${config.riskRewardRatio} · ${config.fixedLots} Fixed Lot(s) · NSE Square-Off ${config.squareOffTime} IST · MCX Commodity 17:00–21:15 IST`
              : `Intraday Auto-Trade Session · NSE Square-Off ${config.squareOffTime} IST · MCX Commodity 5:00 PM–9:15 PM IST`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleAutoExecuteTop2HighVolume}
            title={
              !isAdminSession && foDashboard.autoTradingDiagnostic?.effectiveAutoEnabled === false
                ? 'AUTO-TRADING OFF (Admin Controlled) — Auto-trading is managed by Admin only.'
                : undefined
            }
            disabled={
              isAutoExecutingTop2 ||
              session.tradingLocked ||
              (!isAdminSession &&
                foDashboard.autoTradingDiagnostic?.effectiveAutoEnabled === false) ||
              uniqueOpenPositions.length >= maxActiveTrades ||
              apiHealth?.status === 'DISCONNECTED'
            }
            className="min-h-[36px] px-3.5 py-1.5 rounded-lg bg-cyan-400 hover:bg-cyan-300 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
          >
            {isAutoExecutingTop2 ? <RefreshCw size={13} className="animate-spin" /> : <TrendingUp size={13} />}
            <span>
              {isAutoExecutingTop2
                ? 'Executing Top 2...'
                : isAdminSession
                ? `Auto-Execute Top 2 High-Volume (${uniqueOpenPositions.length}/${maxActiveTrades})`
                : `Auto-Execute Top 2 (${uniqueOpenPositions.length}/${maxActiveTrades})`}
            </span>
          </button>
          <button
            type="button"
            onClick={handleAutoExecuteNext}
            title={
              !isAdminSession && foDashboard.autoTradingDiagnostic?.effectiveAutoEnabled === false
                ? 'AUTO-TRADING OFF (Admin Controlled) — Auto-trading is managed by Admin only.'
                : undefined
            }
            disabled={
              isAutoExecuting ||
              session.tradingLocked ||
              (!isAdminSession &&
                foDashboard.autoTradingDiagnostic?.effectiveAutoEnabled === false) ||
              session.remainingTrades <= 0 ||
              uniqueOpenPositions.length >= maxActiveTrades ||
              apiHealth?.status === 'DISCONNECTED'
            }
            className="min-h-[36px] px-3.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
          >
            {isAutoExecuting ? <RefreshCw size={13} className="animate-spin" /> : <Play size={13} />}
            <span>
              {isAutoExecuting
                ? 'Executing...'
                : session.recoveryModeActive
                ? `Auto-Execute Recovery #${session.recoveryTradesUsed + 1}`
                : isAdminSession
                ? `Auto-Execute Trade #${session.totalTrades + 1} (1:${config.riskRewardRatio})`
                : `Auto-Execute Trade #${session.totalTrades + 1}`}
            </span>
          </button>
          {isAdminSession && (
            <button
              type="button"
              onClick={() => setShowAdminConfig((v) => !v)}
              className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[#080f1f] hover:bg-slate-800 border border-slate-700 text-xs font-semibold text-slate-200 inline-flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <Sliders size={13} className="text-cyan-400" />
              <span>{showAdminConfig ? 'Close Config' : 'Configure Strategy'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleVerifyBroker}
            disabled={isVerifyingBroker}
            className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[#080f1f] hover:bg-slate-800 border border-slate-700 text-xs font-semibold text-slate-200 inline-flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-60"
          >
            <ShieldCheck size={13} className="text-emerald-400" />
            <span>{isVerifyingBroker ? 'Verifying...' : 'Verify Broker'}</span>
          </button>
          <button
            type="button"
            onClick={handleSquareOffAll}
            disabled={isSquaringOff}
            className="min-h-[36px] px-3.5 py-1.5 rounded-lg bg-rose-950/60 hover:bg-rose-900/70 border border-rose-500/40 text-xs font-semibold text-rose-200 inline-flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-60"
          >
            <AlertOctagon size={13} className="text-rose-400" />
            <span>{isSquaringOff ? 'Squaring Off...' : t.fo.squareOffAll}</span>
          </button>
          {(session.tradingLocked || session.totalTrades > 0) && (
            <button
              type="button"
              onClick={handleResetNextDay}
              disabled={isResettingDay}
              className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[#080f1f] hover:bg-slate-800 border border-cyan-500/40 text-xs font-semibold text-cyan-300 inline-flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-60"
              title="Reset trading rules for the next trading day"
            >
              <RefreshCw size={13} className={isResettingDay ? 'animate-spin' : ''} />
              <span>{isResettingDay ? 'Resetting...' : 'Next-Day Reset'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Profit Bull 11-Step F&O Automated Trading Rule Engine Flow (Admin Only) */}
      {isAdminSession && (
        <div className="px-5 py-3 bg-[#060b16] border-b border-slate-800/80 grid grid-cols-1 md:grid-cols-4 gap-2.5 text-[11px] font-mono">
          <div className="p-2.5 rounded-lg bg-[#0c1426] border border-slate-800/90 flex items-start justify-between gap-2">
            <div>
              <div className="text-cyan-400 font-bold">1–2. Signals &amp; Trade #1</div>
              <div className="text-slate-400 font-sans mt-0.5">
                CE/PE BUY/SELL 1:{config.riskRewardRatio} R:R · Monitor Target &amp; SL
              </div>
            </div>
            <span className="text-slate-300 font-bold">
              {session.totalTrades === 0 ? 'READY' : `T1: ${session.firstTradeOutcome || 'OPEN'}`}
            </span>
          </div>

          <div
            className={`p-2.5 rounded-lg border flex items-start justify-between gap-2 ${
              session.status === 'PROFIT LOCKED' || session.firstTradeOutcome === 'TARGET_HIT'
                ? 'bg-emerald-950/25 border-emerald-500/40'
                : 'bg-[#0c1426] border-slate-800/90'
            }`}
          >
            <div>
              <div className="text-emerald-400 font-bold">3–4. Target Path (Scenario A)</div>
              <div className="text-slate-400 font-sans mt-0.5">
                T1 Target → Allow T2 · Both Target → Square Off &amp; Stop
              </div>
            </div>
            <span className="text-emerald-300 font-bold">{session.targetHits}/{config.maxNormalTrades} TGT</span>
          </div>

          <div
            className={`p-2.5 rounded-lg border flex items-start justify-between gap-2 ${
              session.recoveryModeActive || session.status === 'LOSS RECOVERED'
                ? 'bg-amber-950/25 border-amber-500/40'
                : 'bg-[#0c1426] border-slate-800/90'
            }`}
          >
            <div>
              <div className="text-amber-300 font-bold">5–7. Recovery Mode (Scenario B)</div>
              <div className="text-slate-400 font-sans mt-0.5">
                T1 SL → Max 2 Recovery Trades · Net Profit ≥ 0 Locks
              </div>
            </div>
            <span className="text-amber-200 font-bold">
              {session.status === 'LOSS RECOVERED'
                ? 'RECOVERED'
                : session.recoveryModeActive
                ? `${session.recoveryTradesUsed}/${session.maxRecoveryTrades} REC`
                : 'STANDBY'}
            </span>
          </div>

          <div className="p-2.5 rounded-lg bg-[#0c1426] border border-slate-800/90 flex items-start justify-between gap-2">
            <div>
              <div className="text-slate-200 font-bold">8–11. 3:15 PM &amp; Broker Guard</div>
              <div className="text-slate-400 font-sans mt-0.5">
                Auto Square-Off {config.squareOffTime} · API Verify · No Overnight · Next-Day Reset
              </div>
            </div>
            <span className={session.squareOffVerified ? 'text-emerald-400 font-bold' : 'text-cyan-300 font-bold'}>
              {session.squareOffVerified ? 'VERIFIED' : 'INTRADAY'}
            </span>
          </div>
        </div>
      )}

      {/* Emergency Stop / Scanner OFF Alert Banner */}
      {isEmergencyStop && (
        <div className="px-5 py-3 bg-rose-950/75 border-b border-rose-500 flex flex-wrap items-center justify-between gap-2 text-xs text-rose-100">
          <div className="flex items-center gap-2">
            <OctagonAlert size={16} className="text-rose-400 shrink-0" />
            <span>
              <strong className="text-white uppercase">Emergency STOP ALL TRADING Active:</strong> All automatic order placement and scanning are halted across the platform.
            </span>
          </div>
          {isAdminSession && (
            <button
              type="button"
              onClick={handleClearEmergencyStopInline}
              disabled={emergencyBusy}
              className="px-3 py-1 rounded-lg bg-white hover:bg-slate-200 text-slate-950 text-[11px] font-bold whitespace-nowrap cursor-pointer disabled:opacity-50"
            >
              {emergencyBusy ? 'Clearing...' : 'Clear Emergency Stop'}
            </button>
          )}
        </div>
      )}

      {!isEmergencyStop && isScannerOff && (
        <div className="px-5 py-2.5 bg-amber-950/45 border-b border-amber-500/40 flex items-center gap-2 text-xs text-amber-200">
          <AlertTriangle size={14} className="text-amber-400 shrink-0" />
          <span>
            <strong className="text-white">F&amp;O Scanner OFF:</strong> New option qualification and automatic entries are paused by Admin.
          </span>
        </div>
      )}

      {/* Live Market API Failure / Protection Alert Banner */}
      {apiHealth && apiHealth.status !== 'CONNECTED' && (
        <div className="px-5 py-3 bg-rose-950/60 border-b border-rose-500/45 flex flex-wrap items-center justify-between gap-2 text-xs text-rose-100">
          <div className="flex items-center gap-2">
            <ShieldAlert size={15} className="text-rose-400 shrink-0" />
            <span>
              <strong className="text-white">Live Market API {apiHealth.status}:</strong>{' '}
              {apiHealth.reason || 'New trade entries are automatically paused. Existing positions are protected via broker-level stop-loss controls.'}
            </span>
          </div>
          <span className="font-mono text-rose-300">
            Protective SL Orders: {apiHealth.protectiveOrdersActive}
          </span>
        </div>
      )}

      {/* Unresolved Broker Alerts Banner */}
      {uniqueAlerts.length > 0 && (
        <div className="px-5 py-3 bg-rose-950/50 border-b border-rose-500/40 space-y-1.5">
          {uniqueAlerts.map((alert) => (
            <div key={alert.id} className="flex items-start gap-2.5 text-xs text-rose-200">
              <ShieldAlert size={15} className="text-rose-400 shrink-0 mt-0.5" />
              <div>
                <span className="font-bold text-white">{alert.symbol} ({alert.remainingQty} qty): </span>
                <span>{alert.message}</span>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Live API Top-2 High-Volume Qualifying Trades Strip */}
      {top2HighVolumeSignals && top2HighVolumeSignals.length > 0 && (
        <div className="px-5 py-4 bg-[#080f1f] border-b border-slate-800/80 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2">
              <TrendingUp size={15} className="text-cyan-400" />
              <span className="font-bold text-white uppercase tracking-wider">
                {isAdminSession
                  ? 'Top 2 API High-Volume Qualifying F&O Trades'
                  : 'Top 2 Qualified F&O Stocks'}
              </span>
              <span className="font-mono text-[11px] text-slate-400">
                · Max {maxActiveTrades} Active ({uniqueOpenPositions.length}/{maxActiveTrades} Open)
              </span>
            </div>
            {isAdminSession && (
              <div className="font-mono text-[11px] text-emerald-400">
                API {apiHealth?.status || 'CONNECTED'} · Liquidity &amp; Spread Validated
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-slate-800/80 rounded-xl border border-slate-800/80 bg-[#060b16]">
            {top2HighVolumeSignals.slice(0, 2).map((sig, idx) => {
              const isCall = sig.optionType === 'CE';
              const activeStopLoss =
                signalSideMode === 'SELL'
                  ? sig.sellStopLossPrice ?? Number((sig.entryPrice * (1 + config.stopLossPct / 100)).toFixed(2))
                  : sig.stopLossPrice;
              const activeTarget =
                signalSideMode === 'SELL'
                  ? sig.sellTargetPrice ??
                    Number(
                      Math.max(
                        0.05,
                        sig.entryPrice * (1 - (config.stopLossPct * config.riskRewardRatio) / 100)
                      ).toFixed(2)
                    )
                  : sig.targetPrice;
              const canExec =
                sig.isValidSignal &&
                !session.tradingLocked &&
                uniqueOpenPositions.length < maxActiveTrades &&
                apiHealth?.status !== 'DISCONNECTED';

              return (
                <div key={`top2-${sig.signalId}`} className="p-3.5 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2 font-mono">
                        <span className="text-cyan-400 font-bold text-xs">#{sig.volumeRank || idx + 1}</span>
                        <span className="text-sm font-bold text-white">{sig.optionSymbol}</span>
                        <span className={`text-xs font-bold ${isCall ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {signalSideMode} {sig.optionType}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        {isAdminSession
                          ? `${sig.category === 'FO_STOCK' ? 'Stock F&O' : sig.category === 'COMMODITY' ? 'MCX Commodity F&O' : sig.category} · ${sig.symbol}${sig.commodityUnit ? ` (${sig.commodityUnit})` : ''} · Liquidity ${sig.liquidityScore ?? 90}/100`
                          : `${sig.category === 'FO_STOCK' ? 'Stock F&O' : sig.category === 'COMMODITY' ? 'MCX Commodity F&O' : sig.category} · ${sig.symbol}`}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleExecuteSignal(sig, signalSideMode)}
                      disabled={!canExec || executingSignalId === sig.signalId}
                      className={`min-h-[30px] px-3 py-1 rounded-lg text-xs font-bold inline-flex items-center gap-1 cursor-pointer transition-colors disabled:opacity-45 disabled:cursor-not-allowed ${
                        canExec
                          ? isCall
                            ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'
                            : 'bg-rose-500 hover:bg-rose-400 text-white'
                          : 'bg-slate-800 text-slate-400 border border-slate-700'
                      }`}
                    >
                      <Play size={11} />
                      <span>Execute</span>
                    </button>
                  </div>

                  {isAdminSession ? (
                    <div className="grid grid-cols-3 gap-2 text-[11px] font-mono tabular-nums pt-1 border-t border-slate-800/70">
                      <div>
                        <span className="text-slate-500 block">Entry / Target / SL</span>
                        <span className="text-white">₹{sig.entryPrice.toFixed(1)}</span>{' '}
                        <span className="text-emerald-400">/ ₹{activeTarget.toFixed(1)}</span>{' '}
                        <span className="text-rose-400">/ ₹{activeStopLoss.toFixed(1)}</span>
                      </div>
                      <div>
                        <span className="text-slate-500 block">Opt Vol / OI</span>
                        <span className="text-slate-200">
                          {((sig.optionVolume || sig.volume || 0) / 1000).toFixed(0)}K / {((sig.openInterest || 0) / 1000).toFixed(0)}K
                        </span>
                      </div>
                      <div className="text-right">
                        <span className="text-slate-500 block">Spread / Trend</span>
                        <span className="text-cyan-300">
                          {(sig.bidAskSpreadPct ?? 0.25).toFixed(2)}% · {sig.trendConfirmed ? 'Confirmed' : 'Watch'}
                        </span>
                      </div>
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-2 text-[11px] font-mono tabular-nums pt-1 border-t border-slate-800/70">
                      <div>
                        <span className="text-slate-500 block">Entry / Target / SL</span>
                        <span className="text-white">₹{sig.entryPrice.toFixed(1)}</span>{' '}
                        <span className="text-emerald-400">/ ₹{activeTarget.toFixed(1)}</span>{' '}
                        <span className="text-rose-400">/ ₹{activeStopLoss.toFixed(1)}</span>
                      </div>
                      <div className="text-right">
                        <span className="text-slate-500 block">Lot / Qty</span>
                        <span className="text-slate-200">
                          {sig.fixedLots}L ({sig.quantity} Qty)
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Lock Reason / Feedback Banner */}
      {(session.lockReason || actionBanner) && (
        <div
          className={`px-5 py-2.5 border-b text-xs flex items-center gap-2 ${
            actionBanner
              ? actionBanner.type === 'success'
                ? 'bg-emerald-950/35 border-emerald-500/35 text-emerald-200'
                : 'bg-rose-950/40 border-rose-500/35 text-rose-200'
              : session.status === 'RECOVERY MODE'
              ? 'bg-amber-950/35 border-amber-500/35 text-amber-200'
              : 'bg-[#080f1f] border-slate-800 text-slate-300'
          }`}
        >
          <ShieldCheck size={14} className="shrink-0" />
          <span>{actionBanner ? actionBanner.text : session.lockReason}</span>
        </div>
      )}

      {/* Inline Admin Strategy Config Form */}
      {isAdminSession && showAdminConfig && (
        <form
          onSubmit={handleSaveAdminConfig}
          className="p-5 bg-[#080f1f] border-b border-slate-800/80 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-cyan-300">
              Admin Global F&amp;O Auto-Trading &amp; Risk Controls
            </h3>
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <label className="inline-flex items-center gap-1.5 text-emerald-300 font-semibold cursor-pointer">
                <input
                  type="checkbox"
                  checked={cfgAutoEnabled}
                  onChange={(e) => setCfgAutoEnabled(e.target.checked)}
                />
                <span>Auto Trading ON</span>
              </label>
              <label className="inline-flex items-center gap-1.5 text-cyan-300 font-semibold cursor-pointer">
                <input
                  type="checkbox"
                  checked={cfgScannerEnabled}
                  onChange={(e) => setCfgScannerEnabled(e.target.checked)}
                />
                <span>Scanner ON</span>
              </label>
              <label className="inline-flex items-center gap-1.5 text-amber-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={cfgNoRecovery}
                  onChange={(e) => setCfgNoRecovery(e.target.checked)}
                />
                <span>No Averaging/Recovery</span>
              </label>
              <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
                <input type="checkbox" checked={cfgNifty} onChange={(e) => setCfgNifty(e.target.checked)} />
                <span>NIFTY</span>
              </label>
              <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
                <input type="checkbox" checked={cfgBankNifty} onChange={(e) => setCfgBankNifty(e.target.checked)} />
                <span>BANK NIFTY</span>
              </label>
              <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
                <input type="checkbox" checked={cfgFoStocks} onChange={(e) => setCfgFoStocks(e.target.checked)} />
                <span>F&amp;O Stocks</span>
              </label>
              <label className="inline-flex items-center gap-1.5 text-amber-300 cursor-pointer">
                <input type="checkbox" checked={cfgCommodity} onChange={(e) => setCfgCommodity(e.target.checked)} />
                <span>MCX Commodity (17:00–21:15)</span>
              </label>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3 text-xs">
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Risk / Trade (₹)</label>
              <input
                type="number"
                step="250"
                min="250"
                value={cfgRiskPerTrade}
                onChange={(e) => setCfgRiskPerTrade(Math.max(250, Number(e.target.value) || 1500))}
                className="w-full h-9 px-2.5 rounded-lg bg-[#060b16] border border-slate-700 font-mono text-white"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Max Daily Loss (₹)</label>
              <input
                type="number"
                step="500"
                min="500"
                value={cfgDailyLossLimit}
                onChange={(e) => setCfgDailyLossLimit(Math.max(500, Number(e.target.value) || 5000))}
                className="w-full h-9 px-2.5 rounded-lg bg-[#060b16] border border-slate-700 font-mono text-white"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Max Trades/Day</label>
              <input
                type="number"
                min="1"
                max="100"
                value={cfgMaxTrades}
                onChange={(e) => setCfgMaxTrades(Math.max(1, Math.min(100, Number(e.target.value) || 2)))}
                className="w-full h-9 px-2.5 rounded-lg bg-[#060b16] border border-slate-700 font-mono text-white"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Max Open Pos</label>
              <input
                type="number"
                min="1"
                max="5"
                value={cfgMaxOpen}
                onChange={(e) => setCfgMaxOpen(Math.max(1, Math.min(5, Number(e.target.value) || 2)))}
                className="w-full h-9 px-2.5 rounded-lg bg-[#060b16] border border-slate-700 font-mono text-white"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">SL %</label>
              <input
                type="number"
                step="1"
                min="2"
                max="60"
                value={cfgSlPct}
                onChange={(e) => setCfgSlPct(Math.max(2, Number(e.target.value) || 15))}
                className="w-full h-9 px-2.5 rounded-lg bg-[#060b16] border border-slate-700 font-mono text-white"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">R:R (Min 1:2)</label>
              <input
                type="number"
                step="0.5"
                min="2"
                max="10"
                value={cfgRR}
                onChange={(e) => setCfgRR(Math.max(2, Number(e.target.value) || 2))}
                className="w-full h-9 px-2.5 rounded-lg bg-[#060b16] border border-slate-700 font-mono text-white"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Square-Off (IST)</label>
              <input
                type="time"
                value={cfgSquareOffTime}
                onChange={(e) => setCfgSquareOffTime(e.target.value || '15:15')}
                className="w-full h-9 px-2.5 rounded-lg bg-[#060b16] border border-slate-700 font-mono text-white"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <span className="text-[11px] font-mono text-slate-400">
              Target Auto-Set: +{(cfgSlPct * Math.max(2, cfgRR)).toFixed(1)}% · Risk-Sized Qty (Base Cap {cfgFixedLots}L)
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {!confirmInlineEmergencyStop ? (
                <button
                  type="button"
                  onClick={() => setConfirmInlineEmergencyStop(true)}
                  disabled={emergencyBusy}
                  className="h-9 px-3 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
                >
                  <OctagonAlert size={13} />
                  <span>EMERGENCY STOP ALL</span>
                </button>
              ) : (
                <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-rose-950/90 border border-rose-500 text-xs">
                  <span className="text-rose-100 font-semibold">Confirm STOP ALL?</span>
                  <button
                    type="button"
                    onClick={handleEmergencyStopInline}
                    disabled={emergencyBusy}
                    className="px-2 py-0.5 rounded bg-rose-500 hover:bg-rose-400 text-white font-bold cursor-pointer"
                  >
                    {emergencyBusy ? '...' : 'Confirm'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmInlineEmergencyStop(false)}
                    className="px-2 py-0.5 rounded bg-slate-800 text-slate-200 cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              )}
              <button
                type="submit"
                disabled={savingConfig}
                className="h-9 px-4 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold whitespace-nowrap cursor-pointer disabled:opacity-60"
              >
                {savingConfig ? 'Saving...' : 'Apply F&O Rules'}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* 8-Metric Daily Risk & Performance Bar (Section 8 Subscriber KPIs) */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 divide-y sm:divide-y-0 sm:divide-x divide-slate-800/80 bg-[#080f1f] border-b border-slate-800/80 font-mono">
        <div className="p-3.5">
          <div className="text-[11px] text-slate-400 font-sans">Daily Trade Count</div>
          <div className="mt-1 text-base font-bold text-white tabular-nums">
            {session.totalTrades} / {config.maxNormalTrades}
          </div>
          <div className="text-[10px] text-slate-500 font-sans">
            {uniqueOpenPositions.length}/{maxActiveTrades} open
          </div>
        </div>

        <div className="p-3.5">
          <div className="text-[11px] text-slate-400 font-sans">Live P&amp;L</div>
          <div
            className={`mt-1 text-base font-bold tabular-nums ${
              session.unrealizedNetPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
            }`}
          >
            {session.unrealizedNetPnl >= 0 ? '+' : ''}₹{session.unrealizedNetPnl.toFixed(2)}
          </div>
          <div className="text-[10px] text-slate-500 font-sans">Open positions</div>
        </div>

        <div className="p-3.5">
          <div className="text-[11px] text-slate-400 font-sans">Realized P&amp;L</div>
          <div
            className={`mt-1 text-base font-bold tabular-nums ${
              session.realizedNetPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
            }`}
          >
            {session.realizedNetPnl >= 0 ? '+' : ''}₹{session.realizedNetPnl.toFixed(2)}
          </div>
          <div className="text-[10px] text-slate-500 font-sans">
            {session.targetHits} Tgt · {session.slHits} SL
          </div>
        </div>

        <div className="p-3.5">
          <div className="text-[11px] text-slate-400 font-sans">{t.fo.liveNetPnl}</div>
          <div
            className={`mt-1 text-base font-bold tabular-nums ${
              isProfitableLive ? 'text-emerald-400' : 'text-rose-400'
            }`}
          >
            {isProfitableLive ? '+' : ''}₹{session.liveNetPnl.toFixed(2)}
          </div>
          <div className="text-[10px] text-slate-500 font-sans tabular-nums">
            Chg: -₹{(session.realizedCharges + session.unrealizedCharges).toFixed(0)}
          </div>
        </div>

        <div className="p-3.5">
          <div className="text-[11px] text-slate-400 font-sans">Risk / Trade</div>
          <div className="mt-1 text-base font-bold text-amber-300 tabular-nums">
            ₹{(config.riskAmountPerTradeInr || 1500).toLocaleString('en-IN')}
          </div>
          <div className="text-[10px] text-slate-500 font-sans">
            R:R 1:{config.riskRewardRatio}
          </div>
        </div>

        <div className="p-3.5">
          <div className="text-[11px] text-slate-400 font-sans">{t.fo.remainingTrades}</div>
          <div className="mt-1 text-base font-bold text-cyan-300 tabular-nums">{session.remainingTrades}</div>
          <div className="text-[10px] text-slate-500 font-sans">
            {config.noRecoveryAveraging !== false ? 'No averaging' : `Rec ${session.recoveryTradesUsed}/${session.maxRecoveryTrades}`}
          </div>
        </div>

        <div className="p-3.5">
          <div className="text-[11px] text-slate-400 font-sans">{t.fo.dailyLossCap}</div>
          <div className="mt-1 text-base font-bold text-slate-200 tabular-nums">
            ₹{session.dailyLossLimitInr.toLocaleString('en-IN')}
          </div>
          <div className="text-[10px] text-slate-500 font-sans">Auto-lock guard</div>
        </div>

        <div className="p-3.5">
          <div className="text-[11px] text-slate-400 font-sans">{t.fo.squareOffStatus}</div>
          <div
            className={`mt-1 text-sm font-bold tabular-nums ${
              session.brokerOpenPositionsRemaining > 0
                ? 'text-rose-400'
                : session.squareOffVerified
                ? 'text-emerald-400'
                : 'text-slate-200'
            }`}
          >
            {session.brokerOpenPositionsRemaining > 0
              ? `${session.brokerOpenPositionsRemaining} Open`
              : session.squareOffVerified
              ? 'Verified 0'
              : `${session.squareOffTime} IST`}
          </div>
          <div className="text-[10px] text-slate-500 font-sans">Intraday MIS only</div>
        </div>
      </div>

      {/* Open Intraday Positions Section */}
      {uniqueOpenPositions.length > 0 && (
        <div className="p-5 border-b border-slate-800/80 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300 flex items-center gap-2">
              <TrendingUp size={14} className="text-emerald-400" />
              <span>{t.fo.openPositionsTitle} ({uniqueOpenPositions.length})</span>
              <span className="text-[10px] font-mono font-normal text-emerald-400">
                · Live Feed {uniqueOpenPositions[0]?.priceUpdatedAt || foDashboard.istTime}
              </span>
            </h3>
            <span className="text-[11px] font-mono text-slate-400">
              All positions strictly intraday ({config.squareOffTime} IST square-off)
            </span>
          </div>

          {!isAdminSession ? (
            <SubscriberStockCardList
              alwaysShowActions={true}
              items={uniqueOpenPositions.map((pos): SubscriberCardItem => {
                const netVal = pos.netPnl ?? pos.pnl;
                const grossVal = pos.grossPnl ?? pos.pnl;
                const livePrem = pos.currentOptionPremium ?? pos.currentPrice;
                const liveSpot = pos.liveSpotPrice ?? pos.underlyingSpotPrice;
                const premDiff = pos.side === 'BUY' ? livePrem - pos.entryPrice : pos.entryPrice - livePrem;
                return {
                  id: pos.id,
                  symbol: pos.symbol,
                  displayTitle: pos.optionSymbol || pos.symbol,
                  subtitle: `${pos.symbol} · ${pos.side} ${pos.optionType || ''} · Order ${pos.brokerOrderId || 'PAPER'} · ${pos.orderBookStatus || pos.status || 'COMPLETE'}`,
                  quantity: pos.quantity,
                  avgPrice: pos.entryPrice,
                  livePrice: livePrem,
                  dayChange: premDiff,
                  dayChangePct: pos.pnlPercent,
                  currentValue: livePrem * pos.quantity,
                  todayPnl: netVal,
                  unrealizedPnl: grossVal,
                  unrealizedPnlPct: pos.pnlPercent,
                  leftLabel: 'Current Value',
                  centerLabel: 'Live P&L',
                  rightLabel: 'Gross P&L',
                  spotPrice: liveSpot,
                  stopLossPrice: pos.stopLossPrice,
                  targetPrice: pos.targetPrice,
                  updatedAt: pos.priceUpdatedAt || pos.entryTime,
                  actionLabel: closingTradeId === pos.id ? 'Exiting...' : 'Exit Position',
                  actionVariant: 'rose',
                  actionDisabled: closingTradeId === pos.id,
                  onAction: () => handleClosePosition(pos.id),
                };
              })}
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs font-mono">
                <thead>
                  <tr className="border-b border-slate-800 text-[11px] text-slate-400 font-sans uppercase">
                    <th className="py-2 pr-3">Contract / Order ID</th>
                    <th className="py-2 px-3">Spot LTP</th>
                    <th className="py-2 px-3">Side / Exec Qty</th>
                    <th className="py-2 px-3">Entry</th>
                    <th className="py-2 px-3">Live Prem</th>
                    <th className="py-2 px-3">Stop Loss</th>
                    <th className="py-2 px-3">Target (1:{config.riskRewardRatio})</th>
                    <th className="py-2 px-3">Order Status</th>
                    <th className="py-2 px-3">Live P&amp;L</th>
                    <th className="py-2 pl-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {uniqueOpenPositions.map((pos) => {
                    const netVal = pos.netPnl ?? pos.pnl;
                    const chgVal = pos.chargesTotal ?? 0;
                    const livePrem = pos.currentOptionPremium ?? pos.currentPrice;
                    const liveSpot = pos.liveSpotPrice ?? pos.underlyingSpotPrice;
                    const premDiff = pos.side === 'BUY' ? livePrem - pos.entryPrice : pos.entryPrice - livePrem;
                    return (
                      <tr key={pos.id} className="hover:bg-slate-800/20">
                        <td className="py-2.5 pr-3">
                          <div className="font-bold text-white">{pos.optionSymbol || pos.symbol}</div>
                          <div className="text-[10px] text-slate-400 font-mono">
                            {pos.symbol} · ID: {pos.brokerOrderId || 'PAPER'}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 tabular-nums">
                          <div className="text-cyan-300 font-semibold">
                            {typeof liveSpot === 'number' && liveSpot > 0 ? `₹${liveSpot.toFixed(2)}` : '—'}
                          </div>
                          {typeof pos.underlyingSpotPrice === 'number' && pos.underlyingSpotPrice > 0 && (
                            <div className="text-[10px] text-slate-500">
                              Ent ₹{pos.underlyingSpotPrice.toFixed(2)}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-slate-200 tabular-nums">
                          {pos.side} {pos.optionType || ''} · {pos.quantity}
                        </td>
                        <td className="py-2.5 px-3 text-slate-300 tabular-nums">₹{pos.entryPrice.toFixed(2)}</td>
                        <td
                          className={`py-2.5 px-3 font-semibold tabular-nums ${
                            premDiff >= 0 ? 'text-emerald-300' : 'text-rose-300'
                          }`}
                        >
                          ₹{livePrem.toFixed(2)}
                        </td>
                        <td className="py-2.5 px-3 text-rose-400 tabular-nums">₹{pos.stopLossPrice.toFixed(2)}</td>
                        <td className="py-2.5 px-3 text-emerald-400 tabular-nums">₹{pos.targetPrice.toFixed(2)}</td>
                        <td className="py-2.5 px-3 text-cyan-300">
                          {pos.orderBookStatus || pos.status || 'COMPLETE'}
                        </td>
                        <td
                          className={`py-2.5 px-3 font-bold tabular-nums ${
                            netVal >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {netVal >= 0 ? '+' : ''}₹{netVal.toFixed(2)}
                          <div className="text-[10px] text-slate-500 font-normal">Chg -₹{chgVal.toFixed(0)}</div>
                        </td>
                        <td className="py-2.5 pl-3 text-right">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleClosePosition(pos.id, 'TARGET_HIT', pos.targetPrice)}
                              disabled={closingTradeId === pos.id}
                              className="px-2 py-1 rounded-md bg-emerald-950/60 hover:bg-emerald-900/70 border border-emerald-500/40 text-[11px] font-sans font-semibold text-emerald-300 cursor-pointer disabled:opacity-50"
                              title="Simulate Target Hit (1:2 R:R)"
                            >
                              Target Hit
                            </button>
                            <button
                              type="button"
                              onClick={() => handleClosePosition(pos.id, 'SL_HIT', pos.stopLossPrice)}
                              disabled={closingTradeId === pos.id}
                              className="px-2 py-1 rounded-md bg-rose-950/60 hover:bg-rose-900/70 border border-rose-500/40 text-[11px] font-sans font-semibold text-rose-300 cursor-pointer disabled:opacity-50"
                              title="Simulate Stop Loss Hit"
                            >
                              SL Hit
                            </button>
                            <button
                              type="button"
                              onClick={() => handleClosePosition(pos.id)}
                              disabled={closingTradeId === pos.id}
                              className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-sans font-semibold text-white cursor-pointer disabled:opacity-50"
                            >
                              {closingTradeId === pos.id ? 'Exiting...' : 'Exit'}
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Section 8: Today's Executed Orders & Trade History (Strictly Scoped to Current Account) */}
      {uniqueTodayTrades.length > 0 && (
        <div className="p-5 border-b border-slate-800/80 space-y-3 bg-[#080f1f]/60">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300 flex items-center gap-2">
              <FileText size={14} className="text-cyan-400" />
              <span>Today&apos;s Orders &amp; Execution Ledger ({uniqueTodayTrades.length})</span>
            </h3>
            <span className="text-[11px] font-mono text-slate-400">
              Daily Trades: {session.totalTrades}/{config.maxNormalTrades} · Realized:{' '}
              <strong className={session.realizedNetPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                {session.realizedNetPnl >= 0 ? '+' : ''}₹{session.realizedNetPnl.toFixed(2)}
              </strong>
            </span>
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-800/80">
            <table className="w-full text-left text-xs font-mono">
              <thead className="bg-[#060b16] text-[11px] text-slate-400 font-sans uppercase border-b border-slate-800">
                <tr>
                  <th className="py-2 px-3">Stock &amp; Option Contract</th>
                  <th className="py-2 px-3">Direction</th>
                  <th className="py-2 px-3">Order ID</th>
                  <th className="py-2 px-3">Order Status</th>
                  <th className="py-2 px-3">Exec Qty</th>
                  <th className="py-2 px-3">Entry</th>
                  <th className="py-2 px-3">Exit</th>
                  <th className="py-2 px-3">SL / Target</th>
                  <th className="py-2 px-3 text-right">Live / Realized P&amp;L</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {uniqueTodayTrades.map((tr) => {
                  const meta = (tr.metadata || {}) as Record<string, any>;
                  const isOpenRow = tr.tradeStatus === 'OPEN' || tr.tradeStatus === 'PENDING_BROKER';
                  const displayPnl = Number(meta.netPnl ?? tr.pnl ?? 0);
                  const slPrice = Number(meta.stopLossPrice || 0);
                  const tgtPrice = Number(meta.targetPrice || 0);
                  const brokerStatus =
                    typeof meta.orderBookStatus === 'string' && meta.orderBookStatus
                      ? meta.orderBookStatus
                      : null;
                  const orderStatusLabel =
                    tr.tradeStatus === 'PENDING_BROKER'
                      ? 'PENDING_BROKER'
                      : brokerStatus && isOpenRow
                      ? brokerStatus
                      : tr.tradeStatus.replace(/_/g, ' ');
                  return (
                    <tr key={tr.id} className="hover:bg-slate-800/20">
                      <td className="py-2.5 px-3">
                        <div className="font-bold text-white">{tr.optionSymbol || tr.symbol}</div>
                        <div className="text-[10px] text-slate-400 font-sans">
                          {tr.symbol} · {tr.tradeTime}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span
                          className={`font-bold ${
                            tr.optionType === 'CE' ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {tr.tradeType} {tr.optionType || ''}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-slate-300 whitespace-nowrap">
                        {tr.brokerOrderId || 'PAPER'}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span
                          className={
                            tr.tradeStatus === 'TARGET_HIT'
                              ? 'text-emerald-400 font-bold'
                              : tr.tradeStatus === 'SL_HIT'
                              ? 'text-rose-400 font-bold'
                              : tr.tradeStatus === 'PENDING_BROKER'
                              ? 'text-amber-300 font-bold'
                              : 'text-cyan-300 font-semibold'
                          }
                        >
                          {orderStatusLabel}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-slate-200 tabular-nums">{tr.quantity}</td>
                      <td className="py-2.5 px-3 text-slate-200 tabular-nums">
                        ₹{Number(tr.entryPrice || 0).toFixed(2)}
                      </td>
                      <td className="py-2.5 px-3 text-slate-300 tabular-nums">
                        {typeof tr.exitPrice === 'number' && tr.exitPrice > 0
                          ? `₹${tr.exitPrice.toFixed(2)}`
                          : '—'}
                      </td>
                      <td className="py-2.5 px-3 tabular-nums whitespace-nowrap">
                        <span className="text-rose-400">
                          {slPrice > 0 ? `₹${slPrice.toFixed(1)}` : '—'}
                        </span>
                        {' / '}
                        <span className="text-emerald-400">
                          {tgtPrice > 0 ? `₹${tgtPrice.toFixed(1)}` : '—'}
                        </span>
                      </td>
                      <td
                        className={`py-2.5 px-3 text-right font-bold tabular-nums whitespace-nowrap ${
                          displayPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {displayPnl >= 0 ? '+' : ''}₹{displayPnl.toFixed(2)}
                        <div className="text-[10px] text-slate-500 font-sans font-normal">
                          {isOpenRow ? 'Live' : 'Realized'}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Automated CE & PE Strategy Signals Section (Qualified F&O Stocks) */}
      {isSignalsMaximized && (
        <div
          aria-hidden="true"
          onClick={() => setSignalsViewMode('normal')}
          className="fixed inset-0 z-40 bg-slate-950/80 backdrop-blur-sm"
        />
      )}
      <div
        role={isSignalsMaximized ? 'dialog' : undefined}
        aria-modal={isSignalsMaximized ? true : undefined}
        aria-label="Qualified F&O Stocks"
        className={`p-5 space-y-3 ${
          isSignalsMaximized
            ? 'fixed inset-3 sm:inset-6 z-50 rounded-2xl bg-[#0c1426] border border-slate-700 shadow-2xl flex flex-col overflow-hidden'
            : ''
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2.5">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">
              {isAdminSession ? t.fo.signalsTitle : 'Qualified F&O Stocks'}
            </h3>
            <span className="font-mono text-xs text-orange-400 font-semibold tabular-nums">
              ({filteredSignals.length})
            </span>
            <span className="text-[11px] font-mono text-slate-500">
              {isAdminSession
                ? `NIFTY · BANK NIFTY · F&O Stocks · MCX Commodity (5:00 PM–9:15 PM IST · 1:${config.riskRewardRatio} R:R)`
                : 'NIFTY · BANK NIFTY · F&O Stocks · MCX Commodity (5PM–9:15PM IST)'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!isSignalsMinimized && (
              <>
                {/* BUY / SELL Signal Direction Selector for CE & PE */}
                <div className="flex items-center gap-1 bg-[#080f1f] p-1 rounded-lg border border-slate-800 text-xs font-mono">
                  <button
                    type="button"
                    onClick={() => setSignalSideMode('BUY')}
                    className={`px-2.5 py-1 rounded-md font-bold cursor-pointer transition-colors ${
                      signalSideMode === 'BUY'
                        ? 'bg-emerald-500 text-slate-950'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {isAdminSession ? `BUY CE/PE/FUT (1:${config.riskRewardRatio})` : 'BUY'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSignalSideMode('SELL')}
                    className={`px-2.5 py-1 rounded-md font-bold cursor-pointer transition-colors ${
                      signalSideMode === 'SELL'
                        ? 'bg-amber-400 text-slate-950'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {isAdminSession ? `SELL CE/PE/FUT (1:${config.riskRewardRatio})` : 'SELL'}
                  </button>
                </div>

                <div className="flex items-center gap-1 bg-[#080f1f] p-1 rounded-lg border border-slate-800 text-xs">
                  {(
                    [
                      { id: 'ALL', label: 'All' },
                      { id: 'NIFTY', label: 'NIFTY' },
                      { id: 'BANKNIFTY', label: 'BANK NIFTY' },
                      { id: 'FO_STOCK', label: 'F&O Stocks' },
                      { id: 'COMMODITY', label: 'Commodity F&O (MCX)' },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setCategoryFilter(tab.id)}
                      className={`px-2.5 py-1 rounded-md font-medium cursor-pointer transition-colors ${
                        categoryFilter === tab.id
                          ? 'bg-slate-800 text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </>
            )}

            {/* Minimize / Maximize Controls */}
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() =>
                  setSignalsViewMode((prev) => (prev === 'minimized' ? 'normal' : 'minimized'))
                }
                title={isSignalsMinimized ? 'Expand Qualified F&O Stocks' : 'Minimize Qualified F&O Stocks'}
                aria-label={isSignalsMinimized ? 'Expand Qualified F&O Stocks' : 'Minimize Qualified F&O Stocks'}
                className="min-h-[30px] px-2.5 py-1 rounded-lg bg-[#080f1f] hover:bg-slate-800 border border-slate-800 text-slate-300 hover:text-white text-[11px] font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
              >
                {isSignalsMinimized ? <ChevronDown size={13} /> : <Minus size={13} />}
                <span className="hidden sm:inline">{isSignalsMinimized ? 'Expand' : 'Minimize'}</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  setSignalsViewMode((prev) => (prev === 'maximized' ? 'normal' : 'maximized'))
                }
                title={isSignalsMaximized ? 'Restore Qualified F&O Stocks' : 'Maximize Qualified F&O Stocks'}
                aria-label={isSignalsMaximized ? 'Restore Qualified F&O Stocks' : 'Maximize Qualified F&O Stocks'}
                className={`min-h-[30px] px-2.5 py-1 rounded-lg border text-[11px] font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                  isSignalsMaximized
                    ? 'bg-orange-500 hover:bg-orange-400 border-orange-500 text-slate-950 font-semibold'
                    : 'bg-[#080f1f] hover:bg-slate-800 border-slate-800 text-slate-300 hover:text-white'
                }`}
              >
                {isSignalsMaximized ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
                <span className="hidden sm:inline">{isSignalsMaximized ? 'Restore' : 'Maximize'}</span>
              </button>
            </div>
          </div>
        </div>

        {!isSignalsMinimized && (
          <div className={isSignalsMaximized ? 'flex-1 min-h-0 overflow-y-auto pr-1' : ''}>

        {!isAdminSession ? (
          <SubscriberStockCardList
            alwaysShowActions={true}
            emptyTitle="No Qualified F&O Contracts"
            emptyDescription="Switch category tabs to view qualified NIFTY, BANK NIFTY, F&O Stock, and MCX Commodity F&O contracts."
            items={filteredSignals.map((sig): SubscriberCardItem => {
              const isCall = sig.optionType === 'CE' || (sig.optionType === 'FUT' && sig.tradeSide === 'BUY');
              const activeStopLoss =
                signalSideMode === 'SELL'
                  ? sig.sellStopLossPrice ?? Number((sig.entryPrice * (1 + config.stopLossPct / 100)).toFixed(2))
                  : sig.stopLossPrice;
              const activeTarget =
                signalSideMode === 'SELL'
                  ? sig.sellTargetPrice ??
                    Number(
                      Math.max(
                        0.05,
                        sig.entryPrice * (1 - (config.stopLossPct * config.riskRewardRatio) / 100)
                      ).toFixed(2)
                    )
                  : sig.targetPrice;
              const activeActionLabel = `${signalSideMode} ${sig.optionType}`;
              const canExecute =
                sig.isValidSignal && !session.tradingLocked && session.remainingTrades > 0;
              const rewardPerUnit = Math.abs(activeTarget - sig.entryPrice);
              const pctMove = (rewardPerUnit / Math.max(0.01, sig.entryPrice)) * 100;
              const dayDelta = isCall
                ? sig.entryPrice * 0.032
                : -sig.entryPrice * 0.032;
              return {
                id: `${sig.signalId}-${signalSideMode}`,
                symbol: sig.symbol,
                displayTitle: `${sig.optionSymbol} (${activeActionLabel})`,
                subtitle: `${sig.category === 'FO_STOCK' ? 'Stock F&O' : sig.category === 'COMMODITY' ? 'MCX Commodity F&O · 5PM–9:15PM' : sig.category} · ${sig.symbol}${sig.commodityUnit ? ` · ${sig.commodityUnit}` : ''}`,
                quantity: sig.quantity,
                avgPrice: sig.entryPrice,
                livePrice: sig.entryPrice,
                dayChange: dayDelta,
                dayChangePct: isCall ? 3.2 : -3.2,
                currentValue: sig.entryPrice * sig.quantity,
                todayPnl: rewardPerUnit * sig.quantity * 0.5,
                unrealizedPnl: rewardPerUnit * sig.quantity,
                unrealizedPnlPct: pctMove,
                leftLabel: 'Est. Capital',
                centerLabel: 'Est. Move',
                rightLabel: 'Target',
                spotPrice: sig.underlyingSpot,
                stopLossPrice: activeStopLoss,
                targetPrice: activeTarget,
                actionLabel: session.tradingLocked
                  ? 'Locked'
                  : executingSignalId === sig.signalId
                  ? 'Executing...'
                  : sig.isValidSignal
                  ? `Execute ${activeActionLabel}`
                  : 'Standby',
                actionDisabled: !canExecute || executingSignalId === sig.signalId,
                actionVariant: canExecute ? (isCall ? 'emerald' : 'rose') : 'neutral',
                onAction: () => handleExecuteSignal(sig, signalSideMode),
              };
            })}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-[11px] text-slate-400 uppercase">
                  <th className="py-2 pr-3">Instrument / Contract</th>
                  <th className="py-2 px-3">Signal</th>
                  <th className="py-2 px-3">Spot</th>
                  <th className="py-2 px-3">Entry</th>
                  <th className="py-2 px-3">Stop Loss</th>
                  <th className="py-2 px-3">Target (1:{config.riskRewardRatio})</th>
                  <th className="py-2 px-3">Fixed Qty</th>
                  <th className="py-2 pl-3 text-right">Execute</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 font-mono">
                {filteredSignals.map((sig) => {
                  const isCall = sig.optionType === 'CE' || (sig.optionType === 'FUT' && sig.tradeSide === 'BUY');
                  const isMcx = sig.exchange === 'MCX' || sig.category === 'COMMODITY';
                  const activeStopLoss =
                    signalSideMode === 'SELL'
                      ? sig.sellStopLossPrice ?? Number((sig.entryPrice * (1 + config.stopLossPct / 100)).toFixed(2))
                      : sig.stopLossPrice;
                  const activeTarget =
                    signalSideMode === 'SELL'
                      ? sig.sellTargetPrice ??
                        Number(
                          Math.max(
                            0.05,
                            sig.entryPrice * (1 - (config.stopLossPct * config.riskRewardRatio) / 100)
                          ).toFixed(2)
                        )
                      : sig.targetPrice;
                  const activeActionLabel = `${signalSideMode} ${sig.optionType}`;
                  const canExecute =
                    sig.isValidSignal && !session.tradingLocked && session.remainingTrades > 0;
                  return (
                    <tr key={`${sig.signalId}-${signalSideMode}`} className="hover:bg-slate-800/20">
                      <td className="py-2.5 pr-3">
                        <div className="flex items-center gap-1.5 font-bold text-white">
                          <span>{sig.optionSymbol}</span>
                          {isMcx && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-amber-300 text-[10px] font-mono">
                              MCX
                            </span>
                          )}
                          {sig.optionType === 'FUT' && (
                            <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/35 text-cyan-300 text-[10px] font-mono">
                              FUT
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-400 font-sans truncate max-w-[300px]">
                          {sig.commodityUnit ? `${sig.commodityUnit} · ` : ''}
                          {sig.reason}
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        <span
                          className={`inline-flex items-center gap-1 font-bold ${
                            isCall ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {isCall ? <ArrowUpRight size={13} /> : <ArrowDownRight size={13} />}
                          <span>{activeActionLabel}</span>
                        </span>
                        <div className="text-[10px] font-mono text-slate-400">
                          Mom {sig.momentumScore ?? 75}/100 · 1m {(sig.momentum1mPct ?? 0).toFixed(2)}% · 5m{' '}
                          {(sig.momentum5mPct ?? 0).toFixed(2)}%
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-slate-300 tabular-nums">
                        ₹{sig.underlyingSpot.toLocaleString('en-IN', { maximumFractionDigits: 2 })}
                      </td>
                      <td className="py-2.5 px-3 text-white font-semibold tabular-nums">
                        ₹{sig.entryPrice.toFixed(2)}
                      </td>
                      <td className="py-2.5 px-3 text-rose-400 tabular-nums">
                        ₹{activeStopLoss.toFixed(2)}
                      </td>
                      <td className="py-2.5 px-3 text-emerald-400 tabular-nums">
                        ₹{activeTarget.toFixed(2)}
                      </td>
                      <td className="py-2.5 px-3 text-slate-300 tabular-nums">
                        {sig.suggestedRiskLots || sig.fixedLots}L ({(sig.suggestedRiskLots || sig.fixedLots) * sig.lotSize})
                      </td>
                      <td className="py-2.5 pl-3 text-right font-sans">
                        <button
                          type="button"
                          onClick={() => handleExecuteSignal(sig, signalSideMode)}
                          disabled={!canExecute || executingSignalId === sig.signalId}
                          className={`min-h-[32px] px-3 py-1 rounded-lg text-xs font-bold inline-flex items-center gap-1 cursor-pointer transition-colors disabled:opacity-45 disabled:cursor-not-allowed ${
                            canExecute
                              ? isCall
                                ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'
                                : 'bg-rose-500 hover:bg-rose-400 text-white'
                              : 'bg-slate-800 text-slate-400 border border-slate-700'
                          }`}
                        >
                          {executingSignalId === sig.signalId ? (
                            <RefreshCw size={12} className="animate-spin" />
                          ) : (
                            <Play size={12} />
                          )}
                          <span>
                            {session.tradingLocked
                              ? 'Locked'
                              : sig.isValidSignal
                              ? `Execute ${signalSideMode}`
                              : 'Standby'}
                          </span>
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
        )}
      </div>
    </section>
  );
};
