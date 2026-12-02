import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  ChevronsUpDown,
  ArrowUpRight,
  ArrowDownRight,
} from 'lucide-react';

export interface SubscriberCardItem {
  id: string;
  symbol: string;
  displayTitle?: string;
  subtitle?: string;
  quantity: number;
  avgPrice: number;
  livePrice: number;
  dayChange: number;
  dayChangePct: number;
  currentValue: number;
  todayPnl: number;
  unrealizedPnl: number;
  unrealizedPnlPct: number;
  leftLabel?: string;
  centerLabel?: string;
  rightLabel?: string;
  spotPrice?: number;
  targetPrice?: number;
  stopLossPrice?: number;
  updatedAt?: string;
  actionLabel?: string;
  secondaryActionLabel?: string;
  actionDisabled?: boolean;
  actionVariant?: 'emerald' | 'rose' | 'neutral';
  onAction?: () => void;
  onSecondaryAction?: () => void;
}

interface SubscriberStockCardListProps {
  items: SubscriberCardItem[];
  emptyTitle?: string;
  emptyDescription?: string;
  alwaysShowActions?: boolean;
  initialExpandedAll?: boolean;
}

type SortKey = 'symbol' | 'livePrice' | 'dayChangePct';
type SortDirection = 'asc' | 'desc';

export function formatCompactInr(value: number, signed: boolean = false): string {
  const num = Number.isFinite(value) ? value : 0;
  const abs = Math.abs(num);
  const sign = signed ? (num > 0 ? '+' : num < 0 ? '-' : '') : num < 0 ? '-' : '';

  if (abs >= 1_00_00_000) {
    return `${sign}${(abs / 1_00_00_000).toFixed(2)}Cr`;
  }
  if (abs >= 1_00_000) {
    return `${sign}${(abs / 1_00_000).toFixed(2)}L`;
  }
  if (abs >= 1_000) {
    return `${sign}${(abs / 1_000).toFixed(1)}K`;
  }
  return `${sign}${abs.toFixed(1)}`;
}

