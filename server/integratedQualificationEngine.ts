import {
  IntegratedOpportunitiesResponse,
  IntegratedRuleContribution,
  IntegratedRuleEngineId,
  IntegratedTradeOpportunity,
  StockQuote,
} from '../src/types/scanner.js';
import { marketEngine } from './marketEngine.js';
import { foTradingEngine } from './foTradingEngine.js';
import { sensexOptionsEngine } from './sensexOptionsEngine.js';
import { highVolumeOptionsEngine } from './highVolumeOptionsEngine.js';
import { directionalMomentumEngine } from './directionalMomentumEngine.js';

interface CandidateAccumulator {
  key: string;
  symbol: string;
  displayName: string;
  instrumentCategory: IntegratedTradeOpportunity['instrumentCategory'];
  optionType: 'CE' | 'PE' | 'FUT';
  contractSymbol: string;
  strikePrice: number | null;
  spotPrice: number;
  entryPrice: number;
  stopLossPrice: number;
  targetPrice: number;
  riskRewardRatio: number;
  changePercent: number;
  oiChangePercent: number | null;
  volume: number;
  dataSource: string;
  contributions: Map<IntegratedRuleEngineId, IntegratedRuleContribution>;
  matchedRules: Set<string>;
}

function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, val));
}

function normalizeSymbol(raw: string): string {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
}

function inferCategory(
  symbol: string,
  foCategory?: string
): IntegratedTradeOpportunity['instrumentCategory'] {
  const sym = normalizeSymbol(symbol);
  if (sym === 'NIFTY' || sym === 'NIFTY50' || foCategory === 'NIFTY') return 'NIFTY';
  if (sym === 'BANKNIFTY' || sym === 'NIFTYBANK' || foCategory === 'BANKNIFTY') return 'BANKNIFTY';
  if (sym === 'SENSEX' || sym === 'BSESENSEX') return 'SENSEX';
  if (foCategory === 'COMMODITY') return 'COMMODITY';
  return 'STOCK_FO';
}

function scoreStockBreakoutRule(stock: StockQuote, niftyStatus: string): {
  optionType: 'CE' | 'PE';
  score: number;
  qualified: boolean;
  rules: string[];
  summary: string;
} {
  const isBullish = stock.changePercent >= 0;
  const optionType: 'CE' | 'PE' = stock.atmOptionType || (isBullish ? 'CE' : 'PE');
  const rules: string[] = [];
  let score = 0;

  if (stock.step1GainerRank && isBullish) {
    score += 18;
    rules.push(`Top-10 Gainer #${stock.step1GainerRank} (+${stock.changePercent.toFixed(2)}%)`);
  } else if (stock.step1LoserRank && !isBullish) {
    score += 18;
    rules.push(`Top-10 Loser #${stock.step1LoserRank} (${stock.changePercent.toFixed(2)}%)`);
  }

  if (stock.step2PriceQualified) {
    score += 16;
    rules.push(`Price Momentum Qualified (${stock.changePercent >= 0 ? '+' : ''}${stock.changePercent.toFixed(2)}%)`);
  }

  if (stock.step3OiQualified && stock.oiChangePercent !== null) {
    score += 22;
    rules.push(`OI Spurt +${stock.oiChangePercent.toFixed(1)}% (>7% Rule)`);
  } else if (stock.oiChangePercent !== null && stock.oiChangePercent >= 4) {
    score += 10;
  }

  if (stock.step4NiftyQualified) {
    score += 14;
    rules.push(`NIFTY 50 ${niftyStatus} Aligned`);
  }

  if (
    (optionType === 'CE' && stock.breakoutStatus === 'BUY_CALL_TRIGGERED') ||
    (optionType === 'PE' && stock.breakoutStatus === 'BUY_PUT_TRIGGERED')
  ) {
    score += 18;
    rules.push(
      optionType === 'CE'
        ? `9:15–9:25 High Breakout > ₹${stock.referenceCandle.high.toFixed(2)}`
        : `9:15–9:25 Low Breakdown < ₹${stock.referenceCandle.low.toFixed(2)}`
    );
  } else if (stock.referenceCandle?.isConfirmed) {
    score += 6;
  }

  if (stock.isFullyQualified) {
    score += 12;
    rules.push('Stock Pipeline Fully Qualified');
  }

  if (stock.rankPosition === 1 || stock.rankPosition === 2) {
    score += 6;
    rules.push(`Top-${stock.rankPosition} Priority Rank`);
  }

  const normalizedScore = Math.round(clamp(score, 0, 100));
  const summary =
    rules.length > 0
      ? rules.slice(0, 2).join(' · ')
      : `Price ${stock.changePercent >= 0 ? '+' : ''}${stock.changePercent.toFixed(2)}%`;

  return {
    optionType,
    score: normalizedScore,
    qualified: Boolean(stock.isFullyQualified),
    rules,
    summary,
  };
}

