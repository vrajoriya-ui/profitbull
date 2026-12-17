import React, { useState } from 'react';
import { AlgoEngineState } from '../types/scanner';
import { alertSoundManager } from '../utils/audioAlert';
import { authFetch } from '../utils/authClient';
import {
  TrendingUp,
  TrendingDown,
  ShieldCheck,
  Wallet,
  RefreshCw,
  RotateCcw,
  Volume2,
  ExternalLink,
  OctagonAlert,
  Bot,
  CheckCircle2,
  Minimize2,
  Maximize2,
  BookOpen,
} from 'lucide-react';

interface AngelLiveTradesBannerProps {
  algoEngine: AlgoEngineState;
  onNavigateToAlgo: () => void;
  onNavigateToAngelBook?: () => void;
  onNavigateToPerformance?: () => void;
  onRefresh?: () => void;
  onOpenPositionsView?: () => void;
  isAdminSession?: boolean;
}

export const AngelLiveTradesBanner: React.FC<AngelLiveTradesBannerProps> = ({
  algoEngine,
  onNavigateToAlgo,
  onNavigateToAngelBook,
  onNavigateToPerformance,
  onRefresh,
  onOpenPositionsView,
  isAdminSession = false,
}) => {
  const [squaringOffAll, setSquaringOffAll] = useState<boolean>(false);
  const [confirmExitAll, setConfirmExitAll] = useState<boolean>(false);
  const [isSyncingFunds, setIsSyncingFunds] = useState<boolean>(false);
  const [soundTestSuccess, setSoundTestSuccess] = useState<boolean>(false);
  const [isResettingSession, setIsResettingSession] = useState<boolean>(false);
  const [confirmNewSession, setConfirmNewSession] = useState<boolean>(false);
  const [confirmClearCreds, setConfirmClearCreds] = useState<boolean>(false);
  const [sessionResetMsg, setSessionResetMsg] = useState<string | null>(null);
  const [isMinimized, setIsMinimized] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('minimize_angel_banner');
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });

  const toggleMinimized = (e: React.MouseEvent) => {
    e.stopPropagation();
    setIsMinimized((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('minimize_angel_banner', String(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  };

  const {
    activePositions = [],
    brokerStatus,
    executionMode,
    totalRealizedPnl = 0,
    totalUnrealizedPnl = 0,
  } = algoEngine;

  const isBrokerLive = executionMode === 'BROKER_LIVE';
  const isConnected = Boolean(
    brokerStatus?.isConnected && brokerStatus?.isRealSessionAuthenticated !== false
  );
  const isConfirmedAutoActive = Boolean(
    algoEngine.autoTradingDiagnostic?.isConfirmedAutoTradingActive
  );

  const handleStartNewSession = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!confirmNewSession) {
      setConfirmNewSession(true);
      setTimeout(() => setConfirmNewSession(false), 4000);
      return;
    }
    setConfirmNewSession(false);
    setIsResettingSession(true);
    try {
      const res = await authFetch('/api/algo/new-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      if (res.ok) {
        setSessionResetMsg('Fresh session active: 0 trades, clean state.');
        setTimeout(() => setSessionResetMsg(null), 4000);
        if (onRefresh) onRefresh();
      }
    } catch (err) {
      console.error('Failed to reset session:', err);
    } finally {
      setIsResettingSession(false);
    }
  };

  const [isClearingCredentials, setIsClearingCredentials] = useState<boolean>(false);

  const handleClearAngelCredentials = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!confirmClearCreds) {
      setConfirmClearCreds(true);
      setTimeout(() => setConfirmClearCreds(false), 4000);
      return;
    }
    setConfirmClearCreds(false);
    setIsClearingCredentials(true);
    try {
      const res = await authFetch('/api/algo/angel/clear-credentials', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      if (res.ok) {
        setSessionResetMsg('Angel One credentials cleared. Switched to Paper Mode.');
        setTimeout(() => setSessionResetMsg(null), 4000);
        if (onRefresh) onRefresh();
      }
    } catch (err) {
      console.error('Failed to clear Angel credentials:', err);
    } finally {
      setIsClearingCredentials(false);
    }
  };

  const realBalance = isConnected
    ? (brokerStatus?.availableMargin ?? 0)
    : (algoEngine.availableCapital ?? 500000);
  const realCash = isConnected
    ? (brokerStatus?.availableCash ?? 0)
    : Math.round(realBalance * 0.9);
  const realCollateral = isConnected
    ? (brokerStatus?.collateral ?? 0)
    : Math.round(realBalance * 0.1);

  const handleSquareOffAll = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!confirmExitAll) {
      setConfirmExitAll(true);
      setTimeout(() => setConfirmExitAll(false), 4000);
      return;
    }
    setConfirmExitAll(false);
    setSquaringOffAll(true);
    try {
      const res = await authFetch('/api/algo/square-off-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      if (res.ok && onRefresh) onRefresh();
    } catch (err) {
      console.error('Failed to square off all:', err);
    } finally {
      setSquaringOffAll(false);
    }
  };

  const handleSyncFunds = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!isConnected) return;
    setIsSyncingFunds(true);
    try {
      const res = await authFetch('/api/algo/angel/sync-funds', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      if (res.ok && onRefresh) onRefresh();
    } catch (err) {
      console.error('Failed to sync funds:', err);
    } finally {
      setTimeout(() => setIsSyncingFunds(false), 600);
    }
  };

  const handleTestTargetHitSound = (e: React.MouseEvent) => {
    e.stopPropagation();
    alertSoundManager.playTargetHitHighVolumeSound('TATAMOTORS', 1543.5, true);
    setSoundTestSuccess(true);
    setTimeout(() => setSoundTestSuccess(false), 2500);
  };

  return (
    <section className="w-full rounded-xl bg-[#0b1120] border border-slate-800/80 text-slate-100 overflow-hidden">
      {/* Compact Broker Status & Action Strip */}
      <div
        className={`px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px] sm:text-xs ${
          !isMinimized || sessionResetMsg ? 'border-b border-slate-800/70' : ''
        }`}
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className={`font-semibold ${isConnected ? 'text-emerald-400' : 'text-orange-400'}`}>
            {isConnected
              ? `Angel One Live (${brokerStatus?.clientCode || 'Connected'})`
              : 'Angel One Not Connected'}
          </span>
          <span className="text-slate-600 hidden sm:inline" aria-hidden="true">
            ·
          </span>
          <span className="font-mono text-slate-400 hidden md:inline">
            Key: <strong className="text-slate-200">{brokerStatus?.apiKeyMasked || 'Not Set'}</strong>
          </span>
          <span className="text-slate-600" aria-hidden="true">
            ·
          </span>
          <span
            className={`inline-flex items-center gap-1 font-medium ${
              isConfirmedAutoActive
                ? 'text-emerald-400'
                : isBrokerLive && !isConnected
                ? 'text-rose-400'
                : 'text-amber-300'
            }`}
          >
            <ShieldCheck size={12} />
            <span>
              {isConfirmedAutoActive
                ? 'AUTO TRADING ACTIVE'
                : isBrokerLive && !isConnected
                ? 'Auth Required'
                : isBrokerLive
                ? 'Live Standby'
                : 'Paper Mode'}
            </span>
          </span>

          {isMinimized && (
            <>
              <span className="text-slate-600 hidden sm:inline" aria-hidden="true">
                ·
              </span>
              <span className="font-mono tabular-nums text-slate-300 hidden sm:inline">
                Bal:{' '}
                <strong className="text-white">
                  ₹{realBalance.toLocaleString('en-IN', { maximumFractionDigits: 0 })}
                </strong>
              </span>
              <span className="text-slate-600 hidden sm:inline" aria-hidden="true">
                ·
              </span>
              <span className="font-mono tabular-nums text-slate-300 hidden sm:inline">
                P&amp;L:{' '}
                <strong className={totalUnrealizedPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                  {totalUnrealizedPnl >= 0 ? '+' : '-'}₹
                  {Math.abs(totalUnrealizedPnl).toLocaleString('en-IN', { maximumFractionDigits: 0 })}
                </strong>
              </span>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 ml-auto">
          {isConnected && !isMinimized && (
            <button
              type="button"
              onClick={handleClearAngelCredentials}
              disabled={isClearingCredentials}
              className="min-h-[28px] flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#050914] hover:bg-rose-950/50 text-rose-300 border border-rose-500/35 text-[11px] font-medium whitespace-nowrap cursor-pointer transition-colors"
            >
              <RotateCcw size={11} className={isClearingCredentials ? 'animate-spin' : ''} />
              <span>
                {isClearingCredentials
                  ? 'Clearing...'
                  : confirmClearCreds
                  ? 'Confirm Clear?'
                  : 'Clear Creds'}
              </span>
            </button>
          )}

          {isAdminSession && !isMinimized && (
            <>
              <button
                type="button"
                onClick={handleStartNewSession}
                disabled={isResettingSession}
                className="min-h-[28px] flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#050914] hover:bg-slate-900 text-slate-200 border border-slate-700 text-[11px] font-medium whitespace-nowrap cursor-pointer transition-colors"
              >
                <RotateCcw size={11} className={isResettingSession ? 'animate-spin' : ''} />
                <span>
                  {isResettingSession
                    ? 'Resetting...'
                    : confirmNewSession
                    ? 'Confirm Reset?'
                    : 'New Session'}
                </span>
              </button>

              <button
                type="button"
                onClick={handleTestTargetHitSound}
                className={`min-h-[28px] flex items-center gap-1 px-2.5 py-1 rounded-md border text-[11px] font-medium whitespace-nowrap cursor-pointer transition-colors ${
                  soundTestSuccess
                    ? 'bg-emerald-500 text-slate-950 border-emerald-400 font-semibold'
                    : 'bg-[#050914] hover:bg-slate-900 text-slate-200 border border-slate-700'
                }`}
              >
                <Volume2 size={11} />
                <span>{soundTestSuccess ? 'Sound Fired' : 'Test Sound'}</span>
              </button>
            </>
          )}

          {onNavigateToAngelBook && (
            <button
              type="button"
              onClick={onNavigateToAngelBook}
              className="min-h-[28px] flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#050914] hover:bg-slate-900 text-emerald-300 border border-emerald-500/35 text-[11px] font-medium whitespace-nowrap cursor-pointer transition-colors"
            >
              <BookOpen size={12} className="text-emerald-400" />
              <span>Angel Book</span>
            </button>
          )}

          <button
            type="button"
            onClick={onNavigateToAlgo}
            className="min-h-[28px] flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#050914] hover:bg-slate-900 text-slate-200 border border-slate-700/80 text-[11px] font-medium whitespace-nowrap cursor-pointer transition-colors"
          >
            <Bot size={12} className="text-orange-400" />
            <span>{isAdminSession ? 'Auto Bot' : 'Auto Trade'}</span>
            <ExternalLink size={10} className="text-slate-500" />
          </button>

          <button
            type="button"
            onClick={toggleMinimized}
            className="min-h-[28px] flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#050914] hover:bg-slate-900 text-slate-300 border border-slate-700/80 text-[11px] font-medium whitespace-nowrap cursor-pointer transition-colors"
          >
            {isMinimized ? <Maximize2 size={11} /> : <Minimize2 size={11} />}
            <span>{isMinimized ? 'Broker' : 'Hide'}</span>
          </button>
        </div>
      </div>

      {sessionResetMsg && (
        <div className="px-3 py-2 bg-emerald-950/60 border-b border-emerald-500/40 text-emerald-200 text-xs font-medium flex items-center gap-2">
          <CheckCircle2 size={13} className="text-emerald-400 shrink-0" />
          <span>{sessionResetMsg}</span>
        </div>
      )}

      {/* 3-Column Flat Metric Grid (Hairline dividers, zero nested cards) */}
      {!isMinimized && (
        <>
          <div className="grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-slate-800/80">
            {/* Column 1: Account Cash & Margin */}
            <div className="p-5 flex flex-col justify-between gap-3">
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-xs font-medium text-slate-400 flex items-center gap-1.5">
                    <Wallet size={14} className="text-slate-400" />
                    <span>{isConnected ? 'Angel One Account Balance' : 'Simulated Capital'}</span>
                  </span>
                  {isConnected && (
                    <button
                      type="button"
                      onClick={handleSyncFunds}
                      disabled={isSyncingFunds}
                      title="Refresh Live Balance from Angel One"
                      className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer transition-colors"
                    >
                      <RefreshCw size={13} className={isSyncingFunds ? 'animate-spin text-emerald-400' : ''} />
                    </button>
                  )}
                </div>
                <div className="text-2xl font-bold font-mono tabular-nums text-white tracking-tight">
                  ₹{realBalance.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                </div>
              </div>

              <div className="text-xs text-slate-400 font-mono tabular-nums flex items-center justify-between gap-2">
                <span>
                  Cash: <strong className="text-slate-200">₹{realCash.toLocaleString('en-IN')}</strong>
                </span>
                <span>
                  Collateral: <strong className="text-slate-200">₹{realCollateral.toLocaleString('en-IN')}</strong>
                </span>
              </div>
            </div>

            {/* Column 2: Today's Live P&L */}
            <div className="p-5 flex flex-col justify-between gap-3">
              <div>
                <div className="text-xs font-medium text-slate-400 mb-1.5">
                  Today&apos;s Live P&amp;L
                </div>
                <div
                  className={`text-2xl font-bold font-mono tabular-nums tracking-tight flex items-center gap-1.5 ${
                    totalUnrealizedPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {totalUnrealizedPnl >= 0 ? <TrendingUp size={20} /> : <TrendingDown size={20} />}
                  <span>
                    {totalUnrealizedPnl > 0 ? '+' : totalUnrealizedPnl < 0 ? '-' : ''}₹
                    {Math.abs(totalUnrealizedPnl).toLocaleString('en-IN', {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    })}
                  </span>
                </div>
              </div>

              <div className="text-xs flex items-center justify-between gap-2">
                <span className="text-slate-400 font-mono tabular-nums">
                  Realized: {totalRealizedPnl > 0 ? '+' : totalRealizedPnl < 0 ? '-' : ''}₹{Math.abs(totalRealizedPnl).toFixed(0)}
                </span>
                {onNavigateToPerformance && (
                  <button
                    type="button"
                    onClick={onNavigateToPerformance}
                    className="text-emerald-400 hover:text-emerald-300 font-medium cursor-pointer"
                  >
                    View History →
                  </button>
                )}
              </div>
            </div>

            {/* Column 3: Active Positions */}
            <div className="p-5 flex flex-col justify-between gap-3">
              <div>
                <div className="text-xs font-medium text-slate-400 mb-1.5">
                  Active Positions
                </div>
                <div className="text-2xl font-bold font-mono tabular-nums text-white">
                  {activePositions.length} {activePositions.length === 1 ? 'Open Trade' : 'Open Trades'}
                </div>
              </div>

              <div className="flex items-center justify-between gap-2">
                {activePositions.length > 0 ? (
                  <button
                    type="button"
                    onClick={handleSquareOffAll}
                    disabled={squaringOffAll}
                    className={`w-full min-h-[38px] py-2 px-3 rounded-lg text-white font-semibold text-xs flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                      confirmExitAll ? 'bg-rose-700' : 'bg-rose-600 hover:bg-rose-500'
                    }`}
                  >
                    <OctagonAlert size={14} />
                    <span>
                      {squaringOffAll
                        ? 'Exiting...'
                        : confirmExitAll
                        ? 'Confirm Exit All Positions'
                        : 'Exit All Positions'}
                    </span>
                  </button>
                ) : (
                  <div className="w-full flex items-center justify-between text-xs">
                    <span className="text-emerald-400 font-medium">
                      {isAdminSession ? 'Ready for breakout signals' : 'Ready for auto trades'}
                    </span>
                    {onOpenPositionsView && (
                      <button
                        type="button"
                        onClick={onOpenPositionsView}
                        className="text-slate-400 hover:text-white cursor-pointer"
                      >
                        Details
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        </>
      )}
    </section>
  );
};
