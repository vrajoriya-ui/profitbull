import React, { useState } from 'react';
import { StockQuote, Nifty50Data } from '../types/scanner';
import { TrendingUp, TrendingDown, Layers, CheckCircle2, XCircle, HelpCircle } from 'lucide-react';

interface StepPipelineProps {
  step1Gainers: StockQuote[];
  step1Losers: StockQuote[];
  step2Gainers: StockQuote[];
  step2Losers: StockQuote[];
  step3QualifiedList: StockQuote[];
  nifty: Nifty50Data;
  screeningActive: boolean;
  niftyConfirmed: boolean;
}

export const StepPipeline: React.FC<StepPipelineProps> = ({
  step1Gainers,
  step1Losers,
  step2Gainers,
  step2Losers,
  step3QualifiedList,
  nifty,
}) => {
  const [activeStepTab, setActiveStepTab] = useState<'step1' | 'step2' | 'step3' | 'step4'>('step1');

  const steps = [
    { id: 'step1' as const, meta: 'Step 1 · 9:20 AM', title: 'Top 10 Gainers & Losers' },
    { id: 'step2' as const, meta: 'Step 2 · Velocity', title: '2% Price Movement Filter' },
    { id: 'step3' as const, meta: 'Step 3 · Derivatives', title: 'OI Spurt > 7% Filter' },
    { id: 'step4' as const, meta: 'Step 4 · 9:25 AM', title: 'NIFTY Candle Confirmation' },
  ];

  return (
    <div className="space-y-4">
      {/* Step Pipeline Navigation Header */}
      <section className="bg-[#0c1426] border border-slate-800/80 rounded-2xl p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-800/80">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-xl bg-emerald-500/15 text-emerald-400">
              <Layers size={18} />
            </div>
            <div>
              <h2 className="font-display text-base sm:text-lg font-bold text-white tracking-tight">
                Intraday Screening Pipeline
              </h2>
              <p className="text-xs text-slate-400">
                Four-stage NSE qualification pipeline evaluated every 60 seconds.
              </p>
            </div>
          </div>
        </div>

        {/* Segmented Step Selector */}
        <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
          {steps.map((step) => {
            const active = activeStepTab === step.id;
            return (
              <button
                key={step.id}
                type="button"
                onClick={() => setActiveStepTab(step.id)}
                className={`min-h-[44px] px-3.5 py-2.5 rounded-xl border text-left transition-colors cursor-pointer ${
                  active
                    ? 'bg-emerald-500/10 border-emerald-500/50 text-white'
                    : 'bg-[#080f1f] border-slate-800/80 text-slate-400 hover:text-white hover:border-slate-700'
                }`}
              >
                <div className="text-[11px] font-mono text-slate-400">
                  {step.meta}
                </div>
                <div className="text-xs sm:text-sm font-semibold mt-0.5 truncate text-white">
                  {step.title}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* STEP 1 VIEW: TOP 10 GAINERS AND TOP 10 LOSERS */}
      {activeStepTab === 'step1' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Top 10 Gainers */}
          <div className="p-4 sm:p-5 rounded-2xl bg-[#0c1426] border border-slate-800/80">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800/80">
              <div className="flex items-center gap-2.5">
                <div className="p-1.5 rounded-lg bg-emerald-500/15 text-emerald-400">
                  <TrendingUp size={16} />
                </div>
                <div>
                  <h3 className="font-display text-sm sm:text-base font-bold text-white">
                    Top 10 Gainers (NSE F&amp;O)
                  </h3>
                  <div className="text-xs text-slate-400">
                    Sorted highest to lowest percentage change
                  </div>
                </div>
              </div>
              <span className="text-xs font-mono text-emerald-400 font-semibold">
                {step1Gainers.length} stocks
              </span>
            </div>

            <div className="mt-2 divide-y divide-slate-800/70">
              {step1Gainers.map((stock, i) => (
                <div
                  key={stock.symbol}
                  className="py-2.5 px-2 flex items-center justify-between hover:bg-[#080f1f]/70 rounded-lg transition-colors"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="w-6 text-slate-500 text-xs font-mono tabular-nums">
                      #{i + 1}
                    </span>
                    <div className="min-w-0">
                      <div className="font-semibold text-white text-sm flex items-center gap-2">
                        <span>{stock.symbol}</span>
                        {stock.changePercent >= 2.0 && (
                          <span className="text-[11px] font-mono text-emerald-400 font-semibold">
                            &ge;2%
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-400 truncate max-w-[180px] sm:max-w-[220px]">
                        {stock.name}
                      </div>
                    </div>
                  </div>

                  <div className="text-right font-mono shrink-0">
                    <div className="text-sm font-bold text-white tabular-nums">
                      ₹{stock.ltp.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                    </div>
                    <div className="text-xs font-bold text-emerald-400 tabular-nums">
                      +{stock.changePercent.toFixed(2)}%
                    </div>
                    <div className="text-[11px] text-slate-500 tabular-nums">
                      Vol {(stock.volume / 100000).toFixed(1)}L
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Top 10 Losers */}
          <div className="p-4 sm:p-5 rounded-2xl bg-[#0c1426] border border-slate-800/80">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800/80">
              <div className="flex items-center gap-2.5">
                <div className="p-1.5 rounded-lg bg-rose-500/15 text-rose-400">
                  <TrendingDown size={16} />
                </div>
                <div>
                  <h3 className="font-display text-sm sm:text-base font-bold text-white">
                    Top 10 Losers (NSE F&amp;O)
                  </h3>
                  <div className="text-xs text-slate-400">
                    Sorted lowest to highest percentage change
                  </div>
                </div>
              </div>
              <span className="text-xs font-mono text-rose-400 font-semibold">
                {step1Losers.length} stocks
              </span>
            </div>

            <div className="mt-2 divide-y divide-slate-800/70">
              {step1Losers.map((stock, i) => (
                <div
                  key={stock.symbol}
                  className="py-2.5 px-2 flex items-center justify-between hover:bg-[#080f1f]/70 rounded-lg transition-colors"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="w-6 text-slate-500 text-xs font-mono tabular-nums">
                      #{i + 1}
                    </span>
                    <div className="min-w-0">
                      <div className="font-semibold text-white text-sm flex items-center gap-2">
                        <span>{stock.symbol}</span>
                        {stock.changePercent <= -2.0 && (
                          <span className="text-[11px] font-mono text-rose-400 font-semibold">
                            &le;-2%
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-400 truncate max-w-[180px] sm:max-w-[220px]">
                        {stock.name}
                      </div>
                    </div>
                  </div>

                  <div className="text-right font-mono shrink-0">
                    <div className="text-sm font-bold text-white tabular-nums">
                      ₹{stock.ltp.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                    </div>
                    <div className="text-xs font-bold text-rose-400 tabular-nums">
                      {stock.changePercent.toFixed(2)}%
                    </div>
                    <div className="text-[11px] text-slate-500 tabular-nums">
                      Vol {(stock.volume / 100000).toFixed(1)}L
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* STEP 2 VIEW: 2% PRICE MOVEMENT FILTER */}
      {activeStepTab === 'step2' && (
        <section className="bg-[#0c1426] border border-slate-800/80 rounded-2xl p-4 sm:p-5">
          <div className="pb-4 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-display text-base font-bold text-white">
                Step 2: 2% Price Movement Filter
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Gainers must satisfy Change &ge; +2.00% and Losers must satisfy Change &le; -2.00%.
              </p>
            </div>
            <div className="flex items-center gap-3 text-xs font-mono">
              <span className="text-emerald-400 font-semibold tabular-nums">
                {step2Gainers.length} Qualified Gainers
              </span>
              <span className="text-slate-600">·</span>
              <span className="text-rose-400 font-semibold tabular-nums">
                {step2Losers.length} Qualified Losers
              </span>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div>
              <div className="text-xs font-semibold text-emerald-400 mb-2 flex items-center justify-between">
                <span>Qualified Gainers (&ge; +2%)</span>
                <span className="font-mono tabular-nums">{step2Gainers.length} stocks</span>
              </div>
              <div className="divide-y divide-slate-800/70 bg-[#080f1f] rounded-xl px-3">
                {step2Gainers.map((s) => (
                  <div key={s.symbol} className="py-2.5 flex items-center justify-between text-xs gap-3">
                    <div className="min-w-0">
                      <span className="font-semibold text-white">{s.symbol}</span>
                      <span className="text-slate-400 ml-2 truncate">{s.name}</span>
                    </div>
                    <div className="text-right font-mono shrink-0">
                      <span className="text-white font-semibold mr-3 tabular-nums">₹{s.ltp.toFixed(2)}</span>
                      <span className="text-emerald-400 font-bold tabular-nums">+{s.changePercent.toFixed(2)}%</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <div className="text-xs font-semibold text-rose-400 mb-2 flex items-center justify-between">
                <span>Qualified Losers (&le; -2%)</span>
                <span className="font-mono tabular-nums">{step2Losers.length} stocks</span>
              </div>
              <div className="divide-y divide-slate-800/70 bg-[#080f1f] rounded-xl px-3">
                {step2Losers.map((s) => (
                  <div key={s.symbol} className="py-2.5 flex items-center justify-between text-xs gap-3">
                    <div className="min-w-0">
                      <span className="font-semibold text-white">{s.symbol}</span>
                      <span className="text-slate-400 ml-2 truncate">{s.name}</span>
                    </div>
                    <div className="text-right font-mono shrink-0">
                      <span className="text-white font-semibold mr-3 tabular-nums">₹{s.ltp.toFixed(2)}</span>
                      <span className="text-rose-400 font-bold tabular-nums">{s.changePercent.toFixed(2)}%</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* STEP 3 VIEW: OPEN INTEREST (OI) SPURT FILTER */}
      {activeStepTab === 'step3' && (
        <section className="bg-[#0c1426] border border-slate-800/80 rounded-2xl p-4 sm:p-5">
          <div className="pb-4 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-display text-base font-bold text-white">
                Step 3: Open Interest (OI) Spurt Filter (&gt; +7%)
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                OI Change &gt; 7% qualifies the stock. Missing derivative feeds are marked unavailable and excluded.
              </p>
            </div>
            <span className="text-xs font-mono text-amber-300 font-semibold tabular-nums">
              {step3QualifiedList.length} Qualified via OI Spurt
            </span>
          </div>

          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-800/80 text-[11px] font-medium text-slate-400">
                  <th className="py-2.5 px-3">Symbol</th>
                  <th className="py-2.5 px-3 text-right">Price Change %</th>
                  <th className="py-2.5 px-3 text-right">OI Contracts</th>
                  <th className="py-2.5 px-3 text-right">OI Change %</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-3">Evaluation Note</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {[...step2Gainers, ...step2Losers].map((s) => {
                  const isQualified = s.oiQualification === 'QUALIFIED';
                  const isMissing = s.oiQualification === 'DATA UNAVAILABLE';

                  return (
                    <tr key={s.symbol} className="hover:bg-[#080f1f]/70 transition-colors">
                      <td className="py-3 px-3 font-semibold text-white">
                        {s.symbol}
                      </td>
                      <td
                        className={`py-3 px-3 text-right font-mono font-bold tabular-nums ${
                          s.changePercent > 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {s.changePercent > 0 ? '+' : ''}{s.changePercent.toFixed(2)}%
                      </td>
                      <td className="py-3 px-3 text-right font-mono text-slate-300 tabular-nums">
                        {s.oi ? s.oi.toLocaleString('en-IN') : '—'}
                      </td>
                      <td className="py-3 px-3 text-right font-mono font-bold text-amber-300 tabular-nums">
                        {s.oiChangePercent !== null ? `+${s.oiChangePercent.toFixed(1)}%` : '—'}
                      </td>
                      <td className="py-3 px-3">
                        {isQualified ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-400">
                            <CheckCircle2 size={13} />
                            Qualified
                          </span>
                        ) : isMissing ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-400">
                            <HelpCircle size={13} />
                            Data Unavailable
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-400">
                            <XCircle size={13} />
                            Not Qualified
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-3 text-xs text-slate-400">
                        {isQualified
                          ? 'OI spurt exceeds 7% build-up threshold'
                          : isMissing
                          ? 'Official derivative feed unavailable'
                          : 'OI surge below 7% minimum requirement'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* STEP 4 VIEW: NIFTY 50 CANDLE CONFIRMATION */}
      {activeStepTab === 'step4' && (
        <section className="bg-[#0c1426] border border-slate-800/80 rounded-2xl p-4 sm:p-5">
          <div className="pb-4 border-b border-slate-800/80">
            <h3 className="font-display text-base font-bold text-white">
              Step 4: NIFTY 50 Opening Candle Confirmation (9:15 – 9:25 AM)
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              The opening 10-minute candle defines market bias and directional trade clearance.
            </p>
          </div>

          <div className="mt-4 grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-slate-800/80 bg-[#080f1f] rounded-xl">
            <div className="p-4">
              <div className="text-xs font-medium text-slate-400 mb-3">
                9:15–9:25 AM OHLC
              </div>
              <div className="space-y-2 font-mono text-xs">
                <div className="flex justify-between">
                  <span className="text-slate-400">Open</span>
                  <span className="text-white font-semibold tabular-nums">{nifty.candle915To925.open.toFixed(2)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">High</span>
                  <span className="text-emerald-400 font-semibold tabular-nums">{nifty.candle915To925.high.toFixed(2)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Low</span>
                  <span className="text-rose-400 font-semibold tabular-nums">{nifty.candle915To925.low.toFixed(2)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Close</span>
                  <span className="text-white font-semibold tabular-nums">{nifty.candle915To925.close.toFixed(2)}</span>
                </div>
              </div>
            </div>

            <div className="p-4">
              <div className="text-xs font-medium text-slate-400 mb-2">
                Candle Outcome
              </div>
              <div
                className={`text-sm font-bold font-mono ${
                  nifty.candleStatus === 'GREEN'
                    ? 'text-emerald-400'
                    : nifty.candleStatus === 'RED'
                    ? 'text-rose-400'
                    : 'text-amber-400'
                }`}
              >
                {nifty.candleStatus === 'GREEN' && 'Green Candle (Close > Open)'}
                {nifty.candleStatus === 'RED' && 'Red Candle (Close < Open)'}
                {nifty.candleStatus === 'DOJI' && 'Doji Candle (Close = Open)'}
                {nifty.candleStatus === 'PENDING' && 'Formation in Progress'}
              </div>
              <p className="text-xs text-slate-400 mt-2 leading-relaxed">
                {nifty.candleStatus === 'GREEN' &&
                  'Permits both Qualified Gainers and Qualified Losers for breakout monitoring.'}
                {nifty.candleStatus === 'RED' &&
                  'Bearish session filter: excludes gainers and focuses on Qualified Losers.'}
                {nifty.candleStatus === 'DOJI' &&
                  'Doji equilibrium detected; directional bias is neutralized.'}
                {nifty.candleStatus === 'PENDING' &&
                  'Screening holds until the 9:25 AM candle completes.'}
              </p>
            </div>

            <div className="p-4">
              <div className="text-xs font-medium text-slate-400 mb-3">
                Rule Clearance Matrix
              </div>
              <div className="space-y-2.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-slate-400">Long Watchlist</span>
                  <span
                    className={`font-semibold font-mono ${
                      nifty.candleStatus === 'GREEN' ? 'text-emerald-400' : 'text-slate-500'
                    }`}
                  >
                    {nifty.candleStatus === 'GREEN' ? 'Approved' : 'Blocked'}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-400">Short Watchlist</span>
                  <span
                    className={`font-semibold font-mono ${
                      nifty.candleStatus === 'GREEN' || nifty.candleStatus === 'RED'
                        ? 'text-emerald-400'
                        : 'text-slate-500'
                    }`}
                  >
                    {nifty.candleStatus === 'GREEN' || nifty.candleStatus === 'RED' ? 'Approved' : 'Blocked'}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-400">Breakout Monitor</span>
                  <span className="text-emerald-400 font-semibold font-mono">Armed</span>
                </div>
              </div>
            </div>
          </div>
        </section>
      )}
    </div>
  );
};
