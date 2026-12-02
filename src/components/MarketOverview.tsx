import React, { useState } from 'react';
import {
  Nifty50Data,
  MarketSessionStatus,
  MarketSentimentData,
  StockQuote,
} from '../types/scanner';
import {
  TrendingUp,
  TrendingDown,
  Clock,
  ShieldAlert,
  CheckCircle2,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { useSubscriberLanguage } from '../i18n/LanguageContext';

interface MarketOverviewProps {
  nifty: Nifty50Data;
  bankNifty?: Nifty50Data;
  marketStatus: MarketSessionStatus;
  istTime: string;
  lastRefreshTime: string;
  screeningActive: boolean;
  niftyConfirmed: boolean;
  mode: 'LIVE' | 'REPLAY';
  marketSentiment?: MarketSentimentData;
  step1Gainers?: StockQuote[];
  step1Losers?: StockQuote[];
  isAdminSession?: boolean;
}

export const MarketOverview: React.FC<MarketOverviewProps> = ({
  nifty,
  bankNifty,
  marketStatus,
  istTime,
  lastRefreshTime,
  screeningActive,
  niftyConfirmed,
  mode,
  marketSentiment,
  step1Gainers = [],
  step1Losers = [],
  isAdminSession = false,
}) => {
  const { t } = useSubscriberLanguage();
  const isNiftyGreen = nifty.change >= 0;
  const isBankNiftyGreen = (bankNifty?.change ?? 0) >= 0;
  const candleStatus = nifty.candleStatus;
  // Collapsible Admin internals (collapsed by default to keep qualified stocks immediately visible)
  const [showAdminInternals, setShowAdminInternals] = useState<boolean>(false);

  const sentimentData: MarketSentimentData = React.useMemo(() => {
    if (marketSentiment) return marketSentiment;

    const gainersVolume = step1Gainers.reduce((acc, s) => acc + s.volume, 0);
    const losersVolume = step1Losers.reduce((acc, s) => acc + s.volume, 0);
    const gainersTurnoverCr = Number(step1Gainers.reduce((acc, s) => acc + s.turnoverCr, 0).toFixed(2));
    const losersTurnoverCr = Number(step1Losers.reduce((acc, s) => acc + s.turnoverCr, 0).toFixed(2));

    const totalVol = gainersVolume + losersVolume;
    const gainersPercentage = totalVol > 0 ? Number(((gainersVolume / totalVol) * 100).toFixed(1)) : 50;
    const losersPercentage = totalVol > 0 ? Number(((losersVolume / totalVol) * 100).toFixed(1)) : 50;
    const ratio = losersVolume > 0 ? Number((gainersVolume / losersVolume).toFixed(2)) : 1;

    let sentiment: 'STRONGLY BULLISH' | 'BULLISH' | 'NEUTRAL' | 'BEARISH' | 'STRONGLY BEARISH' = 'NEUTRAL';
    let dominantSide: 'BUYERS' | 'SELLERS' | 'BALANCED' = 'BALANCED';

    if (ratio >= 1.5) {
      sentiment = 'STRONGLY BULLISH';
      dominantSide = 'BUYERS';
    } else if (ratio >= 1.15) {
      sentiment = 'BULLISH';
      dominantSide = 'BUYERS';
    } else if (ratio <= 0.67) {
      sentiment = 'STRONGLY BEARISH';
      dominantSide = 'SELLERS';
    } else if (ratio <= 0.85) {
      sentiment = 'BEARISH';
      dominantSide = 'SELLERS';
    }

    return {
      ratio,
      sentiment,
      gainersVolume,
      losersVolume,
      gainersPercentage,
      losersPercentage,
      gainersTurnoverCr,
      losersTurnoverCr,
      dominantSide,
    };
  }, [marketSentiment, step1Gainers, step1Losers]);

  const formatVolume = (vol: number) => {
    if (vol >= 10000000) return `${(vol / 10000000).toFixed(2)} Cr`;
    if (vol >= 100000) return `${(vol / 100000).toFixed(1)} L`;
    return vol.toLocaleString('en-IN');
  };

  const isSentimentBullish = sentimentData.ratio >= 1.15;
  const isSentimentBearish = sentimentData.ratio <= 0.85;

  return (
    <section className="bg-[#0b1120] border border-slate-800/80 rounded-xl overflow-hidden">
      {/* Ultra-Slim Single-Row Live Market Ticker Strip */}
      <div className="px-3 py-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 text-xs font-mono tabular-nums">
        <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1">
          {/* NIFTY 50 */}
          <div className="inline-flex items-center gap-1.5">
            <span className="font-sans text-[11px] font-semibold text-slate-400">NIFTY</span>
            <span className="font-bold text-white">
              {nifty.ltp.toLocaleString('en-IN', { maximumFractionDigits: 1 })}
            </span>
            <span
              className={`inline-flex items-center text-[11px] font-semibold ${
                isNiftyGreen ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              {isNiftyGreen ? <TrendingUp size={11} className="mr-0.5" /> : <TrendingDown size={11} className="mr-0.5" />}
              {isNiftyGreen ? '+' : ''}
              {nifty.changePercent}%
            </span>
          </div>

          <span className="text-slate-700" aria-hidden="true">|</span>

          {/* BANK NIFTY */}
          <div className="inline-flex items-center gap-1.5">
            <span className="font-sans text-[11px] font-semibold text-slate-400">BANKNIFTY</span>
            <span className="font-bold text-white">
              {(bankNifty?.ltp ?? 52180.5).toLocaleString('en-IN', { maximumFractionDigits: 1 })}
            </span>
            <span
              className={`inline-flex items-center text-[11px] font-semibold ${
                isBankNiftyGreen ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              {isBankNiftyGreen ? '+' : ''}
              {(bankNifty?.changePercent ?? 0.83).toFixed(2)}%
            </span>
          </div>

          {mode === 'REPLAY' && (
            <span className="text-[11px] font-sans font-semibold text-orange-400">
              · Replay
            </span>
          )}
        </div>

        <div className="flex items-center gap-3 text-[11px] text-slate-400">
          <span
            className={`font-sans font-semibold ${
              marketStatus === 'OPEN'
                ? 'text-emerald-400'
                : marketStatus === 'PRE_MARKET'
                ? 'text-amber-300'
                : 'text-slate-400'
            }`}
          >
            {marketStatus === 'OPEN' ? 'Market Open' : marketStatus.replace('_', ' ')}
          </span>
          <span className="inline-flex items-center gap-1 text-slate-300">
            <Clock size={11} className="text-slate-500" />
            <span>{istTime}</span>
          </span>
          <span className="hidden sm:inline text-slate-500">
            Sync {lastRefreshTime}
          </span>

          {isAdminSession && (
            <button
              type="button"
              onClick={() => setShowAdminInternals((v) => !v)}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#050914] hover:bg-slate-800 border border-slate-800 text-[11px] font-sans font-medium text-slate-300 hover:text-white cursor-pointer transition-colors"
            >
              <span>Filters</span>
              {showAdminInternals ? (
                <ChevronUp size={12} className="text-orange-400" />
              ) : (
                <ChevronDown size={12} />
              )}
            </button>
          )}
        </div>
      </div>

      {/* Collapsible Admin-Only Strategy & Volume Internals */}
      {isAdminSession && showAdminInternals && (
        <div className="border-t border-slate-800/80 bg-[#080d1a]">
          <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-800/70 text-xs">
            <div className="p-3">
              <div className="text-[11px] text-slate-400">{t.marketOverview.marketDirection}</div>
              <div
                className={`mt-0.5 font-bold ${
                  nifty.marketDirection === 'BULLISH'
                    ? 'text-emerald-400'
                    : nifty.marketDirection === 'BEARISH'
                    ? 'text-rose-400'
                    : 'text-amber-300'
                }`}
              >
                {nifty.marketDirection}
              </div>
            </div>

            <div className="p-3">
              <div className="text-[11px] text-slate-400">9:15–9:25 Candle</div>
              <div className="mt-0.5 flex items-center gap-1.5 font-mono">
                <span
                  className={`font-bold ${
                    candleStatus === 'GREEN'
                      ? 'text-emerald-400'
                      : candleStatus === 'RED'
                      ? 'text-rose-400'
                      : 'text-amber-300'
                  }`}
                >
                  {candleStatus}
                </span>
                {candleStatus !== 'PENDING' ? (
                  <CheckCircle2 size={12} className="text-emerald-400" />
                ) : (
                  <Clock size={12} className="text-amber-400" />
                )}
                <span className="text-[11px] text-slate-400">
                  O {nifty.candle915To925.open.toFixed(0)} · C {nifty.candle915To925.close.toFixed(0)}
                </span>
              </div>
            </div>

            <div className="p-3">
              <div className="text-[11px] text-slate-400">Volume Sentiment</div>
              <div className="mt-0.5 font-mono tabular-nums flex items-center gap-1.5">
                <span
                  className={`font-bold ${
                    isSentimentBullish
                      ? 'text-emerald-400'
                      : isSentimentBearish
                      ? 'text-rose-400'
                      : 'text-amber-300'
                  }`}
                >
                  {sentimentData.ratio.toFixed(2)}x
                </span>
                <span className="text-[11px] text-slate-400">
                  {sentimentData.gainersPercentage}% / {sentimentData.losersPercentage}%
                </span>
              </div>
            </div>

            <div className="p-3">
              <div className="text-[11px] text-slate-400">Scanner Stage</div>
              <div className="mt-0.5 font-semibold text-slate-100">
                {niftyConfirmed
                  ? t.marketOverview.activeScan
                  : screeningActive
                  ? t.marketOverview.preLockScan
                  : t.marketOverview.waiting920}
              </div>
            </div>
          </div>

          <div className="px-3 py-2 border-t border-slate-800/70 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums">
            <div className="flex-1 min-w-[160px] h-1.5 rounded-full bg-slate-900 overflow-hidden flex">
              <div
                style={{ width: `${sentimentData.gainersPercentage}%` }}
                className="h-full bg-emerald-500"
              />
              <div
                style={{ width: `${sentimentData.losersPercentage}%` }}
                className="h-full bg-rose-500"
              />
            </div>
            <span className="text-emerald-400">
              Buy {formatVolume(sentimentData.gainersVolume)}
            </span>
            <span className="text-rose-400">
              Sell {formatVolume(sentimentData.losersVolume)}
            </span>
          </div>

          {!niftyConfirmed && (
            <div className="px-3 py-2 bg-amber-950/30 border-t border-amber-500/30 flex items-center gap-2 text-[11px] text-amber-200">
              <AlertTriangle size={13} className="text-amber-400 shrink-0" />
              <span>{t.marketOverview.candleFormingNotice}</span>
            </div>
          )}

          {niftyConfirmed && candleStatus === 'RED' && (
            <div className="px-3 py-2 bg-rose-950/30 border-t border-rose-500/30 flex items-center gap-2 text-[11px] text-rose-200">
              <ShieldAlert size={13} className="text-rose-400 shrink-0" />
              <span>{t.marketOverview.redCandleNotice}</span>
            </div>
          )}

          {niftyConfirmed && candleStatus === 'DOJI' && (
            <div className="px-3 py-2 bg-amber-950/30 border-t border-amber-500/30 flex items-center gap-2 text-[11px] text-amber-200">
              <AlertTriangle size={13} className="text-amber-400 shrink-0" />
              <span>{t.marketOverview.dojiCandleNotice}</span>
            </div>
          )}
        </div>
      )}
    </section>
  );
};