class IntegratedQualificationEngine {
  public async evaluateIntegratedOpportunities(options?: {
    limit?: number;
    forceRefresh?: boolean;
  }): Promise<IntegratedOpportunitiesResponse> {
    const limit = Math.max(1, Math.min(30, Math.floor(options?.limit ?? 12)));
    const forceRefresh = Boolean(options?.forceRefresh);

    // 1. Gather live market & signal snapshots across ALL 5 engines simultaneously without altering any engine rules
    const scannerState = marketEngine.refreshMarketData(forceRefresh);
    const foConfig = foTradingEngine.getStrategyConfig('global');
    const foSignals = foTradingEngine.generateFOSignals(scannerState, foConfig);

    const systemActor = {
      subscriberId: 'system-integrated-scorer',
      email: 'system@profitbull.in',
      fullName: 'System Integrated Scorer',
      role: 'ADMIN' as const,
    };

    const [hvResult, dirResult, sensexResult] = await Promise.allSettled([
      highVolumeOptionsEngine.getDashboardData(systemActor, { forceRefresh }),
      directionalMomentumEngine.getDashboardData(systemActor, { forceRefresh }),
      sensexOptionsEngine.getDashboardData(systemActor, { forceRefresh }),
    ]);

    const hvData = hvResult.status === 'fulfilled' ? hvResult.value : null;
    const dirData = dirResult.status === 'fulfilled' ? dirResult.value : null;
    const sensexData = sensexResult.status === 'fulfilled' ? sensexResult.value : null;

    const candidates = new Map<string, CandidateAccumulator>();

    const getOrCreate = (params: {
      symbol: string;
      displayName?: string;
      instrumentCategory: IntegratedTradeOpportunity['instrumentCategory'];
      optionType: 'CE' | 'PE' | 'FUT';
      contractSymbol?: string;
      strikePrice?: number | null;
      spotPrice?: number;
      entryPrice?: number;
      stopLossPrice?: number;
      targetPrice?: number;
      riskRewardRatio?: number;
      changePercent?: number;
      oiChangePercent?: number | null;
      volume?: number;
      dataSource?: string;
    }): CandidateAccumulator => {
      const sym = normalizeSymbol(params.symbol);
      const key = `${sym}::${params.optionType}`;
      let acc = candidates.get(key);
      if (!acc) {
        const entry = Number(params.entryPrice || 0);
        const sl = Number(params.stopLossPrice || (entry > 0 ? Number((entry * 0.85).toFixed(2)) : 0));
        const tgt = Number(params.targetPrice || (entry > 0 ? Number((entry * 1.3).toFixed(2)) : 0));
        acc = {
          key,
          symbol: sym,
          displayName: params.displayName || sym,
          instrumentCategory: params.instrumentCategory,
          optionType: params.optionType,
          contractSymbol:
            params.contractSymbol ||
            (params.strikePrice ? `${sym} ${params.strikePrice} ${params.optionType}` : `${sym} ${params.optionType}`),
          strikePrice: params.strikePrice ?? null,
          spotPrice: Number(params.spotPrice || 0),
          entryPrice: entry,
          stopLossPrice: sl,
          targetPrice: tgt,
          riskRewardRatio: Number(params.riskRewardRatio || 2),
          changePercent: Number(params.changePercent || 0),
          oiChangePercent: params.oiChangePercent ?? null,
          volume: Number(params.volume || 0),
          dataSource: params.dataSource || 'LIVE_INTEGRATED',
          contributions: new Map(),
          matchedRules: new Set(),
        };
        candidates.set(key, acc);
      } else {
        // Enrich missing fields with best available live contract pricing & metrics
        if ((!acc.contractSymbol || acc.contractSymbol === `${sym} ${params.optionType}`) && params.contractSymbol) {
          acc.contractSymbol = params.contractSymbol;
        }
        if (acc.strikePrice === null && params.strikePrice != null) {
          acc.strikePrice = params.strikePrice;
        }
        if (acc.spotPrice <= 0 && params.spotPrice && params.spotPrice > 0) {
          acc.spotPrice = params.spotPrice;
        }
        if (acc.entryPrice <= 0 && params.entryPrice && params.entryPrice > 0) {
          acc.entryPrice = params.entryPrice;
        }
        if (acc.stopLossPrice <= 0 && params.stopLossPrice && params.stopLossPrice > 0) {
          acc.stopLossPrice = params.stopLossPrice;
        }
        if (acc.targetPrice <= 0 && params.targetPrice && params.targetPrice > 0) {
          acc.targetPrice = params.targetPrice;
        }
        if (params.volume && params.volume > acc.volume) {
          acc.volume = params.volume;
        }
        if (
          params.oiChangePercent != null &&
          (acc.oiChangePercent === null || Math.abs(params.oiChangePercent) > Math.abs(acc.oiChangePercent))
        ) {
          acc.oiChangePercent = params.oiChangePercent;
        }
        if (Math.abs(params.changePercent || 0) > Math.abs(acc.changePercent)) {
          acc.changePercent = Number(params.changePercent || 0);
        }
      }
      return acc;
    };

    // ── ENGINE 1: Stock Breakout + OI + Reference Candle + NIFTY Pipeline ──
    const stockPoolMap = new Map<string, StockQuote>();
    for (const s of [
      ...(scannerState.finalShortlist || []),
      ...(scannerState.top2Bullish || []),
      ...(scannerState.top2Bearish || []),
      ...(scannerState.step1Gainers || []),
      ...(scannerState.step1Losers || []),
    ]) {
      if (s?.symbol && !stockPoolMap.has(s.symbol)) {
        stockPoolMap.set(s.symbol, s);
      }
    }
    const stockPool = Array.from(stockPoolMap.values());
    let stockQualifiedCount = 0;

    for (const stock of stockPool) {
      const evaluated = scoreStockBreakoutRule(stock, scannerState.nifty50?.candleStatus || 'PENDING');
      if (evaluated.qualified) stockQualifiedCount += 1;
      const estPrem = stock.atmEstimatedPremium || 0;
      const acc = getOrCreate({
        symbol: stock.symbol,
        displayName: stock.name || stock.symbol,
        instrumentCategory: 'STOCK_FO',
        optionType: evaluated.optionType,
        contractSymbol:
          stock.atmContractSymbol ||
          (stock.atmStrike ? `${stock.symbol} ${stock.atmStrike} ${evaluated.optionType}` : undefined),
        strikePrice: stock.atmStrike ?? null,
        spotPrice: stock.ltp,
        entryPrice: estPrem,
        stopLossPrice: estPrem > 0 ? Number((estPrem * 0.85).toFixed(2)) : 0,
        targetPrice: estPrem > 0 ? Number((estPrem * 1.3).toFixed(2)) : 0,
        riskRewardRatio: 2.0,
        changePercent: stock.changePercent,
        oiChangePercent: stock.oiChangePercent,
        volume: stock.volume,
        dataSource: scannerState.dataSource?.provider || 'LIVE_MARKET',
      });

      acc.contributions.set('STOCK_BREAKOUT_OI', {
        engineId: 'STOCK_BREAKOUT_OI',
        engineLabel: 'Stock Breakout + OI',
        qualified: evaluated.qualified,
        engineScore: evaluated.score,
        summary: evaluated.summary,
      });
      for (const r of evaluated.rules) acc.matchedRules.add(r);
    }

    // ── ENGINE 2: F&O ATM Options Momentum & Commodity Engine ──
    let foQualifiedCount = 0;
    for (const sig of foSignals) {
      if (!sig?.symbol) continue;
      if (sig.isValidSignal || sig.buySignalStatus === 'QUALIFIED BUY') foQualifiedCount += 1;

      const optType: 'CE' | 'PE' | 'FUT' =
        sig.optionType === 'CE' || sig.optionType === 'PE' ? sig.optionType : 'FUT';
      const rawScore = Number(sig.momentumScore || 0);
      let engineScore = rawScore > 0 ? rawScore : 25;
      if (sig.isValidSignal) engineScore = Math.max(engineScore, 68);
      if (sig.buySignalStatus === 'QUALIFIED BUY') engineScore += 12;
      if (sig.isTop2HighVolume) engineScore += 8;
      if (sig.oiConfirmed) engineScore += 5;
      if (sig.trendConfirmed) engineScore += 5;
      if (sig.spreadAcceptable) engineScore += 3;
      engineScore = Math.round(clamp(engineScore, 0, 100));

      const acc = getOrCreate({
        symbol: sig.symbol,
        displayName: sig.name || sig.symbol,
        instrumentCategory: inferCategory(sig.symbol, sig.category),
        optionType: optType,
        contractSymbol: sig.optionSymbol,
        strikePrice: sig.strikePrice || null,
        spotPrice: sig.underlyingSpot,
        entryPrice: sig.entryPrice,
        stopLossPrice: sig.stopLossPrice,
        targetPrice: sig.targetPrice,
        riskRewardRatio: sig.riskRewardRatio || 2,
        changePercent: sig.priceMovePct ?? sig.momentum1mPct ?? 0,
        oiChangePercent: sig.oiChangePercent ?? null,
        volume: sig.optionVolume || sig.volume || 0,
        dataSource: sig.exchange || 'NFO',
      });

      // Prefer exact F&O option contract entry/SL/Target over estimated stock premiums
      if (sig.entryPrice > 0) {
        acc.contractSymbol = sig.optionSymbol || acc.contractSymbol;
        acc.strikePrice = sig.strikePrice || acc.strikePrice;
        acc.entryPrice = sig.entryPrice;
        acc.stopLossPrice = sig.stopLossPrice;
        acc.targetPrice = sig.targetPrice;
        acc.riskRewardRatio = sig.riskRewardRatio || acc.riskRewardRatio;
      }

      const foRules: string[] = [];
      if (sig.buySignalStatus === 'QUALIFIED BUY') foRules.push('F&O ATM Qualified BUY');
      if (sig.isTop2HighVolume) foRules.push('Top-2 High Volume F&O');
      if (sig.oiConfirmed) foRules.push('F&O OI Confirmed');
      if (sig.trendConfirmed) foRules.push('1m & 5m Trend Aligned');
      if (sig.riskRewardValidated) foRules.push(`1:${(sig.riskRewardRatio || 2).toFixed(1)} R:R Validated`);
      if (Array.isArray(sig.qualificationNotes)) {
        for (const note of sig.qualificationNotes.slice(0, 2)) {
          if (note) foRules.push(note);
        }
      }

      const prev = acc.contributions.get('FO_ATM_MOMENTUM');
      if (!prev || engineScore > prev.engineScore) {
        acc.contributions.set('FO_ATM_MOMENTUM', {
          engineId: 'FO_ATM_MOMENTUM',
          engineLabel: 'F&O ATM Momentum',
          qualified: Boolean(sig.isValidSignal || sig.buySignalStatus === 'QUALIFIED BUY'),
          engineScore,
          summary: foRules.slice(0, 2).join(' · ') || sig.reason || 'F&O Momentum Monitored',
        });
      }
      for (const r of foRules) acc.matchedRules.add(r);
    }

    // ── ENGINE 3: High Volume + OI Options Strategy ──
    const hvSignals = [
      ...(hvData?.qualifiedSignals || []),
      ...(hvData?.noTradeSignals || []),
    ];
    let hvQualifiedCount = 0;
    for (const sig of hvSignals) {
      if (!sig?.symbol || !sig.optionType) continue;
      if (sig.confirmed) hvQualifiedCount += 1;

      const engineScore = Math.round(
        clamp(
          (sig.strengthScore || 0) * 0.65 +
            (sig.liquidityScore || 0) * 0.2 +
            (sig.confirmed ? 15 : 0),
          0,
          100
        )
      );

      const acc = getOrCreate({
        symbol: sig.symbol,
        displayName: sig.symbol,
        instrumentCategory: inferCategory(sig.symbol),
        optionType: sig.optionType,
        contractSymbol: sig.tradingsymbol || undefined,
        strikePrice: sig.strikePrice,
        spotPrice: sig.spotPrice,
        entryPrice: sig.entryPrice,
        stopLossPrice: sig.initialStopLoss,
        targetPrice:
          sig.entryPrice > 0 && sig.initialStopLoss > 0
            ? Number((sig.entryPrice + Math.max(5, sig.entryPrice - sig.initialStopLoss) * 2).toFixed(2))
            : 0,
        riskRewardRatio: 2.0,
        changePercent: sig.spotChangePercent,
        oiChangePercent: sig.oiChangePercent,
        volume: sig.volume,
        dataSource: sig.dataSource || 'NSE_OPTION_CHAIN',
      });

      const hvRules: string[] = [];
      if (sig.confirmed) hvRules.push('High Vol + OI Confirmed');
      if (sig.volumeSurgeRatio >= 1.5) hvRules.push(`Volume Surge ${sig.volumeSurgeRatio.toFixed(1)}x`);
      if (sig.oiChangePercent >= 5) hvRules.push(`Option OI +${sig.oiChangePercent.toFixed(1)}%`);

      acc.contributions.set('HIGH_VOLUME_OI', {
        engineId: 'HIGH_VOLUME_OI',
        engineLabel: 'High Volume + OI',
        qualified: Boolean(sig.confirmed),
        engineScore,
        summary:
          hvRules.slice(0, 2).join(' · ') ||
          `Vol ${sig.volumeSurgeRatio.toFixed(1)}x · OI ${sig.oiChangePercent.toFixed(1)}%`,
      });
      for (const r of hvRules) acc.matchedRules.add(r);
    }

    // ── ENGINE 4: Directional Momentum (VWAP + EMA 9/21 + Structure + RSI) ──
    const dirSignals = [
      ...(dirData?.qualifiedSignals || []),
      ...(dirData?.noTradeSignals || []),
    ];
    let dirQualifiedCount = 0;
    for (const sig of dirSignals) {
      if (!sig?.symbol) continue;
      const optType: 'CE' | 'PE' | null =
        sig.selectedStrike?.optionType ||
        (sig.action === 'BUY_CE' ? 'CE' : sig.action === 'BUY_PE' ? 'PE' : null);
      if (!optType) continue;
      if (sig.qualified) dirQualifiedCount += 1;

      const engineScore = Math.round(
        clamp((sig.confidenceScore || 0) + (sig.qualified ? 10 : 0), 0, 100)
      );

      const strike = sig.selectedStrike;
      const acc = getOrCreate({
        symbol: sig.symbol,
        displayName: sig.symbol,
        instrumentCategory: inferCategory(sig.symbol),
        optionType: optType,
        contractSymbol: strike?.tradingsymbol || undefined,
        strikePrice: strike?.strikePrice ?? null,
        spotPrice: sig.indicators?.spotPrice || 0,
        entryPrice: strike?.ltp || 0,
        stopLossPrice: strike?.initialStopLoss || 0,
        targetPrice: strike?.targetPrice || 0,
        riskRewardRatio: 2.0,
        changePercent: sig.indicators?.spotChangePercent || 0,
        oiChangePercent: strike?.oiChangePercent ?? null,
        volume: strike?.volume || 0,
        dataSource: sig.dataSource || 'DIRECTIONAL_LIVE',
      });

      const dirRules: string[] = [];
      if (sig.qualified) dirRules.push('Directional VWAP+EMA+RSI Qualified');
      const passedChecks = (sig.confirmationChecks || []).filter((c) => c.passed);
      if (passedChecks.length > 0) {
        dirRules.push(`${passedChecks.length}/${sig.confirmationChecks.length} Directional Checks Passed`);
      }

      acc.contributions.set('DIRECTIONAL_MOMENTUM', {
        engineId: 'DIRECTIONAL_MOMENTUM',
        engineLabel: 'Directional Momentum',
        qualified: Boolean(sig.qualified),
        engineScore,
        summary: dirRules.slice(0, 2).join(' · ') || `Confidence ${sig.confidenceScore}%`,
      });
      for (const r of dirRules) acc.matchedRules.add(r);
    }

    // ── ENGINE 5: BSE SENSEX Options Engine ──
    const sensexSignals = [
      ...(sensexData?.scanner?.buyCeSignals || []),
      ...(sensexData?.scanner?.buyPeSignals || []),
      ...(sensexData?.scanner?.noTradeSignals || []),
    ];
    let sensexQualifiedCount = 0;
    for (const sig of sensexSignals) {
      if (!sig) continue;
      if (sig.qualified) sensexQualifiedCount += 1;

      const engineScore = Math.round(
        clamp(
          (sig.momentumScore || 0) +
            (sig.qualified ? 12 : 0) +
            (sig.candle1mConfirmed && sig.candle5mConfirmed ? 6 : 0),
          0,
          100
        )
      );

      const acc = getOrCreate({
        symbol: 'SENSEX',
        displayName: 'BSE SENSEX',
        instrumentCategory: 'SENSEX',
        optionType: sig.optionType,
        contractSymbol: sig.tradingsymbol,
        strikePrice: sig.strike,
        spotPrice: sig.spotPrice,
        entryPrice: sig.entryPrice,
        stopLossPrice: sig.stopLossPrice,
        targetPrice: sig.targetPrice,
        riskRewardRatio: sig.riskRewardRatio || 2.0,
        changePercent: sig.premiumMove1mPct || 0,
        oiChangePercent: sig.oiChangePct,
        volume: sig.volume,
        dataSource: sig.dataSource || 'ANGEL_SMARTAPI_BFO',
      });

      const sRules: string[] = [];
      if (sig.qualified) sRules.push('SENSEX CE/PE Qualified');
      if (sig.candle1mConfirmed && sig.candle5mConfirmed) sRules.push('1m + 5m Candle Confirmed');
      if (sig.oiPassed) sRules.push(`SENSEX OI +${sig.oiChangePct.toFixed(1)}%`);

      const prev = acc.contributions.get('SENSEX_OPTIONS');
      if (!prev || engineScore > prev.engineScore) {
        acc.contributions.set('SENSEX_OPTIONS', {
          engineId: 'SENSEX_OPTIONS',
          engineLabel: 'SENSEX Options (BSE)',
          qualified: Boolean(sig.qualified),
          engineScore,
          summary: sRules.slice(0, 2).join(' · ') || `Momentum ${sig.momentumScore}`,
        });
      }
      for (const r of sRules) acc.matchedRules.add(r);
    }

    // ── UNIFIED MULTI-ENGINE QUALIFICATION SCORING & RANKING ──
    const nowIso = new Date().toISOString();
    const rankedAll: IntegratedTradeOpportunity[] = [];

    for (const acc of candidates.values()) {
      const matchedEngines = Array.from(acc.contributions.values()).sort(
        (a, b) => b.engineScore - a.engineScore
      );
      const totalApplicableEngines =
        acc.instrumentCategory === 'SENSEX'
          ? 2 // SENSEX Options + Directional Momentum
          : acc.instrumentCategory === 'NIFTY' || acc.instrumentCategory === 'BANKNIFTY'
          ? 3 // F&O ATM + High Vol + Directional
          : acc.instrumentCategory === 'COMMODITY'
          ? 1
          : 4; // Stock Breakout + F&O ATM + High Vol + Directional

      const qualifiedEngines = matchedEngines.filter((m) => m.qualified);
      const confluenceCount = matchedEngines.length;

      // Primary score: 65% highest engine score + 35% average of all matching engines
      const topEngineScore = matchedEngines[0]?.engineScore || 0;
      const avgEngineScore =
        matchedEngines.reduce((sum, m) => sum + m.engineScore, 0) / Math.max(1, matchedEngines.length);
      let combinedScore = topEngineScore * 0.65 + avgEngineScore * 0.35;

      // Multi-rule confluence boost when independent engines align on the exact same symbol + CE/PE direction
      if (confluenceCount >= 4) combinedScore += 22;
      else if (confluenceCount === 3) combinedScore += 16;
      else if (confluenceCount === 2) combinedScore += 9;

      // Additional boost per fully qualified rule engine
      combinedScore += Math.min(14, qualifiedEngines.length * 6);

      const qualificationScore = Math.round(clamp(combinedScore, 0, 100));
      const qualificationTier: IntegratedTradeOpportunity['qualificationTier'] =
        qualificationScore >= 70 || (qualifiedEngines.length >= 1 && qualificationScore >= 60)
          ? 'TOP_QUALIFIED'
          : qualificationScore >= 45 || qualifiedEngines.length >= 1
          ? 'QUALIFIED'
          : 'WATCHLIST';

      const actionLabel =
        acc.optionType === 'CE'
          ? 'BUY CALL (CE)'
          : acc.optionType === 'PE'
          ? 'BUY PUT (PE)'
          : 'BUY FUTURES';

      rankedAll.push({
        rank: 0,
        opportunityId: `${acc.symbol}_${acc.optionType}`,
        symbol: acc.symbol,
        displayName: acc.displayName,
        instrumentCategory: acc.instrumentCategory,
        optionType: acc.optionType,
        actionLabel,
        contractSymbol: acc.contractSymbol,
        strikePrice: acc.strikePrice,
        spotPrice: Number(acc.spotPrice.toFixed(2)),
        entryPrice: Number(acc.entryPrice.toFixed(2)),
        stopLossPrice: Number(acc.stopLossPrice.toFixed(2)),
        targetPrice: Number(acc.targetPrice.toFixed(2)),
        riskRewardRatio: Number(acc.riskRewardRatio.toFixed(2)),
        changePercent: Number(acc.changePercent.toFixed(2)),
        oiChangePercent:
          acc.oiChangePercent !== null ? Number(acc.oiChangePercent.toFixed(2)) : null,
        volume: Math.round(acc.volume),
        qualificationScore,
        qualificationTier,
        confluenceCount,
        totalApplicableEngines,
        matchedEngines,
        matchedRules: Array.from(acc.matchedRules).slice(0, 6),
        dataSource: acc.dataSource,
        updatedAt: nowIso,
      });
    }

    // Sort strictly by highest qualificationScore DESC, then confluenceCount DESC, then volume DESC
    rankedAll.sort((a, b) => {
      if (b.qualificationScore !== a.qualificationScore) {
        return b.qualificationScore - a.qualificationScore;
      }
      if (b.confluenceCount !== a.confluenceCount) {
        return b.confluenceCount - a.confluenceCount;
      }
      return b.volume - a.volume;
    });

    const topOpportunities = rankedAll.slice(0, limit).map((item, idx) => ({
      ...item,
      rank: idx + 1,
    }));

    const qualifiedCount = rankedAll.filter(
      (o) => o.qualificationTier === 'TOP_QUALIFIED' || o.qualificationTier === 'QUALIFIED'
    ).length;

    return {
      success: true,
      topOpportunities,
      allAnalyzedCount: rankedAll.length,
      qualifiedCount,
      niftyDirection: scannerState.nifty50?.marketDirection || 'NEUTRAL',
      marketStatus: scannerState.marketStatus || 'CLOSED',
      istTime: scannerState.istTime || '',
      enginesIntegrated: [
        {
          engineId: 'STOCK_BREAKOUT_OI',
          label: 'Stock Breakout + OI',
          totalSignals: stockPool.length,
          qualifiedSignals: stockQualifiedCount,
        },
        {
          engineId: 'FO_ATM_MOMENTUM',
          label: 'F&O ATM Momentum',
          totalSignals: foSignals.length,
          qualifiedSignals: foQualifiedCount,
        },
        {
          engineId: 'HIGH_VOLUME_OI',
          label: 'High Volume + OI',
          totalSignals: hvSignals.length,
          qualifiedSignals: hvQualifiedCount,
        },
        {
          engineId: 'DIRECTIONAL_MOMENTUM',
          label: 'Directional Momentum',
          totalSignals: dirSignals.length,
          qualifiedSignals: dirQualifiedCount,
        },
        {
          engineId: 'SENSEX_OPTIONS',
          label: 'SENSEX Options',
          totalSignals: sensexSignals.length,
          qualifiedSignals: sensexQualifiedCount,
        },
      ],
      updatedAt: nowIso,
    };
  }
}

export const integratedQualificationEngine = new IntegratedQualificationEngine();
