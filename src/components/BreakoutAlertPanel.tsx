import React, { useState } from 'react';
import { BreakoutAlert } from '../types/scanner';
import {
  BellRing,
  ArrowUpRight,
  ArrowDownRight,
  Volume2,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { alertSoundManager } from '../utils/audioAlert';

interface BreakoutAlertPanelProps {
  alerts: BreakoutAlert[];
  alertMode: 'LTP_INSTANT' | 'CANDLE_CONFIRMED';
  onToggleAlertMode: (mode: 'LTP_INSTANT' | 'CANDLE_CONFIRMED') => void;
  onTriggerTestAlert: (type: 'BUY_CALL' | 'BUY_PUT') => void;
  onClearAlerts: () => void;
  isAdminSession?: boolean;
  defaultCollapsedWhenEmpty?: boolean;
}

export const BreakoutAlertPanel: React.FC<BreakoutAlertPanelProps> = ({
  alerts,
  alertMode,
  onToggleAlertMode,
  onTriggerTestAlert,
  onClearAlerts,
  isAdminSession = false,
  defaultCollapsedWhenEmpty = false,
}) => {
  const [isExpanded, setIsExpanded] = useState<boolean>(
    !defaultCollapsedWhenEmpty || alerts.length > 0
  );
  const [expandedAlertId, setExpandedAlertId] = useState<string | null>(null);

  const uniqueAlerts = Array.from(new Map(alerts.map((a) => [a.id, a])).values());
  const showBody = isExpanded || uniqueAlerts.length > 0;

  return (
    <section className="bg-[#0b1120] border border-slate-800/80 rounded-xl overflow-hidden">
      {/* Compact Header Strip */}
      <div className="px-3 py-2 flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setIsExpanded((v) => !v)}
          className="inline-flex items-center gap-2 text-xs cursor-pointer"
        >
          <BellRing
            size={13}
            className={uniqueAlerts.length > 0 ? 'text-orange-400' : 'text-slate-500'}
          />
          <span className="font-display font-bold text-white">
            {isAdminSession ? 'Breakout Signals' : 'Live Signals'}
          </span>
          <span className="font-mono text-[11px] tabular-nums text-orange-400 font-semibold">
            {uniqueAlerts.length} active
          </span>
          {uniqueAlerts.length === 0 && (
            <span className="hidden sm:inline text-[11px] text-slate-500">
              · Monitoring qualified stocks
            </span>
          )}
          {showBody ? (
            <ChevronUp size={13} className="text-slate-400" />
          ) : (
            <ChevronDown size={13} className="text-slate-400" />
          )}
        </button>

        <div className="flex flex-wrap items-center gap-1.5">
          {isAdminSession && showBody && (
            <>
              <div className="flex items-center bg-[#050914] p-0.5 rounded-lg border border-slate-800 text-[11px]">
                <button
                  type="button"
                  onClick={() => onToggleAlertMode('LTP_INSTANT')}
                  className={`px-2 py-0.5 rounded-md font-medium whitespace-nowrap cursor-pointer transition-colors ${
                    alertMode === 'LTP_INSTANT'
                      ? 'bg-orange-500 text-slate-950 font-semibold'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  LTP Instant
                </button>
                <button
                  type="button"
                  onClick={() => onToggleAlertMode('CANDLE_CONFIRMED')}
                  className={`px-2 py-0.5 rounded-md font-medium whitespace-nowrap cursor-pointer transition-colors ${
                    alertMode === 'CANDLE_CONFIRMED'
                      ? 'bg-orange-500 text-slate-950 font-semibold'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Candle Close
                </button>
              </div>

              <button
                type="button"
                onClick={() => {
                  alertSoundManager.unlockAudio();
                  alertSoundManager.playBuyCallSound(true);
                  alertSoundManager.triggerVibration();
                  onTriggerTestAlert('BUY_CALL');
                }}
                className="px-2 py-1 text-[11px] font-medium rounded-md bg-[#050914] hover:bg-emerald-950/50 border border-emerald-500/30 text-emerald-300 inline-flex items-center gap-1 cursor-pointer transition-colors"
              >
                <Volume2 size={11} />
                <span>Test BUY</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  alertSoundManager.unlockAudio();
                  alertSoundManager.playBuyPutSound(true);
                  alertSoundManager.triggerVibration();
                  onTriggerTestAlert('BUY_PUT');
                }}
                className="px-2 py-1 text-[11px] font-medium rounded-md bg-[#050914] hover:bg-rose-950/50 border border-rose-500/30 text-rose-300 inline-flex items-center gap-1 cursor-pointer transition-colors"
              >
                <Volume2 size={11} />
                <span>Test SELL</span>
              </button>
            </>
          )}

          {uniqueAlerts.length > 0 && (
            <button
              type="button"
              onClick={onClearAlerts}
              className="px-2 py-1 text-[11px] font-medium text-slate-400 hover:text-white cursor-pointer transition-colors"
            >
              Clear
            </button>
          )}
        </div>
      </div>

      {/* Compact Signal Rows */}
      {showBody && uniqueAlerts.length > 0 && (
        <div className="border-t border-slate-800/70 divide-y divide-slate-800/60">
          {uniqueAlerts.map((alert) => {
            const isCall = alert.type === 'BUY CALL BREAKOUT';
            const isRowOpen = expandedAlertId === alert.id;

            return (
              <div key={alert.id} className={isRowOpen ? 'bg-[#0e1628]' : 'hover:bg-slate-800/25'}>
                <button
                  type="button"
                  onClick={() =>
                    setExpandedAlertId((prev) => (prev === alert.id ? null : alert.id))
                  }
                  className="w-full px-3 py-2 text-left flex flex-wrap items-center justify-between gap-2 text-xs font-mono tabular-nums cursor-pointer"
                >
                  <div className="flex items-center gap-2 min-w-0 font-sans">
                    <span
                      className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-mono font-bold shrink-0 ${
                        isCall
                          ? 'bg-emerald-500/12 text-emerald-400'
                          : 'bg-rose-500/12 text-rose-400'
                      }`}
                    >
                      {isCall ? <ArrowUpRight size={10} /> : <ArrowDownRight size={10} />}
                      {isCall ? 'BUY' : 'SELL'}
                    </span>
                    <span className="font-display font-bold text-white truncate">
                      {alert.symbol}
                    </span>
                    {alert.isPriorityTop2 && (
                      <span className="text-[10px] font-mono text-orange-400 font-semibold">
                        Top
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-3 shrink-0">
                    <span className="text-slate-400 text-[11px]">
                      Entry{' '}
                      <strong className={isCall ? 'text-emerald-400' : 'text-rose-400'}>
                        ₹{alert.breakoutPrice.toFixed(1)}
                      </strong>
                    </span>
                    <span className="font-bold text-white">
                      ₹{alert.currentLtp.toFixed(1)}
                    </span>
                    <span className={`text-[11px] font-semibold ${isCall ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {alert.changePercent > 0 ? '+' : ''}
                      {alert.changePercent}%
                    </span>
                    <span className="text-[10px] text-slate-500 hidden sm:inline">
                      {alert.breakoutTime}
                    </span>
                    {isRowOpen ? (
                      <ChevronUp size={13} className="text-orange-400" />
                    ) : (
                      <ChevronDown size={13} className="text-slate-500" />
                    )}
                  </div>
                </button>

                {isRowOpen && (
                  <div className="px-3 py-2 bg-[#070c19] border-t border-slate-800/60 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-slate-400">
                    <span className="font-sans text-slate-300">{alert.name}</span>
                    {isAdminSession ? (
                      <div className="flex flex-wrap items-center gap-3">
                        <span>
                          {isCall ? 'Ref High' : 'Ref Low'}:{' '}
                          <strong className="text-slate-200">₹{alert.referenceLevel.toFixed(2)}</strong>
                        </span>
                        <span>
                          OI Spurt:{' '}
                          <strong className="text-orange-400">+{alert.oiChangePercent.toFixed(1)}%</strong>
                        </span>
                        <span>Time: {alert.breakoutTime}</span>
                      </div>
                    ) : (
                      <span>
                        Signal Time: <strong className="text-slate-200">{alert.breakoutTime}</strong>
                      </span>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Minimal Empty State only when explicitly expanded */}
      {showBody && uniqueAlerts.length === 0 && !defaultCollapsedWhenEmpty && (
        <div className="px-3 py-4 border-t border-slate-800/70 text-center text-xs text-slate-400">
          No active signals yet. Live qualified signals will appear here automatically.
        </div>
      )}
    </section>
  );
};