export const SubscriberStockCardList: React.FC<SubscriberStockCardListProps> = ({
  items,
  emptyTitle = 'No Active Items',
  emptyDescription = 'Live positions and qualified picks appear here automatically.',
  alwaysShowActions = false,
}) => {
  const [sortKey, setSortKey] = useState<SortKey>('dayChangePct');
  const [sortDir, setSortDir] = useState<SortDirection>('desc');
  // Single-row accordion: expand one item at a time
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const toggleSort = (nextKey: SortKey) => {
    if (sortKey === nextKey) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(nextKey);
      setSortDir(nextKey === 'symbol' ? 'asc' : 'desc');
    }
  };

  const sortedItems = useMemo(() => {
    const list = [...(items || [])];
    list.sort((a, b) => {
      let cmp = 0;
      if (sortKey === 'symbol') {
        cmp = (a.displayTitle || a.symbol).localeCompare(b.displayTitle || b.symbol);
      } else if (sortKey === 'livePrice') {
        cmp = a.livePrice - b.livePrice;
      } else {
        cmp = a.dayChangePct - b.dayChangePct;
      }
      return sortDir === 'asc' ? cmp : -cmp;
    });
    return list;
  }, [items, sortKey, sortDir]);

  if (!items || items.length === 0) {
    return (
      <div className="rounded-xl border border-slate-800/80 bg-[#0b1120] py-6 px-4 text-center">
        <div className="text-xs font-semibold text-slate-300">{emptyTitle}</div>
        <p className="text-[11px] text-slate-500 mt-0.5 max-w-md mx-auto">{emptyDescription}</p>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-slate-800/80 bg-[#0b1120] overflow-hidden">
      {/* Compact Sort Header */}
      <div className="flex items-center justify-between px-3 py-1.5 bg-[#080d1a] border-b border-slate-800/70 text-[11px] text-slate-400">
        <button
          type="button"
          onClick={() => toggleSort('symbol')}
          className={`inline-flex items-center gap-1 font-medium cursor-pointer transition-colors ${
            sortKey === 'symbol' ? 'text-white' : 'hover:text-white'
          }`}
        >
          <span>Contract / Stock</span>
          <ChevronsUpDown size={11} className={sortKey === 'symbol' ? 'text-orange-400' : 'text-slate-600'} />
        </button>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => toggleSort('livePrice')}
            className={`inline-flex items-center gap-1 font-medium cursor-pointer transition-colors ${
              sortKey === 'livePrice' ? 'text-white' : 'hover:text-white'
            }`}
          >
            <span>LTP</span>
            <ChevronsUpDown size={11} className={sortKey === 'livePrice' ? 'text-orange-400' : 'text-slate-600'} />
          </button>
          <span className="text-slate-700">/</span>
          <button
            type="button"
            onClick={() => toggleSort('dayChangePct')}
            className={`inline-flex items-center gap-1 font-medium cursor-pointer transition-colors ${
              sortKey === 'dayChangePct' ? 'text-white' : 'hover:text-white'
            }`}
          >
            <span>P&amp;L</span>
            <ChevronsUpDown size={11} className={sortKey === 'dayChangePct' ? 'text-orange-400' : 'text-slate-600'} />
          </button>
        </div>
      </div>

      {/* Compact Horizontal Rows */}
      <div className="divide-y divide-slate-800/65">
        {sortedItems.map((item) => {
          const isNegativeDay = item.dayChange < 0;
          const isNegativeUnrealized = item.unrealizedPnl < 0;
          const isExpanded = expandedId === item.id;

          return (
            <div
              key={item.id}
              className={`transition-colors duration-150 ${
                isExpanded ? 'bg-[#0e1628]' : 'hover:bg-slate-800/25'
              }`}
            >
              <div className="px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                {/* Clickable Row Info */}
                <button
                  type="button"
                  onClick={() => setExpandedId((prev) => (prev === item.id ? null : item.id))}
                  aria-expanded={isExpanded}
                  className="flex-1 min-w-[200px] text-left cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className={`inline-flex items-center px-1 py-0.5 rounded text-[10px] font-mono font-bold shrink-0 ${
                          isNegativeDay
                            ? 'bg-rose-500/12 text-rose-400'
                            : 'bg-emerald-500/12 text-emerald-400'
                        }`}
                      >
                        {isNegativeDay ? <ArrowDownRight size={10} /> : <ArrowUpRight size={10} />}
                      </span>
                      <span className="font-display font-bold text-white text-xs sm:text-sm truncate">
                        {item.displayTitle || item.symbol}
                      </span>
                      <span className="text-[11px] font-mono text-slate-500 tabular-nums shrink-0">
                        {item.quantity} qty
                      </span>
                    </div>

                    <div className="flex items-center gap-2.5 font-mono tabular-nums text-xs shrink-0">
                      <span className="font-bold text-white">₹{item.livePrice.toFixed(1)}</span>
                      <span
                        className={`text-[11px] font-semibold ${
                          isNegativeUnrealized ? 'text-rose-400' : 'text-emerald-400'
                        }`}
                      >
                        {formatCompactInr(item.unrealizedPnl, true)}
                      </span>
                      {isExpanded ? (
                        <ChevronUp size={13} className="text-orange-400" />
                      ) : (
                        <ChevronDown size={13} className="text-slate-500" />
                      )}
                    </div>
                  </div>

                  {/* Compact Sub-Row: Entry | Target | SL */}
                  <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] font-mono tabular-nums text-slate-400">
                    <span>
                      Entry <strong className="text-slate-200">₹{item.avgPrice.toFixed(1)}</strong>
                    </span>
                    {typeof item.targetPrice === 'number' && item.targetPrice > 0 && (
                      <span>
                        Tgt <strong className="text-emerald-400">₹{item.targetPrice.toFixed(1)}</strong>
                      </span>
                    )}
                    {typeof item.stopLossPrice === 'number' && item.stopLossPrice > 0 && (
                      <span>
                        SL <strong className="text-rose-400">₹{item.stopLossPrice.toFixed(1)}</strong>
                      </span>
                    )}
                  </div>
                </button>

                {/* Inline Compact Action Button (when alwaysShowActions is enabled) */}
                {alwaysShowActions && item.onAction && item.actionLabel && (
                  <div className="flex items-center gap-1.5 shrink-0">
                    {item.onSecondaryAction && item.secondaryActionLabel && (
                      <button
                        type="button"
                        onClick={item.onSecondaryAction}
                        className="h-7 px-2.5 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-medium cursor-pointer transition-colors"
                      >
                        {item.secondaryActionLabel}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={item.onAction}
                      disabled={item.actionDisabled}
                      className={`h-7 px-2.5 rounded-md text-[11px] font-bold whitespace-nowrap cursor-pointer transition-colors disabled:opacity-45 disabled:cursor-not-allowed ${
                        item.actionVariant === 'emerald'
                          ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'
                          : item.actionVariant === 'rose'
                          ? 'bg-rose-600 hover:bg-rose-500 text-white'
                          : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700'
                      }`}
                    >
                      {item.actionLabel}
                    </button>
                  </div>
                )}
              </div>

              {/* Single-Row Expandable Details */}
              {isExpanded && (
                <div className="px-3 py-2 bg-[#070c19] border-t border-slate-800/60 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-slate-400">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    {item.subtitle && (
                      <span className="font-sans text-slate-300">{item.subtitle}</span>
                    )}
                    <span>
                      {item.leftLabel || 'Value'}:{' '}
                      <strong className="text-slate-200">₹{formatCompactInr(item.currentValue, false)}</strong>
                    </span>
                    {typeof item.spotPrice === 'number' && item.spotPrice > 0 && (
                      <span>
                        Spot: <strong className="text-slate-200">₹{item.spotPrice.toFixed(1)}</strong>
                      </span>
                    )}
                    {item.updatedAt && (
                      <span className="text-slate-500">{item.updatedAt}</span>
                    )}
                  </div>

                  {!alwaysShowActions && item.onAction && item.actionLabel && (
                    <button
                      type="button"
                      onClick={item.onAction}
                      disabled={item.actionDisabled}
                      className={`h-7 px-2.5 rounded-md text-[11px] font-bold cursor-pointer transition-colors disabled:opacity-45 ${
                        item.actionVariant === 'emerald'
                          ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'
                          : item.actionVariant === 'rose'
                          ? 'bg-rose-600 hover:bg-rose-500 text-white'
                          : 'bg-slate-800 hover:bg-slate-700 text-slate-200'
                      }`}
                    >
                      {item.actionLabel}
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
