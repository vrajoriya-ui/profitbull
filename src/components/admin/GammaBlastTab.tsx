import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Clock,
  Layers,
  Power,
  RefreshCw,
  Save,
  Shield,
  Square,
  Terminal,
  Zap,
} from 'lucide-react';
import { PB_ICON_STROKE } from '../ui/PremiumIcon';
import {
  DEFAULT_GAMMA_BLAST_CONFIG,
  DEFAULT_GAMMA_BLAST_SYMBOLS,
  GAMMA_BLAST_ALL_INDICES,
  GAMMA_BLAST_BSE_INDICES,
  GAMMA_BLAST_INDEX_META,
  GAMMA_BLAST_NSE_INDICES,
  type GammaBlastCandle,
  type GammaBlastConfig,
  type GammaBlastIndexSymbol,
  type GammaBlastPosition,
  type GammaBlastStatusResponse,
} from '../../types/gammaBlast';
import { authFetch, safeJsonResponse } from '../../utils/authClient';
import {
  saveGammaBlastConfigToFirestore,
  subscribeGammaBlastConfig,
  subscribeGammaBlastPositions,
} from '../../services/gammaBlastFirestoreService';
import { formatInr, type ConfirmDialogState } from './AdminConsoleShared';

interface GammaBlastTabProps {
  onNotify?: (type: 'success' | 'error', text: string) => void;
  onSavedToast?: (text: string) => void;
  onConfirm?: (dialog: ConfirmDialogState) => void;
}

const SqueezeCandleChart: React.FC<{
  candles: GammaBlastCandle[];
  rangeHigh: number;
  rangeLow: number;
  symbol: GammaBlastIndexSymbol;
}> = ({ candles, rangeHigh, rangeLow, symbol }) => {
  if (!candles || candles.length === 0) {
    return (
      <div className="h-52 rounded-xl bg-[#070D19] border border-[#1E293B] flex flex-col items-center justify-center gap-2 text-center px-4">
        <Activity size={20} strokeWidth={PB_ICON_STROKE} className="text-slate-600" />
        <p className="text-xs font-medium text-slate-400">
          Waiting for live 5-min {symbol} candles
        </p>
        <p className="text-[11px] text-slate-500">
          Enable the engine during active broker session to stream squeeze range bands.
        </p>
      </div>
    );
  }

  const visible = candles.slice(-24);
  let minPrice = Math.min(...visible.map((c) => c.low));
  let maxPrice = Math.max(...visible.map((c) => c.high));
  if (rangeHigh > 0) maxPrice = Math.max(maxPrice, rangeHigh);
  if (rangeLow > 0 && Number.isFinite(rangeLow)) minPrice = Math.min(minPrice, rangeLow);
  const pad = Math.max(1, (maxPrice - minPrice) * 0.12);
  const yMin = minPrice - pad;
  const yMax = maxPrice + pad;
  const span = Math.max(0.01, yMax - yMin);

  const width = 460;
  const height = 196;
  const plotLeft = 8;
  const plotRight = width - 54;
  const plotTop = 10;
  const plotBottom = height - 16;
  const plotW = plotRight - plotLeft;
  const plotH = plotBottom - plotTop;
  const toY = (p: number) => plotTop + ((yMax - p) / span) * plotH;
  const stepX = plotW / Math.max(1, visible.length);
  const bodyW = Math.max(4, Math.min(12, stepX * 0.62));

  const showBand = rangeHigh > 0 && rangeLow > 0 && rangeHigh >= rangeLow;
  const bandTop = showBand ? toY(rangeHigh) : 0;
  const bandBottom = showBand ? toY(rangeLow) : 0;

  return (
    <div className="rounded-xl bg-[#070D19] border border-[#1E293B] p-2.5 overflow-hidden">
      <div className="flex items-center justify-between text-[10px] text-slate-400 mb-1.5 px-1">
        <span className="font-semibold text-slate-300">{symbol} · 5m Squeeze Chart</span>
        {showBand && (
          <span className="font-mono tabular-nums text-amber-300">
            Band: {rangeLow.toFixed(1)} – {rangeHigh.toFixed(1)}
          </span>
        )}
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-48 block">
        {/* Horizontal grid */}
        {[0, 0.33, 0.66, 1].map((t) => {
          const y = plotTop + t * plotH;
          const val = yMax - t * span;
          return (
            <g key={t}>
              <line x1={plotLeft} y1={y} x2={plotRight} y2={y} stroke="#1E293B" strokeWidth="1" />
              <text
                x={plotRight + 5}
                y={y + 3}
                fill="#64748B"
                fontSize="9"
                fontFamily="monospace"
              >
                {val.toFixed(0)}
              </text>
            </g>
          );
        })}

        {/* Squeeze range band */}
        {showBand && (
          <g>
            <rect
              x={plotLeft}
              y={bandTop}
              width={plotW}
              height={Math.max(1, bandBottom - bandTop)}
              fill="rgba(245, 158, 11, 0.08)"
            />
            <line
              x1={plotLeft}
              y1={bandTop}
              x2={plotRight}
              y2={bandTop}
              stroke="#F59E0B"
              strokeWidth="1"
              strokeDasharray="4 3"
            />
            <line
              x1={plotLeft}
              y1={bandBottom}
              x2={plotRight}
              y2={bandBottom}
              stroke="#F59E0B"
              strokeWidth="1"
              strokeDasharray="4 3"
            />
          </g>
        )}

        {/* Candles */}
        {visible.map((c, idx) => {
          const cx = plotLeft + idx * stepX + stepX / 2;
          const isBull = c.close >= c.open;
          const color = isBull ? '#10B981' : '#EF4444';
          const yHigh = toY(c.high);
          const yLow = toY(c.low);
          const yOpen = toY(c.open);
          const yClose = toY(c.close);
          const rectTop = Math.min(yOpen, yClose);
          const rectH = Math.max(2, Math.abs(yClose - yOpen));
          return (
            <g key={`${c.timestamp}-${idx}`}>
              <line x1={cx} y1={yHigh} x2={cx} y2={yLow} stroke={color} strokeWidth="1.2" />
              <rect
                x={cx - bodyW / 2}
                y={rectTop}
                width={bodyW}
                height={rectH}
                fill={color}
                rx="1"
              />
            </g>
          );
        })}
      </svg>
    </div>
  );
};

