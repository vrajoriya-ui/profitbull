import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Check,
  CheckCircle2,
  Clock,
  Code2,
  Copy,
  Download,
  Gauge,
  LayoutDashboard,
  PauseCircle,
  Play,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { ScannerState } from '../../types/scanner';
import { IconBadge, PB_ICON_STROKE } from '../ui/PremiumIcon';
import {
  DEFAULT_ORB_CONFIG,
  ORB_INSTRUMENTS,
  ORB_SCENARIO_PRESETS,
  OrbConfig,
  OrbDirection,
  OrbExitReason,
  OrbStrategyStatus,
  OrbTradeRecord,
  OrbTslState,
  PYTHON_PSEUDOCODE,
  PINE_SCRIPT_V5_PSEUDOCODE,
  estimateOptionCharges,
  evaluateFirst5mCandle,
  roundToTick,
  runOrbScenario,
  selectOptionStrike,
  updateActiveTrailingSL,
} from '../../utils/first5mOrbEngine';

const STORAGE_KEY_TRADES = 'profitbull_first5m_orb_sandbox_trades_v1';

interface First5mOrbStrategyPanelProps {
  scannerState?: ScannerState | null;
  onNotify?: (type: 'success' | 'error', text: string) => void;
  onOpenRulesControl?: () => void;
}

interface ActiveSandboxTrade {
  id: string;
  date: string;
  time: string;
  symbol: string;
  strikeLabel: string;
  setup: OrbDirection;
  lots: number;
  qty: number;
  currentLtp: number;
  tsl: OrbTslState;
  history: Array<{ time: string; price: number; sl: number; r: number }>;
}

function formatInr(val: number, signed = false): string {
  const abs = Math.abs(val);
  const formatted = abs.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (signed) {
    return `${val > 0 ? '+' : val < 0 ? '-' : ''}₹${formatted}`;
  }
  return `${val < 0 ? '-' : ''}₹${formatted}`;
}

function computeEquityStats(trades: OrbTradeRecord[]) {
  let cumulative = 0;
  let peak = 0;
  let maxDrawdown = 0;
  for (const t of trades) {
    cumulative += t.netPnl;
    if (cumulative > peak) peak = cumulative;
    const dd = peak - cumulative;
    if (dd > maxDrawdown) maxDrawdown = dd;
  }
  return {
    realizedPnl: Number(trades.reduce((s, t) => s + t.grossPnl, 0).toFixed(2)),
    totalCharges: Number(trades.reduce((s, t) => s + t.charges, 0).toFixed(2)),
    netRealizedPnl: Number(cumulative.toFixed(2)),
    peakProfit: Number(peak.toFixed(2)),
    maxDrawdown: Number(maxDrawdown.toFixed(2)),
  };
}

