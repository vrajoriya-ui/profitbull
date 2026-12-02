import React, { useState, useMemo, useEffect } from 'react';
import { StockQuote, NiftyCandleStatus } from '../types/scanner';
import {
  Search,
  ChevronDown,
  ChevronUp,
  ArrowUpRight,
  ArrowDownRight,
  Clock,
  Minus,
  Maximize2,
  Minimize2,
} from 'lucide-react';
import {
  calculateATMStrike,
  getOptionLotSize,
  estimateATMOptionPremium,
} from '../utils/optionUtils';

interface FinalShortlistProps {
  stocks: StockQuote[];
  niftyCandleStatus: NiftyCandleStatus;
  targetPct?: number;
  stopLossPct?: number;
  isAdminSession?: boolean;
  prioritySymbols?: string[];
  externalFilterBias?: 'ALL' | 'BULLISH' | 'BEARISH';
  onFilterBiasChange?: (bias: 'ALL' | 'BULLISH' | 'BEARISH') => void;
}

type SortField = 'symbol' | 'ltp' | 'changePercent' | 'targetPrice';
type SortOrder = 'asc' | 'desc';

export const FinalShortlist: React.FC<FinalShortlistProps> = ({
  stocks,
  niftyCandleStatus,
  targetPct = 1.5,
  stopLossPct,
  isAdminSession = false,
  prioritySymbols = [],
  externalFilterBias,
  onFilterBiasChange,
}) => {
  const [filterBias, setFilterBias] = useState<'ALL' | 'BULLISH' | 'BEARISH'>(
    externalFilterBias || 'ALL'
  );
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [sortField, setSortField] = useState<SortField>('changePercent');
  const [sortOrder, setSortOrder] = useState<SortOrder>('desc');
  // Single-row expansion: only ONE stock expanded at a time
  const [expandedSymbol, setExpandedSymbol] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'normal' | 'minimized' | 'maximized'>(() => {
    try {
      return localStorage.getItem('min_qualified_stocks') === '1' ? 'minimized' : 'normal';
    } catch {
      return 'normal';
    }
  });

  useEffect(() => {
    if (externalFilterBias) {
      setFilterBias(externalFilterBias);
    }
  }, [externalFilterBias]);

  useEffect(() => {
    try {
      localStorage.setItem('min_qualified_stocks', viewMode === 'minimized' ? '1' : '0');
    } catch {
      // ignore storage errors
    }
  }, [viewMode]);

  useEffect(() => {
    if (viewMode !== 'maximized') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setViewMode('normal');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [viewMode]);

  const isMinimized = viewMode === 'minimized';
  const isMaximized = viewMode === 'maximized';

  const handleSetBias = (next: 'ALL' | 'BULLISH' | 'BEARISH') => {
    setFilterBias(next);
    onFilterBiasChange?.(next);
  };

  const resolvedSlPct = stopLossPct && stopLossPct > 0 ? stopLossPct : Number((targetPct / 2).toFixed(2));
  const rrRatio = resolvedSlPct > 0 ? Number((targetPct / resolvedSlPct).toFixed(1)) : 2;
  const rrDisplay = Number.isInteger(rrRatio) ? `1:${rrRatio}` : `1:${rrRatio.toFixed(1)}`;

  const prioritySet = useMemo(() => new Set(prioritySymbols), [prioritySymbols]);

  const bullishCount = stocks.filter((s) => s.changePercent > 0).length;
  const bearishCount = stocks.filter((s) => s.changePercent < 0).length;

  const getStockMetrics = (stock: StockQuote) => {
    const isBullish = stock.changePercent > 0;
    const isBearish = stock.changePercent < 0;
    const signal: 'BUY' | 'SELL' | 'WAIT' | 'INACTIVE' =
      stock.ltp <= 0
        ? 'INACTIVE'
        : isBullish
        ? 'BUY'
        : isBearish
        ? 'SELL'
        : 'WAIT';

    const entryPrice = stock.ltp;
    const targetPrice =
      signal === 'SELL'
        ? Number((entryPrice * (1 - targetPct / 100)).toFixed(2))
        : Number((entryPrice * (1 + targetPct / 100)).toFixed(2));
    const stopLossPrice =
      signal === 'SELL'
        ? Number((entryPrice * (1 + resolvedSlPct / 100)).toFixed(2))
        : Number((entryPrice * (1 - resolvedSlPct / 100)).toFixed(2));

    const estPrem = stock.atmEstimatedPremium || estimateATMOptionPremium(stock.ltp);
    const optTargetPrem = Number((estPrem * 1.35).toFixed(2));
    const absMove = Math.abs(stock.changePercent || 0);
    const isPriority = prioritySet.has(stock.symbol);
    const strength =
      signal === 'INACTIVE'
        ? 'Inactive'
        : isPriority || absMove >= 3
        ? 'Strong'
        : absMove >= 1.5
        ? 'High'
        : 'Active';

    return {
      signal,
      isBullish,
      entryPrice,
      targetPrice,
      stopLossPrice,
      estPrem,
      optTargetPrem,
      strength,
      isPriority,
    };
  };

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortOrder(field === 'symbol' ? 'asc' : 'desc');
    }
  };

  const filteredStocks = useMemo(() => {
    return stocks
      .filter((s) => {
        if (filterBias === 'BULLISH' && s.changePercent <= 0) return false;
        if (filterBias === 'BEARISH' && s.changePercent >= 0) return false;
        if (searchQuery.trim()) {
          const q = searchQuery.toLowerCase().trim();
          if (
            !s.symbol.toLowerCase().includes(q) &&
            !s.name.toLowerCase().includes(q)
          ) {
            return false;
          }
        }
        return true;
      })
      .sort((a, b) => {
        if (sortField === 'symbol') {
          return sortOrder === 'asc'
            ? a.symbol.localeCompare(b.symbol)
            : b.symbol.localeCompare(a.symbol);
        }
        const valA =
          sortField === 'targetPrice'
            ? getStockMetrics(a).targetPrice
            : Math.abs(a[sortField] ?? 0);
        const valB =
          sortField === 'targetPrice'
            ? getStockMetrics(b).targetPrice
            : Math.abs(b[sortField] ?? 0);
        if (valA < valB) return sortOrder === 'asc' ? -1 : 1;
        if (valA > valB) return sortOrder === 'asc' ? 1 : -1;
        return 0;
      });
  }, [stocks, filterBias, searchQuery, sortField, sortOrder, targetPct, resolvedSlPct]);

  const toggleExpand = (symbol: string) => {
    setExpandedSymbol((prev) => (prev === symbol ? null : symbol));
  };

  return (
    <>
      {isMaximized && (
        <div
          aria-hidden="true"
          onClick={() => setViewMode('normal')}
          className="fixed inset-0 z-40 bg-slate-950/80 backdrop-blur-sm"
        />
      )}
      <section
        role={isMaximized ? 'dialog' : undefined}
        aria-modal={isMaximized ? true : undefined}
        aria-label="Qualified Stocks"
        className={`bg-[#0b1120] border border-slate-800/80 rounded-xl overflow-hidden flex flex-col ${
          isMaximized
            ? 'fixed inset-3 sm:inset-6 z-50 shadow-2xl border-slate-700'
            : ''
        }`}
      >
      {/* Compact Header & Controls Row */}
      <div
        className={`px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 ${
          isMinimized ? '' : 'border-b border-slate-800/80'
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          <h2 className="font-display text-sm font-bold text-white tracking-tight whitespace-nowrap">
            Qualified Stocks
          </h2>
          <span className="font-mono text-xs text-orange-400 font-semibold tabular-nums">
            {filteredStocks.length}
          </span>
          {isMinimized && (
            <span className="text-[11px] font-mono tabular-nums text-slate-400 whitespace-nowrap">
              · <span className="text-emerald-400">{bullishCount} BUY</span>
              {' · '}
              <span className="text-rose-400">{bearishCount} SELL</span>
            </span>
          )}
          {!isMinimized && isAdminSession && (
            <span className="hidden sm:inline text-[11px] font-mono text-slate-400">
              · NIFTY:{' '}
              <strong
                className={
                  niftyCandleStatus === 'GREEN'
                    ? 'text-emerald-400'
                    : niftyCandleStatus === 'RED'
                    ? 'text-rose-400'
                    : 'text-amber-300'
                }
              >
                {niftyCandleStatus}
              </strong>
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!isMinimized && (
            <>
              {/* Segmented BUY / SELL Filter */}
              <div className="flex items-center bg-[#050914] p-0.5 rounded-lg border border-slate-800 text-[11px]">
                <button
                  type="button"
                  onClick={() => handleSetBias('ALL')}
                  className={`px-2 py-1 rounded-md font-medium whitespace-nowrap cursor-pointer transition-colors ${
                    filterBias === 'ALL'
                      ? 'bg-orange-500 text-slate-950 font-semibold'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  All ({stocks.length})
                </button>
                <button
                  type="button"
                  onClick={() => handleSetBias('BULLISH')}
                  className={`px-2 py-1 rounded-md font-medium whitespace-nowrap cursor-pointer transition-colors ${
                    filterBias === 'BULLISH'
                      ? 'bg-emerald-500 text-slate-950 font-semibold'
                      : 'text-emerald-400 hover:text-emerald-300'
                  }`}
                >
                  BUY ({bullishCount})
                </button>
                <button
                  type="button"
                  onClick={() => handleSetBias('BEARISH')}
                  className={`px-2 py-1 rounded-md font-medium whitespace-nowrap cursor-pointer transition-colors ${
                    filterBias === 'BEARISH'
                      ? 'bg-rose-500 text-white font-semibold'
                      : 'text-rose-400 hover:text-rose-300'
                  }`}
                >
                  SELL ({bearishCount})
                </button>
              </div>

              {/* Compact Search */}
              <div className="relative w-36 sm:w-48">
                <Search
                  size={12}
                  className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500"
                />
                <input
                  type="text"
                  placeholder="Search symbol..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full h-7 pl-7 pr-2.5 rounded-lg bg-[#050914] border border-slate-800 text-white placeholder:text-slate-500 text-xs focus:outline-none focus:border-orange-500"
                />
              </div>
            </>
          )}

          {/* Minimize / Maximize Controls */}
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => setViewMode((prev) => (prev === 'minimized' ? 'normal' : 'minimized'))}
              title={isMinimized ? 'Expand Qualified Stocks' : 'Minimize Qualified Stocks'}
              aria-label={isMinimized ? 'Expand Qualified Stocks' : 'Minimize Qualified Stocks'}
              className="min-h-[28px] px-2 py-1 rounded-lg bg-[#050914] hover:bg-slate-800 border border-slate-800 text-slate-300 hover:text-white text-[11px] font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
            >
              {isMinimized ? <ChevronDown size={13} /> : <Minus size={13} />}
              <span className="hidden sm:inline">{isMinimized ? 'Expand' : 'Minimize'}</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode((prev) => (prev === 'maximized' ? 'normal' : 'maximized'))}
              title={isMaximized ? 'Restore Qualified Stocks' : 'Maximize Qualified Stocks'}
              aria-label={isMaximized ? 'Restore Qualified Stocks' : 'Maximize Qualified Stocks'}
              className={`min-h-[28px] px-2 py-1 rounded-lg border text-[11px] font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                isMaximized
                  ? 'bg-orange-500 hover:bg-orange-400 border-orange-500 text-slate-950 font-semibold'
                  : 'bg-[#050914] hover:bg-slate-800 border-slate-800 text-slate-300 hover:text-white'
              }`}
            >
              {isMaximized ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
              <span className="hidden sm:inline">{isMaximized ? 'Restore' : 'Maximize'}</span>
            </button>
          </div>
        </div>
      </div>

      {!isMinimized && (
        <>
          {/* Compact Desktop Column Header */}
          {filteredStocks.length > 0 && (
            <div className="hidden md:grid md:grid-cols-12 items-center gap-2 px-3 py-1.5 bg-[#080d1a] border-b border-slate-800/70 text-[11px] font-medium text-slate-400 select-none">
              <button
                type="button"
                onClick={() => handleSort('symbol')}
                className="col-span-3 text-left hover:text-white cursor-pointer"
              >
                Symbol / Signal
              </button>
              <button
                type="button"
                onClick={() => handleSort('ltp')}
                className="col-span-2 text-right hover:text-white cursor-pointer"
              >
                LTP / Chg
              </button>
              <div className="col-span-1 text-right">Entry</div>
              <button
                type="button"
                onClick={() => handleSort('targetPrice')}
                className="col-span-2 text-right hover:text-white cursor-pointer"
              >
                Target
              </button>
              <div className="col-span-1 text-right">SL</div>
              <div className="col-span-1 text-center">R:R</div>
              <button
                type="button"
                onClick={() => handleSort('changePercent')}
                className="col-span-1 text-right hover:text-white cursor-pointer"
              >
                Strength
              </button>
              <div className="col-span-1 text-right">Details</div>
            </div>
          )}

          {/* Compact Horizontal Rows */}
          {filteredStocks.length === 0 ? (
            <div className="py-8 px-4 text-center">
              <div className="text-xs font-semibold text-slate-300">
                {searchQuery ? `No stocks matching "${searchQuery}"` : 'No Qualified Stocks Yet'}
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5">
                {searchQuery
                  ? 'Clear search or switch BUY/SELL filters to view all stocks.'
                  : 'Qualified stocks appear here automatically during market hours.'}
              </p>
            </div>
          ) : (
            <div
              className={`divide-y divide-slate-800/65 overflow-y-auto ${
                isMaximized ? 'flex-1 min-h-0' : 'max-h-[560px]'
              }`}
            >
          {filteredStocks.map((stock) => {
            const {
              signal,
              isBullish,
              entryPrice,
              targetPrice,
              stopLossPrice,
              estPrem,
              optTargetPrem,
              strength,
              isPriority,
            } = getStockMetrics(stock);

            const isExpanded = expandedSymbol === stock.symbol;
            const atmStrike = stock.atmStrike || calculateATMStrike(stock.ltp);
            const optType = stock.atmOptionType || (isBullish ? 'CE' : 'PE');
            const lotSize = stock.lotSize || getOptionLotSize(stock.symbol, stock.ltp);
            const refLevel = isBullish
              ? stock.referenceCandle?.high ?? 0
              : stock.referenceCandle?.low ?? 0;
            const isTriggered =
              refLevel > 0 &&
              (isBullish ? stock.ltp > refLevel : stock.ltp < refLevel);

            const signalColorClass =
              signal === 'BUY'
                ? 'text-emerald-400'
                : signal === 'SELL'
                ? 'text-rose-400'
                : signal === 'WAIT'
                ? 'text-amber-400'
                : 'text-slate-500';

            const signalBgClass =
              signal === 'BUY'
                ? 'bg-emerald-500/12 text-emerald-400'
                : signal === 'SELL'
                ? 'bg-rose-500/12 text-rose-400'
                : signal === 'WAIT'
                ? 'bg-amber-500/12 text-amber-300'
                : 'bg-slate-800 text-slate-400';

            const SignalIcon =
              signal === 'BUY'
                ? ArrowUpRight
                : signal === 'SELL'
                ? ArrowDownRight
                : signal === 'WAIT'
                ? Clock
                : Minus;

            return (
              <div
                key={stock.symbol}
                className={`transition-colors duration-150 ${
                  isExpanded ? 'bg-[#0e1628]' : 'hover:bg-slate-800/30'
                }`}
              >
                {/* Clickable Compact Horizontal Row */}
                <button
                  type="button"
                  onClick={() => toggleExpand(stock.symbol)}
                  aria-expanded={isExpanded}
                  className="w-full text-left px-3 py-2 cursor-pointer"
                >
                  {/* Desktop Single-Line Row */}
                  <div className="hidden md:grid md:grid-cols-12 items-center gap-2 text-xs font-mono tabular-nums">
                    {/* Symbol + BUY/SELL Signal */}
                    <div className="col-span-3 flex items-center gap-2 min-w-0 font-sans">
                      <span
                        className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-mono font-bold shrink-0 ${signalBgClass}`}
                      >
                        <SignalIcon size={11} />
                        {signal}
                      </span>
                      <span className="font-display font-bold text-white text-xs sm:text-sm truncate">
                        {stock.symbol}
                      </span>
                      {isPriority && (
                        <span className="text-[10px] font-mono text-orange-400 font-semibold shrink-0">
                          Top
                        </span>
                      )}
                    </div>

                    {/* Current Price & Change */}
                    <div className="col-span-2 text-right">
                      <span className="font-bold text-white">
                        ₹{stock.ltp.toLocaleString('en-IN', { maximumFractionDigits: 2 })}
                      </span>
                      <span className={`ml-1.5 text-[11px] font-semibold ${signalColorClass}`}>
                        {stock.changePercent > 0 ? '+' : ''}
                        {stock.changePercent.toFixed(1)}%
                      </span>
                    </div>

                    {/* Entry */}
                    <div className="col-span-1 text-right text-slate-200">
                      ₹{entryPrice.toFixed(0)}
                    </div>

                    {/* Target */}
                    <div className="col-span-2 text-right font-semibold text-emerald-400">
                      ₹{targetPrice.toFixed(1)}
                    </div>

                    {/* Stop Loss */}
                    <div className="col-span-1 text-right text-rose-400">
                      ₹{stopLossPrice.toFixed(1)}
                    </div>

                    {/* Risk-Reward */}
                    <div className="col-span-1 text-center text-slate-300 text-[11px]">
                      {rrDisplay}
                    </div>

                    {/* Signal Strength */}
                    <div
                      className={`col-span-1 text-right text-[11px] font-sans font-semibold ${
                        strength === 'Strong'
                          ? 'text-orange-400'
                          : strength === 'High'
                          ? 'text-emerald-400'
                          : 'text-slate-400'
                      }`}
                    >
                      {strength}
                    </div>

                    {/* Expand Affordance */}
                    <div className="col-span-1 flex items-center justify-end text-slate-400">
                      {isExpanded ? (
                        <ChevronUp size={14} className="text-orange-400" />
                      ) : (
                        <ChevronDown size={14} />
                      )}
                    </div>
                  </div>

                  {/* Mobile Compact 2-Line Strip */}
                  <div className="md:hidden space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-mono font-bold shrink-0 ${signalBgClass}`}
                        >
                          <SignalIcon size={10} />
                          {signal}
                        </span>
                        <span className="font-display font-bold text-white text-xs truncate">
                          {stock.symbol}
                        </span>
                        {strength === 'Strong' && (
                          <span className="text-[10px] font-mono text-orange-400 font-semibold shrink-0">
                            · Strong
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-2 shrink-0 font-mono tabular-nums text-xs">
                        <span className="font-bold text-white">
                          ₹{stock.ltp.toFixed(1)}
                        </span>
                        <span className={`text-[11px] font-semibold ${signalColorClass}`}>
                          {stock.changePercent > 0 ? '+' : ''}
                          {stock.changePercent.toFixed(1)}%
                        </span>
                        {isExpanded ? (
                          <ChevronUp size={14} className="text-orange-400" />
                        ) : (
                          <ChevronDown size={14} className="text-slate-500" />
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-1 text-[11px] font-mono tabular-nums text-slate-400">
                      <span>
                        Entry <strong className="text-slate-200">₹{entryPrice.toFixed(0)}</strong>
                      </span>
                      <span className="text-slate-700">|</span>
                      <span>
                        Tgt <strong className="text-emerald-400">₹{targetPrice.toFixed(0)}</strong>
                      </span>
                      <span className="text-slate-700">|</span>
                      <span>
                        SL <strong className="text-rose-400">₹{stopLossPrice.toFixed(0)}</strong>
                      </span>
                      <span className="text-slate-700">|</span>
                      <span className="text-slate-300">R:R {rrDisplay}</span>
                    </div>
                  </div>
                </button>

                {/* Expandable Details Drawer (Hidden by Default — 1 Stock Expanded at a Time) */}
                {isExpanded && (
                  <div className="px-3 py-2.5 bg-[#070c19] border-t border-slate-800/70 text-[11px]">
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2 mb-2 border-b border-slate-800/60">
                      <div className="text-slate-300 font-medium truncate">
                        {stock.name}
                      </div>
                      <div className="font-mono text-slate-400 tabular-nums">
                        Option:{' '}
                        <strong className="text-white">
                          {atmStrike} {optType}
                        </strong>{' '}
                        · Lot <strong className="text-slate-200">{lotSize}</strong>
                      </div>
                    </div>

                    {isAdminSession ? (
                      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 font-mono tabular-nums">
                        <div>
                          <span className="text-slate-500 font-sans block">Price Movement</span>
                          <span className={`font-semibold ${signalColorClass}`}>
                            {stock.change >= 0 ? '+' : ''}₹{(stock.change || 0).toFixed(2)} (
                            {stock.changePercent > 0 ? '+' : ''}
                            {stock.changePercent.toFixed(2)}%)
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-500 font-sans block">Volume &amp; OI Spurt</span>
                          <span className="text-slate-200">
                            {(stock.volume / 100000).toFixed(1)}L ·{' '}
                            <strong className="text-orange-400">
                              +{(stock.oiChangePercent || 0).toFixed(1)}%
                            </strong>
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-500 font-sans block">9:25 Ref Level</span>
                          <span className="text-slate-200">
                            {isBullish ? 'H' : 'L'} ₹{refLevel.toFixed(2)}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-500 font-sans block">Signal Confirmation</span>
                          <span className={isTriggered ? 'text-emerald-400 font-semibold' : 'text-amber-300'}>
                            {isTriggered ? 'Breakout Confirmed' : 'Monitoring Level'}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-500 font-sans block">Target / SL Calc</span>
                          <span className="text-slate-200">
                            <span className="text-emerald-400">+{targetPct}%</span> /{' '}
                            <span className="text-rose-400">-{resolvedSlPct}%</span> ({rrDisplay})
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-500 font-sans block">ATM Est. Premium</span>
                          <span className="text-slate-200">
                            ₹{estPrem.toFixed(1)} →{' '}
                            <strong className="text-emerald-400">₹{optTargetPrem.toFixed(1)}</strong>
                          </span>
                        </div>
                      </div>
                    ) : (
                      /* Subscriber-safe expanded details — NO proprietary filter/candle/OI logic */
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 font-mono tabular-nums">
                        <div>
                          <span className="text-slate-500 font-sans block">Price Movement</span>
                          <span className={`font-semibold ${signalColorClass}`}>
                            {stock.change >= 0 ? '+' : ''}₹{(stock.change || 0).toFixed(2)} (
                            {stock.changePercent > 0 ? '+' : ''}
                            {stock.changePercent.toFixed(2)}%)
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-500 font-sans block">Entry / Current</span>
                          <span className="text-white font-semibold">
                            ₹{entryPrice.toFixed(2)}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-500 font-sans block">Target / Stop Loss</span>
                          <span>
                            <strong className="text-emerald-400">₹{targetPrice.toFixed(2)}</strong>
                            {' / '}
                            <strong className="text-rose-400">₹{stopLossPrice.toFixed(2)}</strong>
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-500 font-sans block">Signal Status</span>
                          <span className="text-orange-400 font-sans font-semibold">
                            {signal} · {strength} ({rrDisplay})
                          </span>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Slim Footer Summary */}
      <div className="px-3 py-1.5 border-t border-slate-800/70 bg-[#080d1a] flex items-center justify-between text-[11px] text-slate-500 font-mono tabular-nums">
        <span>
          {filteredStocks.length} of {stocks.length} qualified
        </span>
        <span>
          <span className="text-emerald-400">{bullishCount} BUY</span>
          {' · '}
          <span className="text-rose-400">{bearishCount} SELL</span>
        </span>
      </div>
        </>
      )}
    </section>
    </>
  );
};