export const GammaBlastTab: React.FC<GammaBlastTabProps> = ({
  onNotify,
  onSavedToast,
  onConfirm,
}) => {
  const [config, setConfig] = useState<GammaBlastConfig>({
    ...DEFAULT_GAMMA_BLAST_CONFIG,
    symbols: { ...DEFAULT_GAMMA_BLAST_SYMBOLS },
    liveLogs: [],
  });
  const [statusData, setStatusData] = useState<GammaBlastStatusResponse | null>(null);
  const [firestorePositions, setFirestorePositions] = useState<GammaBlastPosition[]>([]);
  const [viewIndex, setViewIndex] = useState<GammaBlastIndexSymbol>('NIFTY');
  const [saving, setSaving] = useState(false);
  const [busyAction, setBusyAction] = useState<'toggle' | 'square-off' | 'stop' | null>(null);
  const [dirty, setDirty] = useState(false);

  const fetchStatus = useCallback(async () => {
    try {
      const res = await authFetch('/api/gamma-blast/status', { method: 'GET' });
      const data = await safeJsonResponse<GammaBlastStatusResponse>(res);
      if (data?.success) {
        setStatusData(data);
        if (!dirty && data.config) {
          setConfig(data.config);
        }
      }
    } catch {
      // Transient polling error ignored silently
    }
  }, [dirty]);

  // Direct Firestore listeners (isolated collection/doc)
  useEffect(() => {
    const unsubCfg = subscribeGammaBlastConfig(
      (nextCfg) => {
        if (!dirty) {
          setConfig(nextCfg);
        }
      },
      () => {
        // Fallback to backend polling seamlessly
      }
    );
    const unsubPos = subscribeGammaBlastPositions((positions) => {
      setFirestorePositions(positions.filter((p) => p.strategyTag === 'GAMMA_BLAST'));
    });
    return () => {
      unsubCfg();
      unsubPos();
    };
  }, [dirty]);

  // Poll backend engine for live squeeze scan metrics & expiry DTE badges
  useEffect(() => {
    void fetchStatus();
    const id = window.setInterval(() => {
      void fetchStatus();
    }, 5000);
    return () => window.clearInterval(id);
  }, [fetchStatus]);

  // Automatically follow prioritized nearest-expiry index when Auto-Select is enabled
  useEffect(() => {
    if (statusData?.selectedScanIndex && config.autoSelectNearestExpiry) {
      setViewIndex(statusData.selectedScanIndex);
    }
  }, [statusData?.selectedScanIndex, config.autoSelectNearestExpiry]);

  const activePosition = useMemo<GammaBlastPosition | null>(() => {
    const fromBackend = statusData?.positions?.find(
      (p) => p.strategyTag === 'GAMMA_BLAST' && (p.status === 'OPEN' || p.status === 'CLOSING')
    );
    if (fromBackend) return fromBackend;
    return (
      firestorePositions.find(
        (p) => p.strategyTag === 'GAMMA_BLAST' && (p.status === 'OPEN' || p.status === 'CLOSING')
      ) || null
    );
  }, [statusData?.positions, firestorePositions]);

  const recentClosed = useMemo<GammaBlastPosition[]>(() => {
    if (statusData?.recentClosedPositions?.length) {
      return statusData.recentClosedPositions.filter((p) => p.strategyTag === 'GAMMA_BLAST');
    }
    return firestorePositions
      .filter((p) => p.strategyTag === 'GAMMA_BLAST' && p.status === 'CLOSED')
      .slice(0, 6);
  }, [statusData?.recentClosedPositions, firestorePositions]);

  const persistConfig = async (nextCfg: GammaBlastConfig, toastLabel: string) => {
    setSaving(true);
    try {
      let firestoreOk = false;
      try {
        await saveGammaBlastConfigToFirestore(nextCfg);
        firestoreOk = true;
      } catch {
        // Backend sync will still persist via Admin SDK
      }

      const res = await authFetch('/api/gamma-blast/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(nextCfg),
      });
      const json = await safeJsonResponse<{
        success?: boolean;
        config?: GammaBlastConfig;
        status?: GammaBlastStatusResponse;
        error?: string;
      }>(res);

      if (!json?.success && !firestoreOk) {
        throw new Error(json?.error || 'Failed to save Gamma Blast configuration');
      }

      if (json?.config) setConfig(json.config);
      if (json?.status) setStatusData(json.status);
      setDirty(false);
      onSavedToast?.(toastLabel);
      onNotify?.('success', toastLabel);
    } catch (err: any) {
      onNotify?.('error', err?.message || 'Could not save Gamma Blast settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleMaster = async () => {
    setBusyAction('toggle');
    try {
      const next: GammaBlastConfig = { ...config, enabled: !config.enabled };
      setConfig(next);
      await persistConfig(
        next,
        next.enabled ? 'Gamma Blast Engine Armed' : 'Gamma Blast Engine Stopped'
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    await persistConfig(config, 'Gamma Blast Settings Saved');
  };

  const executeSquareOff = async () => {
    setBusyAction('square-off');
    try {
      const res = await authFetch('/api/gamma-blast/square-off', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'Manual Emergency Square-Off (Gamma Blast Only)' }),
      });
      const json = await safeJsonResponse<{
        success?: boolean;
        closedCount?: number;
        failedCount?: number;
        details?: string[];
        status?: GammaBlastStatusResponse;
        error?: string;
      }>(res);
      if (json?.status) setStatusData(json.status);
      if (json?.success) {
        const msg =
          (json.closedCount || 0) > 0
            ? `Squared off ${json.closedCount} GAMMA_BLAST position(s).`
            : 'No open GAMMA_BLAST positions to square off.';
        onNotify?.('success', msg);
        onSavedToast?.(msg);
      } else {
        onNotify?.('error', json?.error || json?.details?.join(' | ') || 'Square-off failed.');
      }
    } catch (err: any) {
      onNotify?.('error', err?.message || 'Square-off request failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSquareOffClick = () => {
    if (onConfirm) {
      onConfirm({
        title: 'Square Off Gamma Blast Only',
        message:
          'This immediately sends a MARKET SELL order for all open positions tagged strategyTag = GAMMA_BLAST. TradingView and other strategy positions will NOT be affected.',
        confirmLabel: 'Square Off Gamma Positions',
        tone: 'danger',
        onConfirm: executeSquareOff,
      });
    } else {
      void executeSquareOff();
    }
  };

  const handleForceStop = async () => {
    setBusyAction('stop');
    try {
      const res = await authFetch('/api/gamma-blast/stop', { method: 'POST' });
      const json = await safeJsonResponse<{
        success?: boolean;
        config?: GammaBlastConfig;
        status?: GammaBlastStatusResponse;
        error?: string;
      }>(res);
      if (json?.config) setConfig(json.config);
      if (json?.status) setStatusData(json.status);
      setDirty(false);
      if (json?.success) {
        onNotify?.('success', 'Gamma Blast Engine force-stopped (enabled = false).');
        onSavedToast?.('Engine Force Stopped');
      } else {
        onNotify?.('error', json?.error || 'Force stop failed.');
      }
    } catch (err: any) {
      onNotify?.('error', err?.message || 'Force stop failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const engineState = statusData?.engineState || (config.enabled ? 'WAITING_WINDOW' : 'STOPPED');
  const statusPill = useMemo(() => {
    switch (engineState) {
      case 'SCANNING':
        return {
          text: 'ENGINE ACTIVE • SCANNING',
          cls: 'bg-[#10B981]/15 border-[#10B981]/50 text-[#10B981]',
          dot: 'bg-[#10B981] animate-pulse',
        };
      case 'POSITION_OPEN':
        return {
          text: 'POSITION OPEN • TRAILING',
          cls: 'bg-amber-500/15 border-amber-500/50 text-amber-300',
          dot: 'bg-amber-400 animate-pulse',
        };
      case 'WAITING_WINDOW':
        return {
          text: `ARMED • WINDOW ${config.timeWindowStart}–${config.timeWindowEnd}`,
          cls: 'bg-sky-500/15 border-sky-500/40 text-sky-300',
          dot: 'bg-sky-400',
        };
      case 'HALTED':
        return {
          text: 'HALTED • FAIL-CLOSED',
          cls: 'bg-red-500/15 border-red-500/40 text-red-300',
          dot: 'bg-red-400',
        };
      default:
        return {
          text: 'STOPPED',
          cls: 'bg-slate-800 border-slate-700 text-slate-300',
          dot: 'bg-slate-500',
        };
    }
  }, [engineState, config.timeWindowStart, config.timeWindowEnd]);

  const currentSnap = statusData?.snapshots?.[viewIndex] || null;
  const squeezeRatio = currentSnap?.rangeRatio ?? 0;
  const squeezePct = Math.min(100, Math.round((squeezeRatio / 5) * 100));
  const volMult = currentSnap?.volumeMultiplier ?? 0;
  const volThreshold = config.volumeSpikeMultiplier || 1.8;
  const liveLogs = statusData?.config?.liveLogs?.length ? statusData.config.liveLogs : config.liveLogs;

  const updateField = <K extends keyof GammaBlastConfig>(key: K, value: GammaBlastConfig[K]) => {
    setDirty(true);
    setConfig((prev) => ({ ...prev, [key]: value }));
  };

  return (
    <div className="space-y-4">
      {/* Top Bar */}
      <div className="rounded-2xl bg-[#131A26] border border-[#1E293B] p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-start sm:items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/40 text-amber-400 flex items-center justify-center shrink-0">
            <Zap size={20} strokeWidth={PB_ICON_STROKE} />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-bold text-white tracking-tight">
                Gamma Blast Engine
              </h2>
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md border text-[10px] font-mono font-bold tracking-wide ${statusPill.cls}`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${statusPill.dot}`} />
                {statusPill.text}
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-0.5 truncate">
              {statusData?.config?.statusMessage || config.statusMessage}
              {statusData?.istTime ? ` · ${statusData.istTime} IST` : ''}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => void fetchStatus()}
            className="min-h-[38px] px-3 rounded-xl bg-[#0B0F19] border border-[#1E293B] hover:border-slate-600 text-slate-300 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors"
            title="Refresh live Gamma Blast status"
          >
            <RefreshCw size={14} strokeWidth={PB_ICON_STROKE} />
            <span className="hidden sm:inline">Refresh</span>
          </button>

          <button
            type="button"
            disabled={busyAction === 'toggle' || saving}
            onClick={() => void handleToggleMaster()}
            className={`min-h-[38px] px-4 rounded-xl text-xs font-bold inline-flex items-center gap-2 cursor-pointer transition-colors border ${
              config.enabled
                ? 'bg-[#10B981] hover:bg-emerald-400 text-slate-950 border-emerald-400'
                : 'bg-[#0B0F19] hover:bg-slate-800 text-slate-200 border-[#1E293B]'
            }`}
          >
            <Power size={14} strokeWidth={PB_ICON_STROKE} />
            <span>{config.enabled ? 'ENGINE ON' : 'ENGINE OFF'}</span>
          </button>
        </div>
      </div>

      {/* 3-Column Single-Screen Responsive Grid */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        {/* LEFT COLUMN: Master Settings & Dedicated Risk */}
        <form
          onSubmit={handleSaveSettings}
          className="xl:col-span-4 rounded-2xl bg-[#131A26] border border-[#1E293B] p-4 space-y-4"
        >
          <div className="flex items-center justify-between border-b border-[#1E293B] pb-2.5">
            <div className="flex items-center gap-2">
              <Shield size={16} strokeWidth={PB_ICON_STROKE} className="text-[#10B981]" />
              <h3 className="text-sm font-semibold text-white">Master Settings &amp; Risk</h3>
            </div>
            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-[#0B0F19] border border-[#1E293B] text-slate-300">
              ISOLATED
            </span>
          </div>

          {/* Daily Attempts & Window */}
          <div className="grid grid-cols-2 gap-2.5">
            <div className="p-2.5 rounded-xl bg-[#0B0F19] border border-[#1E293B]">
              <label className="text-[10px] font-medium text-slate-400 block">
                Max Daily Attempts
              </label>
              <div className="flex items-center justify-between gap-2 mt-1">
                <input
                  type="number"
                  min={1}
                  max={20}
                  step="1"
                  value={config.maxDailyAttempts}
                  onChange={(e) =>
                    updateField('maxDailyAttempts', Math.max(1, Math.min(20, Number(e.target.value) || 1)))
                  }
                  className="w-16 bg-[#070D19] border border-[#1E293B] rounded-lg px-2 py-1 text-xs font-mono text-white focus:outline-none focus:border-[#10B981]"
                />
                <span className="text-[11px] font-mono tabular-nums text-amber-300">
                  Used: {statusData?.config?.dailyAttemptsUsed ?? config.dailyAttemptsUsed}/{config.maxDailyAttempts}
                </span>
              </div>
            </div>

            <div className="p-2.5 rounded-xl bg-[#0B0F19] border border-[#1E293B]">
              <label className="text-[10px] font-medium text-slate-400 flex items-center gap-1">
                <Clock size={11} /> Hard Square-Off (IST)
              </label>
              <input
                type="text"
                value={config.hardSquareOffTime}
                onChange={(e) => updateField('hardSquareOffTime', e.target.value)}
                placeholder="15:12"
                className="w-full mt-1 bg-[#070D19] border border-[#1E293B] rounded-lg px-2 py-1 text-xs font-mono text-white focus:outline-none focus:border-[#10B981]"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div className="p-2.5 rounded-xl bg-[#0B0F19] border border-[#1E293B]">
              <label className="text-[10px] font-medium text-slate-400 block">
                Window Start (IST)
              </label>
              <input
                type="text"
                value={config.timeWindowStart}
                onChange={(e) => updateField('timeWindowStart', e.target.value)}
                placeholder="13:15"
                className="w-full mt-1 bg-[#070D19] border border-[#1E293B] rounded-lg px-2 py-1 text-xs font-mono text-white focus:outline-none focus:border-[#10B981]"
              />
            </div>
            <div className="p-2.5 rounded-xl bg-[#0B0F19] border border-[#1E293B]">
              <label className="text-[10px] font-medium text-slate-400 block">
                Window End (IST)
              </label>
              <input
                type="text"
                value={config.timeWindowEnd}
                onChange={(e) => updateField('timeWindowEnd', e.target.value)}
                placeholder="14:45"
                className="w-full mt-1 bg-[#070D19] border border-[#1E293B] rounded-lg px-2 py-1 text-xs font-mono text-white focus:outline-none focus:border-[#10B981]"
              />
            </div>
          </div>

          {/* Near-Expiry Index Selector (All 8 NSE/BSE Indices) */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-slate-300">
                Near-Expiry Index Selector
              </span>
              <button
                type="button"
                onClick={() =>
                  updateField('autoSelectNearestExpiry', !config.autoSelectNearestExpiry)
                }
                aria-pressed={config.autoSelectNearestExpiry}
                className={`px-2 py-0.5 rounded-md border text-[10px] font-mono font-bold cursor-pointer transition-colors ${
                  config.autoSelectNearestExpiry
                    ? 'bg-[#10B981]/15 border-[#10B981]/45 text-[#10B981]'
                    : 'bg-[#0B0F19] border-[#1E293B] text-slate-400'
                }`}
              >
                Auto-Select: {config.autoSelectNearestExpiry ? 'ON' : 'OFF'}
              </button>
            </div>

            {(
              [
                { label: 'NSE (NFO)', list: GAMMA_BLAST_NSE_INDICES },
                { label: 'BSE (BFO)', list: GAMMA_BLAST_BSE_INDICES },
              ] as const
            ).map((group) => (
              <div key={group.label} className="space-y-1.5">
                <div className="flex items-center justify-between px-0.5">
                  <span className="text-[10px] font-mono font-bold tracking-wider text-slate-400 uppercase">
                    {group.label}
                  </span>
                  <span className="text-[9px] font-mono text-slate-500">
                    {group.label.startsWith('NSE') ? 'Tue Expiry' : 'Thu Expiry'}
                  </span>
                </div>
                <div className="space-y-1">
                  {group.list.map((sym) => {
                    const meta = GAMMA_BLAST_INDEX_META[sym];
                    const checked = Boolean(config.symbols[sym]);
                    const exp = statusData?.expiryMap?.[sym];
                    const isToday = Boolean(exp?.isTodayExpiry);
                    const isTarget =
                      Boolean(statusData?.tiedTargetIndices?.includes(sym)) && checked;
                    return (
                      <label
                        key={sym}
                        className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl border cursor-pointer transition-colors ${
                          isTarget
                            ? 'bg-amber-500/10 border-amber-500/50 text-white'
                            : checked
                            ? 'bg-[#10B981]/10 border-[#10B981]/40 text-white'
                            : 'bg-[#0B0F19] border-[#1E293B] text-slate-400'
                        }`}
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) =>
                              updateField('symbols', {
                                ...config.symbols,
                                [sym]: e.target.checked,
                              })
                            }
                            className="accent-[#10B981] w-3.5 h-3.5 cursor-pointer shrink-0"
                          />
                          <span className="min-w-0">
                            <span className="text-xs font-semibold block leading-tight truncate">
                              {meta.label}
                            </span>
                            <span className="text-[9px] font-mono text-slate-500 block leading-tight">
                              {meta.scheduleLabel}
                            </span>
                          </span>
                        </span>
                        <span
                          className={`text-[10px] font-mono px-1.5 py-0.5 rounded shrink-0 whitespace-nowrap ${
                            isToday
                              ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40 font-bold'
                              : isTarget
                              ? 'bg-[#10B981]/15 text-[#10B981] border border-[#10B981]/40 font-semibold'
                              : 'bg-[#070D19] text-slate-300 border border-[#1E293B]'
                          }`}
                        >
                          {exp?.badgeText || 'Loading...'}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>

          {/* Dedicated Gamma Engine Lot Selection */}
          <div className="p-3 rounded-xl bg-[#0B0F19] border border-amber-500/30 space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold text-white flex items-center gap-1.5">
                <Layers size={14} className="text-amber-400" />
                Gamma Engine Lot Selection
              </label>
              <input
                type="number"
                min={1}
                max={500}
                step="1"
                value={config.lots}
                onChange={(e) =>
                  updateField('lots', Math.max(1, Math.min(500, Math.round(Number(e.target.value) || 1))))
                }
                className="w-20 bg-[#070D19] border border-amber-500/40 rounded-lg px-2.5 py-1 text-xs font-mono font-bold text-amber-300 text-right focus:outline-none focus:border-amber-400"
              />
            </div>
            <p className="text-[11px] text-amber-300/80">
              Applies only to Gamma Blast trades (ignores global lot settings).
            </p>
          </div>

          {/* Dedicated SL & Trailing Settings */}
          <div className="space-y-2.5">
            <span className="text-[11px] font-semibold text-slate-300 block">
              Dedicated SL &amp; Trailing Settings (Upward-Only Ratchet)
            </span>
            <div className="grid grid-cols-2 gap-2.5">
              <div className="p-2.5 rounded-xl bg-[#0B0F19] border border-[#1E293B]">
                <label className="text-[10px] text-slate-400 block">Initial SL %</label>
                <input
                  type="number"
                  min={1}
                  max={90}
                  step="any"
                  value={config.gammaInitialSlPercent}
                  onChange={(e) =>
                    updateField('gammaInitialSlPercent', Number(e.target.value) || 25)
                  }
                  className="w-full mt-1 bg-[#070D19] border border-[#1E293B] rounded-lg px-2 py-1 text-xs font-mono text-white focus:outline-none focus:border-[#10B981]"
                />
              </div>
              <div className="p-2.5 rounded-xl bg-[#0B0F19] border border-[#1E293B]">
                <label className="text-[10px] text-slate-400 block">Breakeven Trigger %</label>
                <input
                  type="number"
                  min={1}
                  max={500}
                  step="any"
                  value={config.gammaBreakevenTriggerPercent}
                  onChange={(e) =>
                    updateField('gammaBreakevenTriggerPercent', Number(e.target.value) || 25)
                  }
                  className="w-full mt-1 bg-[#070D19] border border-[#1E293B] rounded-lg px-2 py-1 text-xs font-mono text-white focus:outline-none focus:border-[#10B981]"
                />
              </div>
              <div className="p-2.5 rounded-xl bg-[#0B0F19] border border-[#1E293B]">
                <label className="text-[10px] text-slate-400 block">Trail Start Profit %</label>
                <input
                  type="number"
                  min={1}
                  max={500}
                  step="any"
                  value={config.gammaTrailStartPercent}
                  onChange={(e) =>
                    updateField('gammaTrailStartPercent', Number(e.target.value) || 50)
                  }
                  className="w-full mt-1 bg-[#070D19] border border-[#1E293B] rounded-lg px-2 py-1 text-xs font-mono text-white focus:outline-none focus:border-[#10B981]"
                />
              </div>
              <div className="p-2.5 rounded-xl bg-[#0B0F19] border border-[#1E293B]">
                <label className="text-[10px] text-slate-400 block">Trail Gap from Peak %</label>
                <input
                  type="number"
                  min={1}
                  max={90}
                  step="any"
                  value={config.gammaTrailGapPercent}
                  onChange={(e) =>
                    updateField('gammaTrailGapPercent', Number(e.target.value) || 20)
                  }
                  className="w-full mt-1 bg-[#070D19] border border-[#1E293B] rounded-lg px-2 py-1 text-xs font-mono text-white focus:outline-none focus:border-[#10B981]"
                />
              </div>
            </div>
          </div>

          {/* Execution Type */}
          <div className="px-3 py-2 rounded-xl bg-[#0B0F19] border border-[#1E293B] flex items-center justify-between text-xs">
            <span className="text-slate-400">Execution Type</span>
            <span className="font-mono font-semibold text-emerald-300">
              Buffered Limit Order (+{config.entryBufferPercent}%)
            </span>
          </div>

          <button
            type="submit"
            disabled={saving}
            className="w-full min-h-[40px] rounded-xl bg-[#10B981] hover:bg-emerald-400 disabled:opacity-60 text-slate-950 text-xs font-bold inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
          >
            <Save size={14} strokeWidth={PB_ICON_STROKE} />
            <span>{saving ? 'Saving to Firestore...' : dirty ? 'Save Gamma Blast Settings *' : 'Save Gamma Blast Settings'}</span>
          </button>
        </form>

        {/* MIDDLE COLUMN: Live Squeeze Scan */}
        <div className="xl:col-span-4 rounded-2xl bg-[#131A26] border border-[#1E293B] p-4 space-y-4">
          <div className="space-y-2.5 border-b border-[#1E293B] pb-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Activity size={16} strokeWidth={PB_ICON_STROKE} className="text-amber-400" />
                <h3 className="text-sm font-semibold text-white">Live Squeeze Scan</h3>
              </div>
              <span className="text-[10px] font-mono text-slate-400">
                {config.autoSelectNearestExpiry ? 'AUTO NEAREST' : 'MANUAL'}
              </span>
            </div>

            {/* Highlighted Nearest-Expiry Target Banner */}
            <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/40 flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[10px] font-mono uppercase tracking-wide text-amber-300/90">
                  Active Target Expiry
                </p>
                <p className="text-xs font-bold text-white font-mono truncate">
                  {GAMMA_BLAST_INDEX_META[statusData?.selectedScanIndex || 'NIFTY']?.label ||
                    config.activeTargetIndex ||
                    'NIFTY'}
                  {statusData?.activeTargetExpiry || config.activeTargetExpiry
                    ? ` • ${statusData?.activeTargetExpiry || config.activeTargetExpiry}`
                    : ''}
                </p>
                {statusData?.tiedTargetIndices && statusData.tiedTargetIndices.length > 1 && (
                  <p className="text-[10px] font-mono text-amber-200/80 mt-0.5 truncate">
                    Scanning tied expiry: {statusData.tiedTargetIndices.map((s) => GAMMA_BLAST_INDEX_META[s].shortLabel).join(' > ')}
                  </p>
                )}
              </div>
              <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-amber-500/20 text-amber-200 border border-amber-500/40 shrink-0">
                {statusData?.expiryMap?.[statusData?.selectedScanIndex || 'NIFTY']?.badgeText ||
                  'Pending'}
              </span>
            </div>

            {/* 8-Index Switcher Pills */}
            <div className="flex flex-wrap items-center gap-1">
              {GAMMA_BLAST_ALL_INDICES.map((sym) => {
                const meta = GAMMA_BLAST_INDEX_META[sym];
                const isTied = Boolean(statusData?.tiedTargetIndices?.includes(sym));
                return (
                  <button
                    key={sym}
                    type="button"
                    onClick={() => setViewIndex(sym)}
                    className={`px-2 py-0.5 rounded text-[10px] font-mono font-semibold cursor-pointer transition-colors border ${
                      viewIndex === sym
                        ? 'bg-amber-500/20 text-amber-300 border-amber-500/50'
                        : isTied
                        ? 'bg-[#10B981]/10 text-[#10B981] border-[#10B981]/35 hover:text-white'
                        : 'bg-[#0B0F19] text-slate-400 border-[#1E293B] hover:text-white'
                    }`}
                  >
                    {meta.shortLabel}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Squeeze Ratio Progress Bar */}
          <div className="p-3 rounded-xl bg-[#0B0F19] border border-[#1E293B] space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-400">
                {config.squeezeLookbackCandles}-Candle Range vs 20-Avg
              </span>
              <span
                className={`font-mono font-bold tabular-nums ${
                  currentSnap?.isSqueezed ? 'text-[#10B981]' : 'text-slate-300'
                }`}
              >
                {squeezeRatio.toFixed(2)}x / 3.50x
              </span>
            </div>
            <div className="h-2.5 rounded-full bg-[#070D19] border border-[#1E293B] overflow-hidden">
              <div
                className={`h-full transition-all duration-300 ${
                  currentSnap?.isSqueezed ? 'bg-[#10B981]' : 'bg-amber-500'
                }`}
                style={{ width: `${squeezePct}%` }}
              />
            </div>
            <div className="flex items-center justify-between text-[11px] font-mono text-slate-400 tabular-nums">
              <span>Range: {(currentSnap?.squeezeRange ?? 0).toFixed(1)}</span>
              <span>Avg20: {(currentSnap?.avgRange20 ?? 0).toFixed(1)}</span>
              <span
                className={
                  currentSnap?.isSqueezed ? 'text-[#10B981] font-bold' : 'text-slate-500'
                }
              >
                {currentSnap?.isSqueezed ? 'SQUEEZED' : 'NO SQUEEZE'}
              </span>
            </div>
          </div>

          {/* Volume Multiplier Readout */}
          <div className="grid grid-cols-2 gap-2.5">
            <div className="p-3 rounded-xl bg-[#0B0F19] border border-[#1E293B]">
              <span className="text-[10px] text-slate-400 block">Volume Multiplier</span>
              <div className="flex items-baseline gap-1.5 mt-1">
                <span
                  className={`text-lg font-mono font-bold tabular-nums ${
                    volMult >= volThreshold ? 'text-[#10B981]' : 'text-white'
                  }`}
                >
                  {volMult.toFixed(2)}x
                </span>
                <span className="text-[10px] font-mono text-slate-500">
                  req ≥ {volThreshold.toFixed(1)}x
                </span>
              </div>
              <p className="text-[10px] font-mono text-slate-500 mt-0.5 tabular-nums">
                Vol: {(currentSnap?.volumeCurrent ?? 0).toLocaleString('en-IN')}
              </p>
            </div>

            <div className="p-3 rounded-xl bg-[#0B0F19] border border-[#1E293B]">
              <span className="text-[10px] text-slate-400 block">Spot / Target Strike</span>
              <div className="text-lg font-mono font-bold tabular-nums text-white mt-1">
                {currentSnap?.spotLtp ? currentSnap.spotLtp.toFixed(1) : '—'}
              </div>
              <p className="text-[10px] font-mono text-slate-400 mt-0.5 truncate">
                {currentSnap?.candidateSymbol || 'Awaiting live scan'}
              </p>
            </div>
          </div>

          {/* Breakout Status Box */}
          <div
            className={`p-3 rounded-xl border flex items-center justify-between ${
              currentSnap?.breakoutState === 'BULLISH_CE'
                ? 'bg-[#10B981]/12 border-[#10B981]/50 text-[#10B981]'
                : currentSnap?.breakoutState === 'BEARISH_PE'
                ? 'bg-red-500/12 border-red-500/50 text-red-300'
                : 'bg-[#0B0F19] border-[#1E293B] text-slate-300'
            }`}
          >
            <div className="flex items-center gap-2">
              {currentSnap?.breakoutState === 'BULLISH_CE' ? (
                <ArrowUpRight size={18} />
              ) : currentSnap?.breakoutState === 'BEARISH_PE' ? (
                <ArrowDownRight size={18} />
              ) : (
                <Clock size={16} className="text-slate-500" />
              )}
              <div>
                <p className="text-xs font-bold">
                  {currentSnap?.breakoutState === 'BULLISH_CE'
                    ? 'BULLISH CE BREAKOUT'
                    : currentSnap?.breakoutState === 'BEARISH_PE'
                    ? 'BEARISH PE BREAKOUT'
                    : 'BREAKOUT WATCHING'}
                </p>
                <p className="text-[10px] font-mono opacity-80">
                  Close: {(currentSnap?.lastClose ?? 0).toFixed(1)} · Window {config.timeWindowStart}–{config.timeWindowEnd} IST
                </p>
              </div>
            </div>
            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-black/25">
              {statusData?.sessionReady ? 'LIVE FEED' : 'SESSION IDLE'}
            </span>
          </div>

          {/* 5-Minute Candle Chart */}
          <SqueezeCandleChart
            candles={currentSnap?.candles || []}
            rangeHigh={currentSnap?.rangeHigh || 0}
            rangeLow={currentSnap?.rangeLow || 0}
            symbol={viewIndex}
          />
        </div>

        {/* RIGHT COLUMN: Active Gamma Positions & Safety Controls */}
        <div className="xl:col-span-4 rounded-2xl bg-[#131A26] border border-[#1E293B] p-4 space-y-4">
          <div className="flex items-center justify-between border-b border-[#1E293B] pb-2.5">
            <div className="flex items-center gap-2">
              <Zap size={16} strokeWidth={PB_ICON_STROKE} className="text-emerald-400" />
              <h3 className="text-sm font-semibold text-white">Active Gamma Position</h3>
            </div>
            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-[#0B0F19] border border-[#1E293B] text-emerald-300">
              GAMMA_BLAST
            </span>
          </div>

          {/* Active Position Card */}
          {activePosition ? (
            <div className="p-3.5 rounded-xl bg-[#0B0F19] border border-emerald-500/35 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-bold text-white font-mono truncate">
                    {activePosition.tradingsymbol}
                  </p>
                  <p className="text-[11px] text-slate-400 font-mono">
                    {activePosition.exchange} · {activePosition.lots} lot ({activePosition.quantity} qty) · {activePosition.dte} DTE
                  </p>
                </div>
                <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/40 shrink-0">
                  {activePosition.trailingStage}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="p-2 rounded-lg bg-[#070D19] border border-[#1E293B]">
                  <span className="text-[10px] text-slate-400 block">Entry</span>
                  <span className="font-mono font-semibold text-white tabular-nums">
                    ₹{activePosition.entryPrice.toFixed(2)}
                  </span>
                </div>
                <div className="p-2 rounded-lg bg-[#070D19] border border-[#1E293B]">
                  <span className="text-[10px] text-slate-400 block">Live LTP</span>
                  <span className="font-mono font-semibold text-white tabular-nums">
                    ₹{activePosition.currentLtp.toFixed(2)}
                  </span>
                </div>
                <div className="p-2 rounded-lg bg-[#070D19] border border-[#1E293B]">
                  <span className="text-[10px] text-slate-400 block">Initial SL</span>
                  <span className="font-mono font-semibold text-red-300 tabular-nums">
                    ₹{activePosition.initialSl.toFixed(2)}
                  </span>
                </div>
                <div className="p-2 rounded-lg bg-[#070D19] border border-[#1E293B]">
                  <span className="text-[10px] text-slate-400 block">Trailing SL (Floor)</span>
                  <span className="font-mono font-bold text-[#10B981] tabular-nums">
                    ₹{activePosition.currentSl.toFixed(2)}
                  </span>
                </div>
                <div className="p-2 rounded-lg bg-[#070D19] border border-[#1E293B]">
                  <span className="text-[10px] text-slate-400 block">Unrealized P&amp;L</span>
                  <span
                    className={`font-mono font-bold tabular-nums ${
                      activePosition.pnl >= 0 ? 'text-[#10B981]' : 'text-red-400'
                    }`}
                  >
                    {formatInr(activePosition.pnl, true)} ({activePosition.pnlPercent >= 0 ? '+' : ''}
                    {activePosition.pnlPercent.toFixed(1)}%)
                  </span>
                </div>
                <div className="p-2 rounded-lg bg-[#070D19] border border-[#1E293B]">
                  <span className="text-[10px] text-slate-400 block">Peak Profit</span>
                  <span className="font-mono font-bold text-amber-300 tabular-nums">
                    {formatInr(activePosition.peakProfit, true)}
                  </span>
                </div>
              </div>
            </div>
          ) : (
            <div className="p-5 rounded-xl bg-[#0B0F19] border border-[#1E293B] text-center space-y-1.5">
              <Zap size={20} strokeWidth={PB_ICON_STROKE} className="text-slate-600 mx-auto" />
              <p className="text-xs font-medium text-slate-300">No Active GAMMA_BLAST Position</p>
              <p className="text-[11px] text-slate-500">
                Filtered strictly to strategyTag = &quot;GAMMA_BLAST&quot;.
              </p>
            </div>
          )}

          {/* Safety Buttons */}
          <div className="space-y-2">
            <button
              type="button"
              disabled={busyAction === 'square-off'}
              onClick={handleSquareOffClick}
              className="w-full min-h-[42px] px-3 rounded-xl bg-red-600 hover:bg-red-500 disabled:opacity-60 text-white text-xs font-bold inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
            >
              <AlertOctagon size={15} strokeWidth={PB_ICON_STROKE} />
              <span>
                {busyAction === 'square-off'
                  ? 'Squaring Off Gamma Positions...'
                  : 'Manual Emergency Square-Off (Gamma Blast Only)'}
              </span>
            </button>

            <button
              type="button"
              disabled={busyAction === 'stop'}
              onClick={() => void handleForceStop()}
              className="w-full min-h-[40px] px-3 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 disabled:opacity-60 text-amber-300 text-xs font-bold inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
            >
              <Square size={13} strokeWidth={PB_ICON_STROKE} />
              <span>{busyAction === 'stop' ? 'Stopping Engine...' : 'Force Stop Engine'}</span>
            </button>
          </div>

          {/* Live Logs */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span className="flex items-center gap-1.5 font-semibold text-slate-300">
                <Terminal size={13} /> Engine Live Logs
              </span>
              <span className="font-mono text-[10px]">{liveLogs.length} entries</span>
            </div>
            <div className="h-44 overflow-y-auto rounded-xl bg-[#070D19] border border-[#1E293B] p-2.5 space-y-1 font-mono text-[10px] leading-relaxed">
              {liveLogs.length === 0 ? (
                <p className="text-slate-500">No Gamma Blast events recorded yet.</p>
              ) : (
                [...liveLogs].reverse().map((line, i) => (
                  <p key={`${i}-${line.slice(0, 12)}`} className="text-slate-300 break-words">
                    {line}
                  </p>
                ))
              )}
            </div>
          </div>

          {/* Recent Closed Gamma Trades */}
          {recentClosed.length > 0 && (
            <div className="space-y-1.5 pt-1 border-t border-[#1E293B]">
              <p className="text-[11px] font-semibold text-slate-300">Recent Closed Gamma Trades</p>
              <div className="space-y-1 max-h-28 overflow-y-auto">
                {recentClosed.slice(0, 5).map((p) => (
                  <div
                    key={p.id}
                    className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-[#0B0F19] border border-[#1E293B] text-[10px] font-mono"
                  >
                    <span className="text-slate-300 truncate max-w-[55%]">{p.tradingsymbol}</span>
                    <span className={p.pnl >= 0 ? 'text-[#10B981] font-bold' : 'text-red-400 font-bold'}>
                      {formatInr(p.pnl, true)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {statusData?.lastError && (
            <div className="p-2.5 rounded-xl bg-red-500/10 border border-red-500/30 text-[10px] text-red-300 flex items-start gap-2">
              <AlertTriangle size={13} className="shrink-0 mt-0.5" />
              <span className="break-words">{statusData.lastError}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