export const First5mOrbStrategyPanel: React.FC<First5mOrbStrategyPanelProps> = ({
  scannerState,
  onNotify,
  onOpenRulesControl,
}) => {
  const [innerTab, setInnerTab] = useState<'dashboard' | 'rulebook' | 'pseudocode'>('dashboard');
  const [codeLang, setCodeLang] = useState<'pine' | 'python'>('pine');
  const [copiedCode, setCopiedCode] = useState(false);

  const [config, setConfig] = useState<OrbConfig>(DEFAULT_ORB_CONFIG);
  const [strategyPaused, setStrategyPaused] = useState(false);

  // Persisted sandbox trade log (explicitly labeled as Simulation / Sandbox)
  const [trades, setTrades] = useState<OrbTradeRecord[]>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY_TRADES);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_TRADES, JSON.stringify(trades));
    } catch {
      // Ignore storage quota errors
    }
  }, [trades]);

  // Active sandbox position state
  const [activeTrade, setActiveTrade] = useState<ActiveSandboxTrade | null>(null);
  const [customLtpInput, setCustomLtpInput] = useState('');

  // Quick Manual Sandbox Launch form
  const [simSymbol, setSimSymbol] = useState<string>('NIFTY');
  const [simPrevClose, setSimPrevClose] = useState('24180');
  const [simOpen, setSimOpen] = useState('24190');
  const [simHigh, setSimHigh] = useState('24242');
  const [simLow, setSimLow] = useState('24184');
  const [simClose, setSimClose] = useState('24236');
  const [simOptionEntry, setSimOptionEntry] = useState('145');
  const [simLots, setSimLots] = useState('2');
  const [lastValidationMsg, setLastValidationMsg] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);

  const todayStr = useMemo(() => new Date().toISOString().slice(0, 10), []);
  const liveNiftyLtp = scannerState?.nifty50?.ltp;

  const tradesToday = useMemo(
    () => trades.filter((t) => t.date === todayStr).length + (activeTrade ? 1 : 0),
    [trades, todayStr, activeTrade]
  );

  const equityStats = useMemo(() => computeEquityStats(trades), [trades]);

  const unrealizedGross = useMemo(() => {
    if (!activeTrade) return 0;
    return Number(((activeTrade.currentLtp - activeTrade.tsl.entryPrice) * activeTrade.qty).toFixed(2));
  }, [activeTrade]);

  const unrealizedCharges = useMemo(() => {
    if (!activeTrade) return 0;
    return estimateOptionCharges(activeTrade.tsl.entryPrice, activeTrade.currentLtp, activeTrade.qty);
  }, [activeTrade]);

  const totalNetPnl = Number((equityStats.netRealizedPnl + (activeTrade ? unrealizedGross - unrealizedCharges : 0)).toFixed(2));
  const dailyNetPnl = useMemo(() => {
    const realizedToday = trades
      .filter((t) => t.date === todayStr)
      .reduce((sum, t) => sum + t.netPnl, 0);
    return Number((realizedToday + (activeTrade ? unrealizedGross - unrealizedCharges : 0)).toFixed(2));
  }, [trades, todayStr, activeTrade, unrealizedGross, unrealizedCharges]);

  const dailyLossRemaining = Math.max(0, Number((config.dailyMaxLoss + Math.min(0, dailyNetPnl)).toFixed(2)));
  const capitalDeployed = activeTrade ? Number((activeTrade.tsl.entryPrice * activeTrade.qty).toFixed(2)) : 0;

  const strategyStatus: OrbStrategyStatus = useMemo(() => {
    if (dailyNetPnl <= -config.dailyMaxLoss) return 'SL HIT';
    if (strategyPaused || tradesToday >= config.maxTradesPerDay) return 'PAUSED';
    return 'ACTIVE';
  }, [dailyNetPnl, config.dailyMaxLoss, strategyPaused, tradesToday, config.maxTradesPerDay]);

  const effectivePeakProfit = Math.max(equityStats.peakProfit, totalNetPnl);

  const appendClosedTrade = (trade: OrbTradeRecord) => {
    setTrades((prev) => {
      const running = prev.reduce((sum, t) => sum + t.netPnl, 0) + trade.netPnl;
      return [...prev, { ...trade, cumulativePnl: Number(running.toFixed(2)) }];
    });
  };

  const closeActiveTrade = (exitPrice: number, exitReason: OrbExitReason, exitTime: string) => {
    if (!activeTrade) return;
    const grossPnl = Number(((exitPrice - activeTrade.tsl.entryPrice) * activeTrade.qty).toFixed(2));
    const charges = estimateOptionCharges(activeTrade.tsl.entryPrice, exitPrice, activeTrade.qty);
    const netPnl = Number((grossPnl - charges).toFixed(2));
    const rMultiple = Number(
      ((exitPrice - activeTrade.tsl.entryPrice) / Math.max(0.05, activeTrade.tsl.riskUnitR)).toFixed(2)
    );
    appendClosedTrade({
      id: activeTrade.id,
      date: activeTrade.date,
      time: activeTrade.time,
      exitTime,
      symbol: activeTrade.symbol,
      strikeLabel: activeTrade.strikeLabel,
      setup: activeTrade.setup,
      lots: activeTrade.lots,
      qty: activeTrade.qty,
      entry: activeTrade.tsl.entryPrice,
      exit: exitPrice,
      initialSl: activeTrade.tsl.initialSl,
      finalTsl: activeTrade.tsl.currentSl,
      exitReason,
      grossPnl,
      charges,
      netPnl,
      rMultiple,
      cumulativePnl: 0,
    });
    setActiveTrade(null);
    setCustomLtpInput('');
    onNotify?.(
      netPnl >= 0 ? 'success' : 'error',
      `Sandbox trade closed via ${exitReason} (${rMultiple >= 0 ? '+' : ''}${rMultiple.toFixed(2)}R · ${formatInr(netPnl, true)}).`
    );
  };

  const applySandboxTick = (nextPrice: number, labelTime?: string) => {
    if (!activeTrade) return;
    const cleanPx = roundToTick(Math.max(0.05, nextPrice));
    const timeLabel =
      labelTime ||
      new Date().toLocaleTimeString('en-IN', {
        hour12: false,
        hour: '2-digit',
        minute: '2-digit',
      });
    const prevSl = activeTrade.tsl.currentSl;
    const result = updateActiveTrailingSL(activeTrade.tsl, cleanPx, {
      breakevenTriggerR: config.breakevenTriggerR,
      stepSizeR: config.stepSizeR,
      costBufferPts: config.slippageBufferPts,
      trailMode: config.trailMode,
    });

    if (result.hitExit && result.exitReason) {
      closeActiveTrade(activeTrade.tsl.currentSl, result.exitReason, timeLabel);
      return;
    }

    setActiveTrade({
      ...activeTrade,
      currentLtp: cleanPx,
      tsl: result.nextState,
      history: [
        ...activeTrade.history.slice(-14),
        {
          time: timeLabel,
          price: cleanPx,
          sl: result.nextState.currentSl,
          r: result.nextState.currentR,
        },
      ],
    });
    setCustomLtpInput(cleanPx.toFixed(2));
    if (result.nextState.currentSl > prevSl) {
      onNotify?.(
        'success',
        `Active TSL tightened (one-way) to ₹${result.nextState.currentSl.toFixed(2)} · ${result.nextState.status}`
      );
    }
  };

  const handleLaunchCustomSandbox = (e: React.FormEvent) => {
    e.preventDefault();
    const spec = ORB_INSTRUMENTS[simSymbol] || ORB_INSTRUMENTS.NIFTY;
    const validation = evaluateFirst5mCandle(
      {
        timeIst: '09:15',
        open: Number(simOpen),
        high: Number(simHigh),
        low: Number(simLow),
        close: Number(simClose),
      },
      Number(simPrevClose),
      spec,
      config
    );

    if (!validation.valid || !validation.direction) {
      setLastValidationMsg({
        ok: false,
        text: `NO TRADE — ${validation.skipReason}`,
      });
      onNotify?.('error', `Setup filtered out: ${validation.skipReason}`);
      return;
    }

    const entry = Math.max(1, Number(simOptionEntry) || 100);
    const lots = Math.max(1, Math.min(20, Math.round(Number(simLots) || 1)));
    const qty = lots * spec.lotSize;
    const candleRiskDeltaAdj = validation.rangePts * 0.5;
    const capRisk = (entry * config.riskCapPctOnPremium) / 100;
    const riskUnitR = Number(Math.max(1, Math.min(candleRiskDeltaAdj, capRisk)).toFixed(2));
    const initialSl = roundToTick(Math.max(0.05, entry - riskUnitR));
    const strike = selectOptionStrike(Number(simClose), validation.direction, spec, config.isExpiryDay);

    setActiveTrade({
      id: `orb-sim-${Date.now()}`,
      date: todayStr,
      time: '09:24',
      symbol: spec.symbol,
      strikeLabel: strike.label,
      setup: validation.direction,
      lots,
      qty,
      currentLtp: entry,
      tsl: {
        direction: validation.direction,
        entryPrice: entry,
        initialSl,
        riskUnitR,
        currentSl: initialSl,
        peakFavorablePrice: entry,
        breakevenActivated: false,
        stepsCompleted: 0,
        currentR: 0,
        status: 'INITIAL SL',
      },
      history: [{ time: '09:24', price: entry, sl: initialSl, r: 0 }],
    });
    setCustomLtpInput(entry.toFixed(2));
    setLastValidationMsg({
      ok: true,
      text: `VALID ${validation.color} CANDLE → ${strike.label} triggered at ₹${validation.triggerPrice?.toFixed(2)} (Initial SL ₹${initialSl.toFixed(2)}, 1R = ₹${riskUnitR.toFixed(2)}).`,
    });
  };

  const handleRunPresetScenario = (presetId: string) => {
    const preset = ORB_SCENARIO_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    const out = runOrbScenario(preset, config);
    if (!out.trade) {
      setLastValidationMsg({
        ok: false,
        text: `NO TRADE — ${out.validation.skipReason || 'Filtered out'}`,
      });
      return;
    }
    appendClosedTrade(out.trade);
    setLastValidationMsg({
      ok: out.trade.netPnl >= 0,
      text: `Backtest replay logged: ${out.trade.strikeLabel} → ${out.trade.exitReason} (${out.trade.rMultiple >= 0 ? '+' : ''}${out.trade.rMultiple.toFixed(2)}R, Net ${formatInr(out.trade.netPnl, true)}).`,
    });
  };

  const handleCopyCode = async () => {
    const code = codeLang === 'pine' ? PINE_SCRIPT_V5_PSEUDOCODE : PYTHON_PSEUDOCODE;
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(true);
      onNotify?.('success', `${codeLang === 'pine' ? 'Pine Script v5' : 'Python'} pseudocode copied.`);
      window.setTimeout(() => setCopiedCode(false), 1800);
    } catch {
      onNotify?.('error', 'Clipboard access denied.');
    }
  };

  const handleExportCsv = () => {
    if (trades.length === 0) return;
    const headers = [
      'Date',
      'Time',
      'ExitTime',
      'Instrument',
      'Setup',
      'Lots',
      'Qty',
      'Entry',
      'Exit',
      'ExitReason',
      'GrossPnL',
      'Charges',
      'NetPnL',
      'RMultiple',
      'CumulativePnL',
    ];
    const rows = trades.map((t) =>
      [
        t.date,
        t.time,
        t.exitTime,
        `"${t.strikeLabel}"`,
        t.setup,
        t.lots,
        t.qty,
        t.entry.toFixed(2),
        t.exit.toFixed(2),
        `"${t.exitReason}"`,
        t.grossPnl.toFixed(2),
        t.charges.toFixed(2),
        t.netPnl.toFixed(2),
        t.rMultiple.toFixed(2),
        t.cumulativePnl.toFixed(2),
      ].join(',')
    );
    const blob = new Blob([[headers.join(','), ...rows].join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `first-5m-orb-trades-${todayStr}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleResetTrades = () => {
    setTrades([]);
    setActiveTrade(null);
    setLastValidationMsg(null);
    onNotify?.('success', 'Sandbox trade log cleared.');
  };

  // Distance to TSL calculation for Active Trade Monitor
  const distancePts = activeTrade
    ? Number((activeTrade.currentLtp - activeTrade.tsl.currentSl).toFixed(2))
    : 0;
  const distancePct =
    activeTrade && activeTrade.currentLtp > 0
      ? Number(((distancePts / activeTrade.currentLtp) * 100).toFixed(2))
      : 0;

  return (
    <div className="space-y-4 pb-fade-in">
      {/* Header Banner */}
      <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <IconBadge icon={Clock} tone="orange" size="md" />
          <div className="min-w-0">
            <h2 className="font-display text-sm sm:text-base font-bold text-white flex flex-wrap items-center gap-2">
              <span>9:15 AM – 9:20 AM First 5-Minute Candle Breakout</span>
              <span className="px-2 py-0.5 rounded-md text-[10px] font-mono font-bold uppercase bg-sky-500/15 border border-sky-500/35 text-sky-300">
                Strategy Sandbox
              </span>
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Strict mechanical ORB rulebook with shared one-way Active Trailing SL (1R Breakeven → +0.5R Step-Trail) for CE &amp; PE.
              {typeof liveNiftyLtp === 'number' && liveNiftyLtp > 0 && (
                <span className="ml-2 font-mono text-emerald-400">
                  Live NIFTY Spot: {liveNiftyLtp.toLocaleString('en-IN', { maximumFractionDigits: 2 })}
                </span>
              )}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setStrategyPaused((p) => !p)}
            className={`min-h-[34px] px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 border cursor-pointer transition-colors ${
              strategyPaused
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/25'
                : 'bg-amber-500/15 border-amber-500/40 text-amber-300 hover:bg-amber-500/25'
            }`}
          >
            {strategyPaused ? <Play size={13} /> : <PauseCircle size={13} />}
            <span>{strategyPaused ? 'Resume' : 'Pause'}</span>
          </button>
          {onOpenRulesControl && (
            <button
              type="button"
              onClick={onOpenRulesControl}
              className="min-h-[34px] px-3 py-1.5 rounded-lg bg-[#080E1B] hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <span>Trading Rules Control</span>
              <ArrowRight size={13} />
            </button>
          )}
        </div>
      </div>

      {/* Inner View Tabs */}
      <div className="bg-[#080E1B] border border-slate-800 rounded-xl p-1.5 flex items-center gap-1 overflow-x-auto">
        {[
          { id: 'dashboard', label: 'Trading Dashboard & P&L', icon: LayoutDashboard },
          { id: 'rulebook', label: 'Rulebook & Checklist', icon: BookOpen },
          { id: 'pseudocode', label: 'Pseudocode (Pine / Python)', icon: Code2 },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = innerTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setInnerTab(tab.id as 'dashboard' | 'rulebook' | 'pseudocode')}
              className={`min-h-[36px] px-3.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap border cursor-pointer transition-colors ${
                active
                  ? 'bg-orange-500/18 border-orange-500/45 text-orange-200'
                  : 'border-transparent text-slate-400 hover:text-white hover:bg-slate-800/60'
              }`}
            >
              <Icon size={14} className={active ? 'text-orange-400' : 'text-slate-500'} />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* =================================================================
          TAB 1: TRADING DASHBOARD WITH P&L TRACKING (PART 3)
      ================================================================= */}
      {innerTab === 'dashboard' && (
        <div className="space-y-4">
          {/* Account & Risk Summary Bar */}
          <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-800/90">
            <div className="p-4">
              <div className="text-[11px] text-slate-400 uppercase tracking-wide">Capital Deployed</div>
              <div className="mt-1 font-mono tabular-nums text-lg font-bold text-white">
                {formatInr(capitalDeployed)}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5 font-mono">
                Allocated: {formatInr(config.capitalAllocated)}
              </div>
            </div>
            <div className="p-4">
              <div className="text-[11px] text-slate-400 uppercase tracking-wide">Daily Loss Limit Left</div>
              <div
                className={`mt-1 font-mono tabular-nums text-lg font-bold ${
                  dailyLossRemaining <= config.dailyMaxLoss * 0.25 ? 'text-rose-400' : 'text-emerald-400'
                }`}
              >
                {formatInr(dailyLossRemaining)}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5 font-mono">
                Cap: {formatInr(config.dailyMaxLoss)} / day
              </div>
            </div>
            <div className="p-4">
              <div className="text-[11px] text-slate-400 uppercase tracking-wide">Trades Taken Today</div>
              <div className="mt-1 font-mono tabular-nums text-lg font-bold text-white">
                {tradesToday} / {config.maxTradesPerDay}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                Last entry {config.lastEntryTimeIst} · EOD {config.eodSquareOffIst} IST
              </div>
            </div>
            <div className="p-4">
              <div className="text-[11px] text-slate-400 uppercase tracking-wide">Strategy Status</div>
              <div className="mt-1.5 flex items-center gap-2">
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-mono font-bold border ${
                    strategyStatus === 'ACTIVE'
                      ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                      : strategyStatus === 'SL HIT'
                      ? 'bg-rose-500/15 border-rose-500/40 text-rose-300'
                      : 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                  }`}
                >
                  {strategyStatus === 'ACTIVE' ? (
                    <ShieldCheck size={13} />
                  ) : strategyStatus === 'SL HIT' ? (
                    <ShieldAlert size={13} />
                  ) : (
                    <PauseCircle size={13} />
                  )}
                  <span>{strategyStatus}</span>
                </span>
              </div>
              <div className="text-[11px] text-slate-500 mt-1">
                Mode: {config.isExpiryDay ? 'Expiry (ITM-1)' : 'Normal (ATM)'}
              </div>
            </div>
          </div>

          {/* Live P&L Metrics Row */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
            <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl p-3.5">
              <div className="text-[11px] text-slate-400">Realized P&amp;L (Gross)</div>
              <div
                className={`mt-1 font-mono tabular-nums text-base font-bold ${
                  equityStats.realizedPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {formatInr(equityStats.realizedPnl, true)}
              </div>
            </div>
            <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl p-3.5">
              <div className="text-[11px] text-slate-400">Unrealized (Open) P&amp;L</div>
              <div
                className={`mt-1 font-mono tabular-nums text-base font-bold ${
                  unrealizedGross > 0
                    ? 'text-emerald-400'
                    : unrealizedGross < 0
                    ? 'text-rose-400'
                    : 'text-slate-300'
                }`}
              >
                {formatInr(unrealizedGross, true)}
              </div>
            </div>
            <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl p-3.5">
              <div className="text-[11px] text-slate-400">Net P&amp;L (After Charges)</div>
              <div
                className={`mt-1 font-mono tabular-nums text-base font-bold ${
                  totalNetPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {formatInr(totalNetPnl, true)}
              </div>
              <div className="text-[10px] text-slate-500 font-mono">
                Est. fees: {formatInr(equityStats.totalCharges + unrealizedCharges)}
              </div>
            </div>
            <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl p-3.5">
              <div className="text-[11px] text-slate-400">Peak Profit (HWM)</div>
              <div className="mt-1 font-mono tabular-nums text-base font-bold text-emerald-300">
                {formatInr(effectivePeakProfit, true)}
              </div>
            </div>
            <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl p-3.5 col-span-2 sm:col-span-1">
              <div className="text-[11px] text-slate-400">Max Drawdown</div>
              <div className="mt-1 font-mono tabular-nums text-base font-bold text-rose-400">
                -{formatInr(equityStats.maxDrawdown)}
              </div>
            </div>
          </div>

          {/* Active Trade Monitor Panel + Simulator */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
            <section className="xl:col-span-7 bg-[#0B1221] border border-slate-800/90 rounded-xl overflow-hidden">
              <div className="px-4 py-3 bg-[#0F182B]/70 border-b border-slate-800/90 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Gauge size={15} strokeWidth={PB_ICON_STROKE} className="text-orange-400" />
                  <h3 className="font-display text-xs sm:text-sm font-bold text-white">
                    Active Trade Monitor (Common One-Way TSL)
                  </h3>
                </div>
                {activeTrade ? (
                  <span
                    className={`px-2 py-0.5 rounded-md text-[10px] font-mono font-bold uppercase border ${
                      activeTrade.tsl.status === 'TRAILING'
                        ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                        : activeTrade.tsl.status === 'BREAKEVEN LOCKED'
                        ? 'bg-sky-500/15 border-sky-500/40 text-sky-300'
                        : 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                    }`}
                  >
                    {activeTrade.tsl.status}
                  </span>
                ) : (
                  <span className="text-[11px] text-slate-500 font-mono">Flat · Waiting for Breakout</span>
                )}
              </div>

              {!activeTrade ? (
                <div className="p-6 text-center space-y-2">
                  <Clock size={22} className="text-slate-600 mx-auto" />
                  <div className="text-xs font-semibold text-slate-300">No Active Position in Sandbox</div>
                  <p className="text-[11px] text-slate-500 max-w-md mx-auto">
                    Use the Strategy Simulator on the right to enter a 9:15–9:20 candle setup or replay a historical breakout scenario to test the shared Active Trailing Stop-Loss.
                  </p>
                </div>
              ) : (
                <div className="p-4 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-800/80">
                    <div className="flex items-center gap-2">
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-bold ${
                          activeTrade.setup === 'CE'
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : 'bg-rose-500/15 text-rose-300'
                        }`}
                      >
                        {activeTrade.setup === 'CE' ? <TrendingUp size={13} /> : <TrendingDown size={13} />}
                        {activeTrade.setup}
                      </span>
                      <span className="font-mono text-sm font-bold text-white">
                        {activeTrade.strikeLabel}
                      </span>
                    </div>
                    <span className="font-mono text-xs text-slate-400">
                      {activeTrade.lots} lot(s) · {activeTrade.qty} qty
                    </span>
                  </div>

                  {/* Key Monitor Metrics */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    <div className="bg-[#080E1B] border border-slate-800 rounded-lg p-2.5">
                      <div className="text-[10px] text-slate-400">Entry Price</div>
                      <div className="font-mono font-bold text-white mt-0.5 tabular-nums">
                        ₹{activeTrade.tsl.entryPrice.toFixed(2)}
                      </div>
                    </div>
                    <div className="bg-[#080E1B] border border-slate-800 rounded-lg p-2.5">
                      <div className="text-[10px] text-slate-400">Current LTP</div>
                      <div
                        className={`font-mono font-bold mt-0.5 tabular-nums ${
                          activeTrade.currentLtp >= activeTrade.tsl.entryPrice
                            ? 'text-emerald-400'
                            : 'text-rose-400'
                        }`}
                      >
                        ₹{activeTrade.currentLtp.toFixed(2)}
                      </div>
                    </div>
                    <div className="bg-[#080E1B] border border-slate-800 rounded-lg p-2.5">
                      <div className="text-[10px] text-slate-400">Initial SL</div>
                      <div className="font-mono font-bold text-rose-300 mt-0.5 tabular-nums">
                        ₹{activeTrade.tsl.initialSl.toFixed(2)}
                      </div>
                    </div>
                    <div className="bg-orange-500/10 border border-orange-500/35 rounded-lg p-2.5">
                      <div className="text-[10px] text-orange-300 font-semibold">Current Active TSL</div>
                      <div className="font-mono font-bold text-orange-200 mt-0.5 tabular-nums">
                        ₹{activeTrade.tsl.currentSl.toFixed(2)}
                      </div>
                    </div>
                    <div className="bg-[#080E1B] border border-slate-800 rounded-lg p-2.5">
                      <div className="text-[10px] text-slate-400">Distance to TSL</div>
                      <div className="font-mono font-bold text-slate-100 mt-0.5 tabular-nums">
                        {distancePts.toFixed(2)} pts ({distancePct.toFixed(1)}%)
                      </div>
                    </div>
                    <div className="bg-[#080E1B] border border-slate-800 rounded-lg p-2.5">
                      <div className="text-[10px] text-slate-400">Current R-Multiple</div>
                      <div
                        className={`font-mono font-bold mt-0.5 tabular-nums ${
                          activeTrade.tsl.currentR >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {activeTrade.tsl.currentR >= 0 ? '+' : ''}
                        {activeTrade.tsl.currentR.toFixed(2)}R
                      </div>
                    </div>
                    <div className="bg-[#080E1B] border border-slate-800 rounded-lg p-2.5">
                      <div className="text-[10px] text-slate-400">Peak LTP / 1R Unit</div>
                      <div className="font-mono font-bold text-slate-200 mt-0.5 tabular-nums">
                        ₹{activeTrade.tsl.peakFavorablePrice.toFixed(1)} · ₹{activeTrade.tsl.riskUnitR.toFixed(1)}
                      </div>
                    </div>
                    <div className="bg-[#080E1B] border border-slate-800 rounded-lg p-2.5">
                      <div className="text-[10px] text-slate-400">Steps Trailed</div>
                      <div className="font-mono font-bold text-sky-300 mt-0.5 tabular-nums">
                        {activeTrade.tsl.stepsCompleted} step(s)
                      </div>
                    </div>
                  </div>

                  {/* Interactive Tick Stepper to Verify One-Way TSL */}
                  <div className="bg-[#080E1B] border border-slate-800 rounded-lg p-3 space-y-2.5">
                    <div className="text-[11px] font-semibold text-slate-300">
                      Simulate Price Ticks (Test One-Way Active TSL Ratchet)
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          applySandboxTick(activeTrade.currentLtp + activeTrade.tsl.riskUnitR * 0.5)
                        }
                        className="px-2.5 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-300 text-[11px] font-mono font-semibold cursor-pointer"
                      >
                        +0.5R
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          applySandboxTick(activeTrade.currentLtp + activeTrade.tsl.riskUnitR)
                        }
                        className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-mono font-semibold cursor-pointer"
                      >
                        +1.0R
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          applySandboxTick(activeTrade.currentLtp - activeTrade.tsl.riskUnitR * 0.5)
                        }
                        className="px-2.5 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-rose-300 text-[11px] font-mono font-semibold cursor-pointer"
                      >
                        -0.5R
                      </button>
                      <div className="flex items-center gap-1 ml-auto">
                        <input
                          type="number"
                          step="0.5"
                          value={customLtpInput}
                          onChange={(e) => setCustomLtpInput(e.target.value)}
                          placeholder="LTP"
                          className="w-20 h-8 px-2 rounded-lg border border-slate-700 bg-[#0B1221] text-xs font-mono text-white"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const val = Number(customLtpInput);
                            if (Number.isFinite(val) && val > 0) applySandboxTick(val);
                          }}
                          className="h-8 px-2.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-[11px] font-semibold cursor-pointer"
                        >
                          Apply
                        </button>
                        <button
                          type="button"
                          onClick={() => closeActiveTrade(activeTrade.currentLtp, 'EOD', config.eodSquareOffIst)}
                          className="h-8 px-2.5 rounded-lg bg-slate-700 hover:bg-slate-600 text-white text-[11px] font-semibold cursor-pointer"
                        >
                          EOD 15:15
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </section>

            {/* Right: Sandbox Launcher & One-Click Historical Scenarios */}
            <section className="xl:col-span-5 bg-[#0B1221] border border-slate-800/90 rounded-xl overflow-hidden">
              <div className="px-4 py-3 bg-[#0F182B]/70 border-b border-slate-800/90 flex items-center justify-between gap-2">
                <h3 className="font-display text-xs sm:text-sm font-bold text-white">
                  Backtest &amp; Candle Simulator
                </h3>
                <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={config.isExpiryDay}
                    onChange={(e) => setConfig((c) => ({ ...c, isExpiryDay: e.target.checked }))}
                    className="accent-orange-500"
                  />
                  <span>Expiry Day (ITM-1)</span>
                </label>
              </div>
              <div className="p-4 space-y-3">
                <form onSubmit={handleLaunchCustomSandbox} className="space-y-2.5">
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="block text-[10px] text-slate-400 mb-1">Instrument</label>
                      <select
                        value={simSymbol}
                        onChange={(e) => setSimSymbol(e.target.value)}
                        className="w-full h-8 px-2 rounded-lg border border-slate-700 bg-[#080E1B] text-xs text-white"
                      >
                        {Object.values(ORB_INSTRUMENTS).map((s) => (
                          <option key={s.symbol} value={s.symbol}>
                            {s.symbol}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[10px] text-slate-400 mb-1">Option LTP (₹)</label>
                      <input
                        type="number"
                        value={simOptionEntry}
                        onChange={(e) => setSimOptionEntry(e.target.value)}
                        className="w-full h-8 px-2 rounded-lg border border-slate-700 bg-[#080E1B] text-xs font-mono text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] text-slate-400 mb-1">Lots</label>
                      <input
                        type="number"
                        min={1}
                        max={20}
                        value={simLots}
                        onChange={(e) => setSimLots(e.target.value)}
                        className="w-full h-8 px-2 rounded-lg border border-slate-700 bg-[#080E1B] text-xs font-mono text-white"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-5 gap-1.5">
                    {[
                      { label: 'Prev Cls', val: simPrevClose, set: setSimPrevClose },
                      { label: '9:15 O', val: simOpen, set: setSimOpen },
                      { label: '9:15 H', val: simHigh, set: setSimHigh },
                      { label: '9:15 L', val: simLow, set: setSimLow },
                      { label: '9:20 C', val: simClose, set: setSimClose },
                    ].map((f) => (
                      <div key={f.label}>
                        <label className="block text-[10px] text-slate-400 mb-1">{f.label}</label>
                        <input
                          type="number"
                          value={f.val}
                          onChange={(e) => f.set(e.target.value)}
                          className="w-full h-8 px-1.5 rounded-lg border border-slate-700 bg-[#080E1B] text-[11px] font-mono text-white"
                        />
                      </div>
                    ))}
                  </div>

                  <button
                    type="submit"
                    className="w-full h-9 rounded-lg bg-orange-500 hover:bg-orange-400 text-slate-950 text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                  >
                    <Play size={13} />
                    <span>Evaluate 9:15–9:20 Candle &amp; Open Sandbox Trade</span>
                  </button>
                </form>

                {lastValidationMsg && (
                  <div
                    className={`rounded-lg px-3 py-2 text-[11px] border flex items-start gap-2 ${
                      lastValidationMsg.ok
                        ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-200'
                        : 'bg-rose-500/10 border-rose-500/35 text-rose-200'
                    }`}
                  >
                    {lastValidationMsg.ok ? (
                      <CheckCircle2 size={13} className="shrink-0 mt-0.5 text-emerald-400" />
                    ) : (
                      <AlertTriangle size={13} className="shrink-0 mt-0.5 text-rose-400" />
                    )}
                    <span>{lastValidationMsg.text}</span>
                  </div>
                )}

                <div className="pt-2 border-t border-slate-800/80 space-y-1.5">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    Quick Historical Scenario Replays (Appends to History)
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                    {ORB_SCENARIO_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => handleRunPresetScenario(preset.id)}
                        className="text-left px-2.5 py-2 rounded-lg bg-[#080E1B] hover:bg-slate-800/80 border border-slate-800 hover:border-orange-500/40 transition-colors cursor-pointer"
                      >
                        <div className="text-[11px] font-semibold text-white truncate">
                          {preset.name}
                        </div>
                        <div className="text-[10px] text-slate-500 truncate mt-0.5">
                          {preset.symbol} · {preset.date}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </section>
          </div>

          {/* Previous Trades & P&L History Table */}
          <section className="bg-[#0B1221] border border-slate-800/90 rounded-xl overflow-hidden">
            <div className="px-4 py-3 bg-[#0F182B]/70 border-b border-slate-800/90 flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs sm:text-sm font-bold text-white">
                Previous Trades &amp; P&amp;L History ({trades.length})
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={trades.length === 0}
                  onClick={handleExportCsv}
                  className="px-2.5 py-1 rounded-lg bg-[#080E1B] hover:bg-slate-800 border border-slate-700 text-slate-200 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                >
                  <Download size={12} />
                  <span>CSV</span>
                </button>
                <button
                  type="button"
                  disabled={trades.length === 0 && !activeTrade}
                  onClick={handleResetTrades}
                  className="px-2.5 py-1 rounded-lg bg-[#080E1B] hover:bg-rose-500/15 border border-slate-700 hover:border-rose-500/35 text-slate-300 hover:text-rose-200 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                >
                  <RotateCcw size={12} />
                  <span>Clear</span>
                </button>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-[#080E1B] border-b border-slate-800 text-[11px] text-slate-400">
                    <th className="py-2.5 px-3">Date</th>
                    <th className="py-2.5 px-3">Time</th>
                    <th className="py-2.5 px-3">Setup</th>
                    <th className="py-2.5 px-3 text-right">Entry</th>
                    <th className="py-2.5 px-3 text-right">Exit</th>
                    <th className="py-2.5 px-3">Exit Reason</th>
                    <th className="py-2.5 px-3 text-right">Gross P&amp;L</th>
                    <th className="py-2.5 px-3 text-right">Net P&amp;L</th>
                    <th className="py-2.5 px-3 text-right">R-Multiple</th>
                    <th className="py-2.5 px-3 text-right">Cumulative P&amp;L</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {trades.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="py-8 px-4 text-center text-slate-500 text-xs">
                        No simulated trades logged yet. Run a scenario replay or open a custom sandbox trade above.
                      </td>
                    </tr>
                  ) : (
                    trades.map((t) => (
                      <tr key={t.id} className="hover:bg-[#0F182B]/60 transition-colors">
                        <td className="py-2.5 px-3 font-mono text-slate-300 whitespace-nowrap">{t.date}</td>
                        <td className="py-2.5 px-3 font-mono text-slate-400 whitespace-nowrap">
                          {t.time} → {t.exitTime}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-1 font-bold ${
                              t.setup === 'CE' ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {t.setup}
                          </span>
                          <span className="ml-1.5 text-slate-300">{t.symbol}</span>
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-200">
                          ₹{t.entry.toFixed(2)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-white">
                          ₹{t.exit.toFixed(2)}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                              t.exitReason === 'Active TSL'
                                ? 'bg-emerald-500/15 text-emerald-300'
                                : t.exitReason === 'Breakeven SL'
                                ? 'bg-sky-500/15 text-sky-300'
                                : t.exitReason === 'EOD'
                                ? 'bg-slate-700 text-slate-200'
                                : 'bg-rose-500/15 text-rose-300'
                            }`}
                          >
                            {t.exitReason}
                          </span>
                        </td>
                        <td
                          className={`py-2.5 px-3 text-right font-mono tabular-nums font-semibold ${
                            t.grossPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {formatInr(t.grossPnl, true)}
                        </td>
                        <td
                          className={`py-2.5 px-3 text-right font-mono tabular-nums font-bold ${
                            t.netPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {formatInr(t.netPnl, true)}
                        </td>
                        <td
                          className={`py-2.5 px-3 text-right font-mono tabular-nums font-bold ${
                            t.rMultiple >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {t.rMultiple >= 0 ? '+' : ''}
                          {t.rMultiple.toFixed(2)}R
                        </td>
                        <td
                          className={`py-2.5 px-3 text-right font-mono tabular-nums font-bold ${
                            t.cumulativePnl >= 0 ? 'text-emerald-300' : 'text-rose-300'
                          }`}
                        >
                          {formatInr(t.cumulativePnl, true)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* =================================================================
          TAB 2: RULEBOOK & CHECKLIST TABLE (PART 1)
      ================================================================= */}
      {innerTab === 'rulebook' && (
        <section className="bg-[#0B1221] border border-slate-800/90 rounded-xl overflow-hidden">
          <div className="px-4 py-3 bg-[#0F182B]/70 border-b border-slate-800/90">
            <h3 className="font-display text-sm font-bold text-white">
              Mechanical Rulebook &amp; Pre-Trade Checklist (CE &amp; PE)
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Zero discretion — every rule is deterministic and backtest-ready for NIFTY, BANKNIFTY, FINNIFTY, and liquid NSE F&amp;O stocks.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-[#080E1B] border-b border-slate-800 text-[11px] text-slate-400">
                  <th className="py-2.5 px-4 w-44">Category</th>
                  <th className="py-2.5 px-4">Bullish Setup (BUY CE)</th>
                  <th className="py-2.5 px-4">Bearish Setup (BUY PE)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 text-slate-200">
                <tr>
                  <td className="py-3 px-4 font-semibold text-orange-300">1. First 5m Candle</td>
                  <td className="py-3 px-4">09:15–09:20 IST candle is <strong>GREEN</strong> (Close &gt; Open). Mark High &amp; Low.</td>
                  <td className="py-3 px-4">09:15–09:20 IST candle is <strong>RED</strong> (Close &lt; Open). Mark High &amp; Low.</td>
                </tr>
                <tr>
                  <td className="py-3 px-4 font-semibold text-orange-300">2. Core Entry Trigger</td>
                  <td className="py-3 px-4">Price breaks <strong>above 9:20 High + buffer</strong> (NIFTY/FIN +3 pts, BNF +8 pts, Stock +0.05%).</td>
                  <td className="py-3 px-4">Price breaks <strong>below 9:20 Low - buffer</strong> (NIFTY/FIN -3 pts, BNF -8 pts, Stock -0.05%).</td>
                </tr>
                <tr>
                  <td className="py-3 px-4 font-semibold text-orange-300">3. Strike Selection</td>
                  <td className="py-3 px-4">ATM CE on Mon–Wed; <strong>ITM-1 CE</strong> on expiry day to curb Theta decay.</td>
                  <td className="py-3 px-4">ATM PE on Mon–Wed; <strong>ITM-1 PE</strong> on expiry day to curb Theta decay.</td>
                </tr>
                <tr>
                  <td className="py-3 px-4 font-semibold text-sky-300">4. Initial Stop-Loss (Shared)</td>
                  <td className="py-3 px-4" colSpan={2}>
                    Tighter of: (a) opposite end of 9:15–9:20 candle (delta-adjusted for option), OR (b) fixed <strong>20% cap on option premium</strong> (18% stocks).
                  </td>
                </tr>
                <tr>
                  <td className="py-3 px-4 font-semibold text-sky-300">5. 1R Breakeven Activation</td>
                  <td className="py-3 px-4" colSpan={2}>
                    Once trade reaches <strong>+1.0R</strong> favorable profit, move SL to <strong>Entry + Cost Buffer</strong> (~₹1–1.5 pts) covering brokerage &amp; slippage.
                  </td>
                </tr>
                <tr>
                  <td className="py-3 px-4 font-semibold text-sky-300">6. Active Step-Trailing</td>
                  <td className="py-3 px-4" colSpan={2}>
                    For every extra <strong>+0.5R</strong> move, ratchet SL forward by <strong>+0.5R</strong> (or prev 5m Low for CE / High for PE in swing mode).
                  </td>
                </tr>
                <tr>
                  <td className="py-3 px-4 font-semibold text-sky-300">7. One-Way Rule &amp; Exit</td>
                  <td className="py-3 px-4" colSpan={2}>
                    SL <strong>only tightens</strong> (strictly UP on option premium) and never widens. Exit immediately on TSL touch or <strong>15:15 IST EOD</strong>.
                  </td>
                </tr>
                <tr>
                  <td className="py-3 px-4 font-semibold text-rose-300">8. Invalidation &amp; Filters</td>
                  <td className="py-3 px-4" colSpan={2}>
                    Skip if: Doji (body &lt; 20% of range), abnormal gap (&gt; 1.2%), wide candle (range &gt; 0.55% NIFTY / 0.65% BNF), compressed range, or breakout after <strong>10:30 IST</strong>.
                  </td>
                </tr>
                <tr>
                  <td className="py-3 px-4 font-semibold text-rose-300">9. Opposite-Side Edge Case</td>
                  <td className="py-3 px-4">If price breaks <strong>9:20 Low first</strong> before High → CANCEL CE setup for the day.</td>
                  <td className="py-3 px-4">If price breaks <strong>9:20 High first</strong> before Low → CANCEL PE setup for the day.</td>
                </tr>
                <tr>
                  <td className="py-3 px-4 font-semibold text-emerald-300">10. Risk Management</td>
                  <td className="py-3 px-4" colSpan={2}>
                    Max <strong>2 trades/day</strong> · Daily max loss <strong>4% of capital</strong> · <strong>20-min cool-off</strong> after 2 consecutive losses · No averaging down · Avoid entries with bid-ask spread &gt; 1.5%.
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* =================================================================
          TAB 3: PSEUDOCODE (PART 2)
      ================================================================= */}
      {innerTab === 'pseudocode' && (
        <section className="bg-[#0B1221] border border-slate-800/90 rounded-xl overflow-hidden">
          <div className="px-4 py-3 bg-[#0F182B]/70 border-b border-slate-800/90 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setCodeLang('pine')}
                className={`px-3 py-1 rounded-lg text-xs font-semibold border cursor-pointer ${
                  codeLang === 'pine'
                    ? 'bg-orange-500/18 border-orange-500/45 text-orange-200'
                    : 'bg-[#080E1B] border-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                Pine Script v5 (TradingView)
              </button>
              <button
                type="button"
                onClick={() => setCodeLang('python')}
                className={`px-3 py-1 rounded-lg text-xs font-semibold border cursor-pointer ${
                  codeLang === 'python'
                    ? 'bg-orange-500/18 border-orange-500/45 text-orange-200'
                    : 'bg-[#080E1B] border-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                Python (Backtest Engine)
              </button>
            </div>
            <button
              type="button"
              onClick={handleCopyCode}
              className="px-3 py-1 rounded-lg bg-[#080E1B] hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              {copiedCode ? <Check size={13} className="text-emerald-400" /> : <Copy size={13} />}
              <span>{copiedCode ? 'Copied' : 'Copy Code'}</span>
            </button>
          </div>
          <pre className="p-4 overflow-x-auto text-[11px] leading-relaxed font-mono text-slate-200 bg-[#050914] max-h-[540px]">
            <code>{codeLang === 'pine' ? PINE_SCRIPT_V5_PSEUDOCODE : PYTHON_PSEUDOCODE}</code>
          </pre>
        </section>
      )}
    </div>
  );
};
