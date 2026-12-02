import React, { useState } from 'react';
import { StockQuote } from '../types/scanner';
import {
  ArrowUpRight,
  ArrowDownRight,
  ChevronDown,
  ChevronUp,
  Star,
} from 'lucide-react';

interface Top2SelectionsProps {
  top2Bullish: StockQuote[];
  top2Bearish: StockQuote[];
  onSelectStock?: (stock: StockQuote) => void;
  isAdminSession?: boolean;
  targetPct?: number;
  stopLossPct?: number;
}

export const Top2Selections: React.FC<Top2SelectionsProps> = ({
  top2Bullish,
  top2Bearish,
  isAdminSession = false,
  targetPct = 1.5,
  stopLossPct,
}) => {
  const [isCollapsed, setIsCollapsed] = useState<boolean>(false);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);

  const resolvedSlPct = stopLossPct && stopLossPct > 0 ? stopLossPct : Number((targetPct / 2).toFixed(2));

  const combined = [
    ...top2Bullish.map((stock, idx) => ({ stock, side: 'BUY' as const, rank: idx + 1 })),
    ...top2Bearish.map((stock, idx) => ({ stock, side: 'SELL' as const, rank: idx + 1 })),
  ];

  if (combined.length === 0) {
    return null;
  }

  return (
    <section className="bg-[#0b1120] border border-slate-800/80 rounded-xl overflow-hidden">
      <button
        type="button"
        onClick={() => setIsCollapsed((v) => !v)}
        className="w-full px-3 py-2 border-b border-slate-800/70 flex items-center justify-between gap-2 hover:bg-slate-800/30 transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-2 text-xs">
          <Star size={13} className="text-orange-400 shrink-0" />
          <span className="font-display font-bold text-white">Top Priority Picks</span>
          <span className="font-mono text-[11px] text-slate-400 tabular-nums">
            · {top2Bullish.length} BUY · {top2Bearish.length} SELL
          </span>
        </div>
        <span className="text-slate-400">
          {isCollapsed ? <ChevronDown size={14} /> : <ChevronUp size={14} className="text-orange-400" />}
        </span>
      </button>

      {!isCollapsed && (
        <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-slate-800/70">
          {combined.map(({ stock, side, rank }) => {
            const isBuy = side === 'BUY';
            const rowKey = `${side}-${stock.symbol}`;
            const isExpanded = expandedKey === rowKey;
            const target = isBuy
              ? stock.ltp * (1 + targetPct / 100)
              : stock.ltp * (1 - targetPct / 100);
            const sl = isBuy
              ? stock.ltp * (1 - resolvedSlPct / 100)
              : stock.ltp * (1 + resolvedSlPct / 100);

            const refVal = isBuy
              ? stock.referenceCandle?.high ?? 0
              : stock.referenceCandle?.low ?? 0;
            const dist = isBuy ? stock.ltp - refVal : refVal - stock.ltp;

            return (
              <div key={rowKey} className="border-b last:border-b-0 border-slate-800/50">
                <button
                  type="button"
                  onClick={() => setExpandedKey((prev) => (prev === rowKey ? null : rowKey))}
                  className="w-full px-3 py-2 text-left hover:bg-slate-800/25 transition-colors cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-2 text-xs font-mono tabular-nums">
                    <div className="flex items-center gap-1.5 min-w-0 font-sans">
                      <span className="text-[10px] font-mono text-slate-500">#{rank}</span>
                      <span
                        className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-mono font-bold shrink-0 ${
                          isBuy
                            ? 'bg-emerald-500/12 text-emerald-400'
                            : 'bg-rose-500/12 text-rose-400'
                        }`}
                      >
                        {isBuy ? <ArrowUpRight size={10} /> : <ArrowDownRight size={10} />}
                        {side}
                      </span>
                      <span className="font-display font-bold text-white truncate">
                        {stock.symbol}
                      </span>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-bold text-white">₹{stock.ltp.toFixed(1)}</span>
                      <span className={`text-[11px] font-semibold ${isBuy ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {stock.changePercent > 0 ? '+' : ''}
                        {stock.changePercent.toFixed(1)}%
                      </span>
                      {isExpanded ? (
                        <ChevronUp size={13} className="text-orange-400" />
                      ) : (
                        <ChevronDown size={13} className="text-slate-500" />
                      )}
                    </div>
                  </div>

                  <div className="mt-1 flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-400">
                    <span>
                      Entry <strong className="text-slate-200">₹{stock.ltp.toFixed(0)}</strong>
                    </span>
                    <span>
                      Tgt <strong className="text-emerald-400">₹{target.toFixed(0)}</strong>
                    </span>
                    <span>
                      SL <strong className="text-rose-400">₹{sl.toFixed(0)}</strong>
                    </span>
                    <span className="text-slate-300">R:R 1:2</span>
                  </div>
                </button>

                {isExpanded && (
                  <div className="px-3 py-2 bg-[#070c19] border-t border-slate-800/60 text-[11px] font-mono tabular-nums flex flex-wrap items-center justify-between gap-2 text-slate-400">
                    <span className="font-sans text-slate-300 truncate max-w-[200px]">
                      {stock.name}
                    </span>
                    {isAdminSession ? (
                      <div className="flex flex-wrap items-center gap-3">
                        <span>
                          Ref {isBuy ? 'H' : 'L'}: <strong className="text-slate-200">₹{refVal.toFixed(1)}</strong>
                        </span>
                        <span>
                          OI: <strong className="text-orange-400">+{(stock.oiChangePercent || 0).toFixed(1)}%</strong>
                        </span>
                        <span>
                          Vol: <strong className="text-slate-200">{(stock.volume / 100000).toFixed(1)}L</strong>
                        </span>
                        <span className={dist > 0 ? (isBuy ? 'text-emerald-400' : 'text-rose-400') : 'text-slate-400'}>
                          {dist > 0 ? 'Triggered' : `₹${Math.abs(dist).toFixed(1)} away`}
                        </span>
                      </div>
                    ) : (
                      <span className="text-orange-400 font-sans font-semibold">
                        Top Priority Qualified Stock
                      </span>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};
