import {
  AlgoTradeOrder,
  AlgoDecisionLog,
  AlgoEngineState,
  StockQuote,
  Nifty50Data,
} from '../src/types/scanner';
import { angelBrokerService } from './angelBrokerService.ts';
import { drawdownTradeSettingsService } from './drawdownTradeSettingsService.ts';
import { adminTradingStrategyStore } from './adminTradingStrategyStore.ts';
import { isStrategyModuleEnabled } from './strategyModuleGate.ts';
import {
  calculateATMStrike,
  getOptionLotSize,
  estimateATMOptionPremium,
} from '../src/utils/optionUtils.ts';
import {
  DEFAULT_DAILY_TARGET_AMOUNT_INR,
  DEFAULT_PROFIT_LOCK_RULE_CONFIG,
  evaluateProfitLockTsl,
  sanitizeProfitLockConfig,
  type ProfitLockRuleConfig,
} from './profitLockTslRule.ts';
// PART A, PART B & PART D: Global Risk Protection, Breakeven Auto-Lock & Performance Sync
import {
  evaluateUniversalMonotonicTslAndBreakeven,
  getGlobalRiskProtectionConfig,
  isPostHardSquareOffBlockedIst,
} from './globalRiskProtectionService.ts';
import {
  notifyEngineTradeClosed,
  registerAlgoEngineHistoryGetter,
} from './enginePerformanceService.ts';
import {
  acquireExitLockAndCancelBrokerSl,
  placeInitialBrokerSlWithFailClosed,
  releaseExitLockAndFinalizeTrade,
} from './brokerStopLossGuard.ts';

const DEFAULT_DAILY_PROFIT_TARGET_INR = DEFAULT_DAILY_TARGET_AMOUNT_INR;

function getCurrentISTDateStr(): string {
  const now = new Date();
  const ist = new Date(now.getTime() + now.getTimezoneOffset() * 60000 + 330 * 60000);
  const yyyy = ist.getFullYear();
  const mm = String(ist.getMonth() + 1).padStart(2, '0');
  const dd = String(ist.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function isWithinLiveNseMarketWindow(): { allowed: boolean; reason: string } {
  const now = new Date();
  const ist = new Date(now.getTime() + now.getTimezoneOffset() * 60000 + 330 * 60000);
  const day = ist.getDay();
  if (day === 0 || day === 6) {
    return { allowed: false, reason: 'Weekend — NSE live F&O market closed.' };
  }
  const mins = ist.getHours() * 60 + ist.getMinutes();
  const openMins = 9 * 60 + 25; // 09:25 AM IST (after 5-min reference candle)
  const closeMins = 15 * 60 + 15; // 03:15 PM IST (before mandatory auto square-off)
  if (mins < openMins || mins >= closeMins) {
    return {
      allowed: false,
      reason: `Outside NSE live auto-execution window (09:25–15:15 IST).`,
    };
  }
  return { allowed: true, reason: 'Inside NSE live F&O trading hours.' };
}

export class AlgoTradingEngine {
  // Default safely to Paper Trading & Disarmed until user explicitly connects real SmartAPI & enables live mode
  private isEnabled: boolean = false;
  private executionMode: 'PAPER_TRADING' | 'BROKER_LIVE' = 'PAPER_TRADING';
  private useRealAccountMoney: boolean = false;
  private realMoneyAllocatedPct: number = 25;
  private initialCapital: number = 500000;
  private availableCapital: number = 500000;
  private usedMargin: number = 0;
  private totalRealizedPnl: number = 0;
  private totalUnrealizedPnl: number = 0;
  private maxOpenPositions: number = 2;
  private dailyTradeLimit: number = 2;
  private tradeQuantityLots: number = 1;
  private capitalPerTrade: number = 100000;
  private targetPct: number = 1.5;
  private stopLossPct: number = 0.8;
  private trailingStopLossEnabled: boolean = false;
  private activePositions: AlgoTradeOrder[] = [];
  private tradeHistory: AlgoTradeOrder[] = [];
  private decisionLogs: AlgoDecisionLog[] = [];
  private orderSequence: number = 0;
  private logSequence: number = 0;

  // Concurrency guards so overlapping ticks never place duplicate entry/exit orders on Angel One
  private inFlightEntrySymbols: Set<string> = new Set();
  private inFlightExitIds: Set<string> = new Set();

  // Centralized Daily Profit Target & Profit-Protection Trailing Mode — auto-resets next IST trading day
  private dailyProfitTargetInr: number = DEFAULT_DAILY_PROFIT_TARGET_INR;
  private profitLockConfig: ProfitLockRuleConfig = { ...DEFAULT_PROFIT_LOCK_RULE_CONFIG };
  private dailyProfitTargetDate: string = getCurrentISTDateStr();
  private dailyProfitTargetAchieved: boolean = false;
  private dailyProfitProtectionActive: boolean = false;
  private dailyProfitFloorInr: number = DEFAULT_DAILY_PROFIT_TARGET_INR;
  private dailyPeakNetPnlInr: number = 0;
  private dailyProfitTargetSquareOffTime: string | null = null;
  private dailyProfitTargetSquareOffInFlight: boolean = false;

  private ensureCurrentTradingDay(): void {
    const todayIst = getCurrentISTDateStr();
    if (this.dailyProfitTargetDate !== todayIst) {
      this.dailyProfitTargetDate = todayIst;
      this.dailyProfitTargetAchieved = false;
      this.dailyProfitProtectionActive = false;
      this.dailyProfitFloorInr = this.dailyProfitTargetInr;
      this.dailyPeakNetPnlInr = 0;
      this.dailyProfitTargetSquareOffTime = null;
      this.dailyProfitTargetSquareOffInFlight = false;
    }
  }

  private pushUniqueHistory(order: AlgoTradeOrder): void {
    const existingIdx = this.tradeHistory.findIndex((t) => t.id === order.id);
    if (existingIdx !== -1) {
      this.tradeHistory.splice(existingIdx, 1);
    }
    this.tradeHistory.unshift(order);
    // PART B.5 & PART D.10: Dynamically notify Engine Performance & Cooldown trackers
    if (order.status !== 'OPEN') {
      notifyEngineTradeClosed(
        'algo_engine',
        Number(order.pnl || 0),
        order.status === 'SL_HIT' || Number(order.pnl || 0) < 0
      );
    }
  }

  private dedupeOrders(orders: AlgoTradeOrder[]): AlgoTradeOrder[] {
    const seen = new Set<string>();
    const result: AlgoTradeOrder[] = [];
    for (const order of orders) {
      if (!order?.id || seen.has(order.id)) continue;
      seen.add(order.id);
      result.push(order);
    }
    return result;
  }

  constructor() {
    this.seedInitialHistory();
    // PART B: Register closed history reader for unified Engine Performance dashboard
    registerAlgoEngineHistoryGetter(() =>
      this.tradeHistory
        .filter((t) => t.status !== 'OPEN')
        .map((t) => ({
          pnl: Number(t.pnl || 0),
          tsMs: t.exitTime ? Date.parse(t.exitTime) || Date.now() : Date.now(),
          tsLabel: t.exitTime || null,
        }))
    );
  }

  private seedInitialHistory() {
    this.activePositions = [];
    this.tradeHistory = [];
    this.totalRealizedPnl = 0;
    this.totalUnrealizedPnl = 0;
    this.usedMargin = 0;

    const brokerVerified = angelBrokerService.hasVerifiedLiveSession();
    // Never auto-enable BROKER_LIVE here; Master Trading Mode is synced exclusively by tradingModeService
    this.executionMode = 'PAPER_TRADING';
    this.isEnabled = false;
    this.useRealAccountMoney = false;
    this.realMoneyAllocatedPct = 25;
    this.initialCapital = brokerVerified ? Math.max(0, angelBrokerService.getAvailableMargin()) : 500000;
    this.availableCapital = this.initialCapital;

    this.decisionLogs = [
      {
        id: `log-session-${Date.now()}`,
        timestamp: new Date().toLocaleTimeString('en-IN', { hour12: false }) + ' IST',
        symbol: 'SYSTEM',
        action: 'EVALUATING',
        message: brokerVerified
          ? 'ANGEL ONE SMARTAPI AUTHENTICATED: Ready for Armed Auto-Execution.'
          : 'ENGINE STANDBY (SIGNAL ONLY): Angel One SmartAPI Not Authenticated.',
        details: brokerVerified
          ? 'Verified SmartAPI JWT session active. Enable Auto-Trading to route real orders.'
          : 'Connect valid Angel One API Key, Client Code, MPIN, and 6-digit TOTP to activate real live order execution.',
      },
    ];
  }

  public addSessionLog(
    symbol: string,
    action: AlgoDecisionLog['action'],
    message: string,
    details: string
  ): void {
    this.addLog(symbol, action, message, details);
  }

  /**
   * Async real Angel One live entry execution with Order Book + Trade Book verification.
   */
  private async executeBrokerLiveEntry(params: {
    symbol: string;
    name: string;
    optionType: 'CE' | 'PE';
    atmStrike: number;
    lotSize: number;
    numberOfLots: number;
    qty: number;
    estimatedPremium: number;
    optionSymbol: string;
    ltp: number;
    spotTargetPrice: number;
    spotStopLossPrice: number;
    targetPremium: number;
    stopLossPremium: number;
    matchedCriteria: string[];
    currentTimeStr: string;
  }): Promise<void> {
    if (!isStrategyModuleEnabled('qualified_stocks_options')) return;
    if (this.inFlightEntrySymbols.has(params.symbol)) return;
    this.inFlightEntrySymbols.add(params.symbol);

    try {
      angelBrokerService.recordAutoTriggerEvent(
        'algoEngine.executeBrokerLiveEntry',
        params.optionSymbol,
        'Calling angelBrokerService.placeOrderLive'
      );

      let brokerResult = await angelBrokerService.placeOrderLive({
        symbol: params.optionSymbol,
        side: 'BUY',
        quantity: params.qty,
        lots: params.numberOfLots,
        price: params.estimatedPremium,
        exchange: 'NFO',
        source: 'LEGACY',
        orderPurpose: 'ENTRY',
      });

      if (!brokerResult.success || !brokerResult.orderId) {
        angelBrokerService.recordAutoTriggerEvent(
          'algoEngine.executeBrokerLiveEntry',
          params.optionSymbol,
          `REJECTED: ${brokerResult.message}`
        );
        this.addLog(
          params.symbol,
          'REJECTED_RISK',
          `ANGEL ONE ENTRY FAILED: ${params.optionSymbol}`,
          brokerResult.message
        );
        return;
      }

      // Brief settle window before reading Order Book & Trade Book
      await new Promise((r) => setTimeout(r, 450));
      let ob = await angelBrokerService.verifyOrderInOrderBook(brokerResult.orderId);
      let tb = await angelBrokerService.getExecutedTradeFromTradeBook(brokerResult.orderId);

      if (ob.status === 'REJECTED') {
        const rejReason = `${ob.rejectionReason || ''} ${ob.brokerMessage || ''}`;
        const needsLimitRetry =
          brokerResult.ordertype === 'MARKET' &&
          /market|limit|illiquid|protection|range|not allowed/i.test(rejReason);
        const needsCarryforwardRetry =
          brokerResult.producttype === 'INTRADAY' &&
          /intraday|mis|nrml|carryforward|blocked|not allowed/i.test(rejReason);
        if (needsLimitRetry || needsCarryforwardRetry) {
          const liveLtp =
            (await angelBrokerService.fetchLiveLtp(
              brokerResult.exchange,
              brokerResult.tradingsymbol,
              brokerResult.symboltoken
            )) || params.estimatedPremium;
          const retryLimit = Math.max(0.05, Math.round(liveLtp * 1.03 * 20) / 20);
          const retryRes = await angelBrokerService.placeOrderLive({
            symbol: brokerResult.tradingsymbol,
            symboltoken: brokerResult.symboltoken,
            side: 'BUY',
            quantity: brokerResult.quantity,
            lots: params.numberOfLots,
            price: needsLimitRetry ? retryLimit : params.estimatedPremium,
            ordertype: needsLimitRetry ? 'LIMIT' : (brokerResult.ordertype as any),
            producttype: needsCarryforwardRetry ? 'CARRYFORWARD' : (brokerResult.producttype as any),
            exchange: 'NFO',
            source: 'LEGACY',
            orderPurpose: 'ENTRY',
          });
          if (retryRes.success && retryRes.orderId) {
            brokerResult = retryRes;
            await new Promise((r) => setTimeout(r, 450));
            ob = await angelBrokerService.verifyOrderInOrderBook(brokerResult.orderId);
            tb = await angelBrokerService.getExecutedTradeFromTradeBook(brokerResult.orderId);
          }
        }
      }

      if (ob.status === 'REJECTED' || ob.status === 'CANCELLED') {
        angelBrokerService.recordAutoTriggerEvent(
          'algoEngine.executeBrokerLiveEntry',
          params.optionSymbol,
          `ORDER BOOK ${ob.status}: ${ob.rejectionReason || ob.brokerMessage}`
        );
        this.addLog(
          params.symbol,
          'REJECTED_RISK',
          `ANGEL ONE ORDER ${ob.status} [${brokerResult.orderId}]: ${params.optionSymbol}`,
          ob.rejectionReason || ob.brokerMessage
        );
        return;
      }

      const executedQty = tb.found && tb.executedQuantity > 0
        ? tb.executedQuantity
        : ob.filledShares > 0
        ? ob.filledShares
        : brokerResult.quantity || params.qty;
      const fillPrice = tb.found && tb.averagePrice > 0
        ? tb.averagePrice
        : ob.averagePrice > 0
        ? ob.averagePrice
        : params.estimatedPremium;

      const recalcTargetPrem = Number((fillPrice * 1.35).toFixed(2));
      const recalcSlPrem = Number((fillPrice * 0.8).toFixed(2));
      const actualMargin = Number((executedQty * fillPrice).toFixed(2));

      const newOrder: AlgoTradeOrder = {
        id: `algo-order-${params.symbol}-${Date.now()}-${++this.orderSequence}`,
        symbol: params.symbol,
        name: params.name,
        side: 'BUY',
        quantity: executedQty,
        entryPrice: fillPrice,
        currentPrice: params.ltp,
        targetPrice: params.spotTargetPrice,
        stopLossPrice: params.spotStopLossPrice,
        status: 'OPEN',
        entryTime: params.currentTimeStr,
        pnl: 0,
        pnlPercent: 0,
        matchedCriteria: params.matchedCriteria,
        executionMode: 'BROKER_LIVE',
        brokerOrderId: brokerResult.orderId,
        brokerName: 'Angel One SmartAPI',
        symbolToken: brokerResult.symboltoken,
        instrumentType: 'ATM_OPTION',
        optionType: params.optionType,
        strikePrice: params.atmStrike,
        optionSymbol: brokerResult.tradingsymbol || params.optionSymbol,
        lotSize: params.lotSize,
        numberOfLots: params.numberOfLots,
        underlyingSpotPrice: params.ltp,
        optionPremium: fillPrice,
        currentOptionPremium: fillPrice,
        premiumTarget: recalcTargetPrem,
        premiumStopLoss: recalcSlPrem,
      };

      this.activePositions.push(newOrder);
      this.availableCapital = Math.max(0, Number((this.availableCapital - actualMargin).toFixed(2)));
      this.usedMargin = Number((this.usedMargin + actualMargin).toFixed(2));

      // Place broker-side protective STOPLOSS_LIMIT once entry order actually filled (+2 retries + fail-closed emergency exit)
      const isFilled =
        ob.status === 'COMPLETE' ||
        ob.status === 'PARTIALLY FILLED' ||
        tb.found ||
        ob.filledShares > 0;
      const slGuard = await placeInitialBrokerSlWithFailClosed({
        tradeId: newOrder.id,
        engine: 'ALGO_ENGINE',
        subscriberId: 'admin',
        subscriberEmail: 'admin',
        exchange: 'NFO',
        tradingsymbol: brokerResult.tradingsymbol || params.optionSymbol,
        symboltoken: brokerResult.symboltoken,
        side: 'BUY',
        quantity: executedQty,
        lots: params.numberOfLots,
        producttype: brokerResult.producttype as 'INTRADAY' | 'CARRYFORWARD' | 'DELIVERY',
        executionMode: isFilled ? 'BROKER_LIVE' : 'PAPER_TRADING',
        entryOrderId: brokerResult.orderId,
        entryPrice: fillPrice,
        initialStopLoss: recalcSlPrem,
        targetPrice: recalcTargetPrem,
        entryFillAlreadyVerified: isFilled,
      });
      if (slGuard.emergencyExitTriggered && slGuard.emergencyExitSucceeded) {
        this.activePositions = this.activePositions.filter((p) => p.id !== newOrder.id);
        this.availableCapital = Number((this.availableCapital + actualMargin).toFixed(2));
        this.usedMargin = Math.max(0, Number((this.usedMargin - actualMargin).toFixed(2)));
        this.addLog(
          params.symbol,
          'REJECTED_RISK',
          `FAIL-CLOSED EMERGENCY EXIT: ${newOrder.optionSymbol}`,
          slGuard.errorMessage || 'Initial broker SL failed after 2 retries; emergency MARKET exit placed.'
        );
        return;
      }

      angelBrokerService.recordAutoTriggerEvent(
        'algoEngine.executeBrokerLiveEntry',
        newOrder.optionSymbol || params.symbol,
        `CONFIRMED Order ID ${brokerResult.orderId} (${ob.status}, Qty ${executedQty} @ ₹${fillPrice})`
      );

      this.addLog(
        params.symbol,
        'ORDER_PLACED',
        `ANGEL ONE LIVE ORDER [${ob.status}]: ${newOrder.optionSymbol} @ ₹${fillPrice.toFixed(2)} (${executedQty} qty).`,
        `Order ID: ${brokerResult.orderId} · Token: ${brokerResult.symboltoken} · Target ₹${recalcTargetPrem} · SL ₹${recalcSlPrem}.`
      );
    } finally {
      this.inFlightEntrySymbols.delete(params.symbol);
    }
  }

  /**
   * Async real Angel One exit execution for Target Hit / SL Hit / Manual / Square-Off.
   */
  private async executeBrokerLiveExit(
    pos: AlgoTradeOrder,
    exitPrice: number,
    exitStatus: 'TARGET_HIT' | 'SL_HIT' | 'MANUAL_EXIT' | 'SQUARED_OFF',
    currentTimeStr: string
  ): Promise<boolean> {
    if (this.inFlightExitIds.has(pos.id)) return false;
    this.inFlightExitIds.add(pos.id);

    try {
      const exitLock = await acquireExitLockAndCancelBrokerSl({
        tradeId: pos.id,
        engine: 'ALGO_ENGINE',
        tradingsymbol: pos.optionSymbol || pos.symbol,
        executionMode: 'BROKER_LIVE',
        reason: exitStatus,
      });
      if (!exitLock.acquired) {
        return false;
      }
      const slCancel = {
        alreadyExecuted: exitLock.alreadyExecutedByBrokerSl,
        orderId: exitLock.slOrderId,
        averagePrice: exitLock.averagePrice,
      };
      let finalExitPrice = exitPrice;
      let exitOrderId = slCancel.orderId || '';
      let exitTradingSymbol = pos.optionSymbol || pos.symbol;
      let obStatus: 'COMPLETE' | 'OPEN' | 'REJECTED' | 'CANCELLED' | 'PARTIALLY FILLED' | 'NOT_FOUND' | 'NOT_CHECKED' = 'COMPLETE';

      if (slCancel.alreadyExecuted && slCancel.orderId) {
        if (slCancel.averagePrice > 0) finalExitPrice = slCancel.averagePrice;
      } else {
        let exitResult = await angelBrokerService.placeOrderLive({
          symbol: pos.optionSymbol || pos.symbol,
          symboltoken: pos.symbolToken,
          side: 'SELL',
          quantity: pos.quantity,
          price: exitPrice,
          exchange: pos.instrumentType === 'ATM_OPTION' ? 'NFO' : 'NSE',
          source: 'LEGACY',
          orderPurpose:
            exitStatus === 'TARGET_HIT'
              ? 'TARGET_EXIT'
              : exitStatus === 'SL_HIT'
              ? 'SL_EXIT'
              : exitStatus === 'SQUARED_OFF'
              ? 'SQUARE_OFF'
              : 'MANUAL_EXIT',
        });

        if (!exitResult.success || !exitResult.orderId) {
          await releaseExitLockAndFinalizeTrade(pos.id, {
            status: 'OPEN',
            lastSlError: exitResult.message || 'Algo exit order failed.',
          });
          this.addLog(
            pos.symbol,
            'REJECTED_RISK',
            `ANGEL ONE EXIT FAILED [${exitStatus}]: ${pos.optionSymbol || pos.symbol}`,
            exitResult.message
          );
          return false;
        }

        await new Promise((r) => setTimeout(r, 400));
        let ob = await angelBrokerService.verifyOrderInOrderBook(exitResult.orderId);
        let tb = await angelBrokerService.getExecutedTradeFromTradeBook(exitResult.orderId);

        if (
          ob.status === 'REJECTED' &&
          exitResult.ordertype === 'MARKET' &&
          /market|limit|illiquid|protection|range|not allowed/i.test(
            `${ob.rejectionReason || ''} ${ob.brokerMessage || ''}`
          )
        ) {
          const liveLtp =
            (await angelBrokerService.fetchLiveLtp(
              exitResult.exchange,
              exitResult.tradingsymbol,
              exitResult.symboltoken
            )) || exitPrice;
          const retryLimit = Math.max(0.05, Math.round(liveLtp * 0.97 * 20) / 20);
          const retryRes = await angelBrokerService.placeOrderLive({
            symbol: exitResult.tradingsymbol,
            symboltoken: exitResult.symboltoken,
            side: 'SELL',
            quantity: exitResult.quantity,
            price: retryLimit,
            ordertype: 'LIMIT',
            producttype: exitResult.producttype as any,
            exchange: exitResult.exchange as any,
            source: 'LEGACY',
            orderPurpose: 'MANUAL_EXIT',
          });
          if (retryRes.success && retryRes.orderId) {
            exitResult = retryRes;
            await new Promise((r) => setTimeout(r, 400));
            ob = await angelBrokerService.verifyOrderInOrderBook(exitResult.orderId);
            tb = await angelBrokerService.getExecutedTradeFromTradeBook(exitResult.orderId);
          }
        }

        exitOrderId = exitResult.orderId;
        exitTradingSymbol = exitResult.tradingsymbol;
        obStatus = ob.status;
        finalExitPrice =
          tb.found && tb.averagePrice > 0
            ? tb.averagePrice
            : ob.averagePrice > 0
            ? ob.averagePrice
            : exitPrice;
      }

      const entryPrem = pos.instrumentType === 'ATM_OPTION' ? pos.optionPremium || pos.entryPrice : pos.entryPrice;
      const pnl = Number(((finalExitPrice - entryPrem) * pos.quantity).toFixed(2));
      const pnlPercent = Number((((finalExitPrice - entryPrem) / Math.max(0.01, entryPrem)) * 100).toFixed(2));

      pos.status = exitStatus;
      pos.exitPrice = finalExitPrice;
      pos.exitTime = currentTimeStr;
      pos.pnl = pnl;
      pos.pnlPercent = pnlPercent;

      this.totalRealizedPnl = Number((this.totalRealizedPnl + pnl).toFixed(2));
      this.availableCapital = Number((this.availableCapital + entryPrem * pos.quantity + pnl).toFixed(2));
      this.usedMargin = Math.max(0, Number((this.usedMargin - entryPrem * pos.quantity).toFixed(2)));
      this.activePositions = this.activePositions.filter((p) => p.id !== pos.id);
      this.pushUniqueHistory(pos);

      if (exitStatus === 'TARGET_HIT' || exitStatus === 'SL_HIT' || exitStatus === 'SQUARED_OFF') {
        angelBrokerService.recordAutomaticExitTelemetry({
          triggerType: exitStatus,
          isBrokerOrder: true,
          orderId: exitOrderId || null,
          tradingsymbol: exitTradingSymbol,
          exitPrice: finalExitPrice,
          orderBookStatus: obStatus,
        });
      }

      this.addLog(
        pos.symbol,
        exitStatus === 'TARGET_HIT'
          ? 'TARGET_REACHED'
          : exitStatus === 'SL_HIT'
          ? 'SL_TRIGGERED'
          : exitStatus === 'SQUARED_OFF'
          ? 'AUTO_SQUAREOFF'
          : 'MANUAL_EXIT',
        `ANGEL ONE EXIT [${exitStatus} · ${obStatus}]: ${pos.optionSymbol || pos.symbol} @ ₹${finalExitPrice.toFixed(2)}`,
        `Exit Order ID: ${exitOrderId || '—'}. Realized P&L: ${pnl >= 0 ? '+' : ''}₹${pnl.toFixed(2)} (${pnlPercent}%).`
      );
      await releaseExitLockAndFinalizeTrade(pos.id, {
        status: slCancel.alreadyExecuted ? 'SL_HIT' : 'CLOSED',
        exitOrderId: exitOrderId || null,
        exitPrice: finalExitPrice,
        exitReason: exitStatus,
      });
      return true;
    } finally {
      this.inFlightExitIds.delete(pos.id);
    }
  }

  // Autonomous Decision Loop on each market update (Preserves Scanner Strategy 100%)
  public evaluateAutonomousTrading(
    qualifiedStocks: StockQuote[],
    nifty: Nifty50Data,
    currentTimeStr: string,
    liveLtpMap?: Map<string, number>
  ): void {
    this.ensureCurrentTradingDay();

    // 1. MONITOR EXISTING ACTIVE POSITIONS (ALWAYS UPDATE LIVE LTP, TARGETS & STOP-LOSSES)
    const updatedPositions: AlgoTradeOrder[] = [];
    let netUnrealized = 0;

    for (const pos of this.activePositions) {
      const currentQuote = qualifiedStocks.find((s) => s.symbol === pos.symbol);
      const ltp = currentQuote?.ltp ?? liveLtpMap?.get(pos.symbol) ?? pos.liveSpotPrice ?? pos.currentPrice;
      pos.currentPrice = ltp;
      pos.liveSpotPrice = ltp;
      pos.priceUpdatedAt = currentTimeStr;

      if (pos.instrumentType === 'ATM_OPTION') {
        const delta = 0.5;
        const entrySpot = pos.underlyingSpotPrice || pos.currentPrice;
        const spotDiff = ltp - entrySpot;
        const entryPrem = pos.optionPremium || pos.entryPrice;

        let liveOptionPrem = entryPrem;
        if (pos.optionType === 'CE') {
          liveOptionPrem = Math.max(0.1, Number((entryPrem + spotDiff * delta).toFixed(2)));
        } else if (pos.optionType === 'PE') {
          liveOptionPrem = Math.max(0.1, Number((entryPrem - spotDiff * delta).toFixed(2)));
        }

        pos.currentOptionPremium = liveOptionPrem;
        pos.pnl = Number(((liveOptionPrem - entryPrem) * pos.quantity).toFixed(2));
        pos.pnlPercent = Number((((liveOptionPrem - entryPrem) / Math.max(0.01, entryPrem)) * 100).toFixed(2));

        // Dynamic Trailing Stop-Loss update for ATM Options
        if (this.trailingStopLossEnabled) {
          const prevHigh = pos.trailingHighWaterMark ?? entryPrem;
          if (liveOptionPrem > prevHigh) {
            pos.trailingHighWaterMark = liveOptionPrem;
          }
          const peakPrem = pos.trailingHighWaterMark ?? liveOptionPrem;
          const trailDistance = Number((entryPrem * 0.2).toFixed(2));
          const candidatePremSL = Number(Math.max(0.05, peakPrem - trailDistance).toFixed(2));
          const currentPremSL = pos.premiumStopLoss ?? Number((entryPrem * 0.8).toFixed(2));

          if (candidatePremSL > currentPremSL) {
            pos.premiumStopLoss = candidatePremSL;
            pos.trailingStopActivated = true;
          }

          if (pos.optionType === 'CE') {
            const candidateSpotSL = Number((ltp * (1 - this.stopLossPct / 100)).toFixed(2));
            if (candidateSpotSL > pos.stopLossPrice) {
              pos.stopLossPrice = candidateSpotSL;
            }
          } else if (pos.optionType === 'PE') {
            const candidateSpotSL = Number((ltp * (1 + this.stopLossPct / 100)).toFixed(2));
            if (candidateSpotSL < pos.stopLossPrice) {
              pos.stopLossPrice = candidateSpotSL;
            }
          }
        }

        // Profit-Protection Trailing Mode on Target Achievement (DO NOT auto-exit on target activation tick):
        // Lock premiumTarget / targetPrice as the mandatory minimum SL floor and trail dynamically upward.
        const isTargetHit =
          (pos.premiumTarget && liveOptionPrem >= pos.premiumTarget) ||
          (pos.optionType === 'CE' ? ltp >= pos.targetPrice : ltp <= pos.targetPrice);
        let justArmedOptionTargetFloor = false;

        if (isTargetHit) {
          justArmedOptionTargetFloor =
            !pos.trailingStopActivated ||
            (typeof pos.premiumTarget === 'number' &&
              (pos.premiumStopLoss ?? 0) < pos.premiumTarget);
          const peakPrem = Math.max(pos.trailingHighWaterMark ?? liveOptionPrem, liveOptionPrem);
          pos.trailingHighWaterMark = peakPrem;
          const tightTrail = Number(Math.min(10, Math.max(1, peakPrem * 0.04)).toFixed(2));
          const targetFloorPrem = Number(
            Math.max(pos.premiumTarget || entryPrem, peakPrem - tightTrail).toFixed(2)
          );
          if (!pos.premiumStopLoss || targetFloorPrem > pos.premiumStopLoss) {
            pos.premiumStopLoss = targetFloorPrem;
          }
          if (!pos.trailingStopActivated) {
            pos.trailingStopActivated = true;
            this.addLog(
              pos.symbol,
              'TARGET_REACHED',
              `PROFIT-PROTECTION TRAILING ACTIVATED: ${pos.optionSymbol || pos.symbol} crossed target ₹${pos.premiumTarget || liveOptionPrem}.`,
              `Holding runner with hard SL floor locked at ₹${pos.premiumStopLoss} (LTP ₹${liveOptionPrem}).`
            );
          }
        }

        // PART A.1 & PART D.8: Universal Monotonic Dynamic TSL + Breakeven Auto-Lock (+0.5% unrealized profit)
        const riskProtCfg = getGlobalRiskProtectionConfig();
        const universalEval = evaluateUniversalMonotonicTslAndBreakeven(
          {
            side: 'LONG',
            entryPrice: entryPrem,
            currentPrice: liveOptionPrem,
            highWaterMark: pos.trailingHighWaterMark ?? entryPrem,
            currentStopLoss: pos.premiumStopLoss ?? entryPrem * 0.85,
            quantity: Math.max(1, pos.quantity),
          },
          riskProtCfg
        );
        pos.trailingHighWaterMark = universalEval.nextHighWaterMark;
        if (!pos.premiumStopLoss || universalEval.nextStopLoss > pos.premiumStopLoss) {
          pos.premiumStopLoss = universalEval.nextStopLoss;
          if (universalEval.breakevenLocked) pos.trailingStopActivated = true;
        }

        // PART A.3: Mandatory Daily Hard Square-Off (15:15 IST) forces close of all positions
        const hardSqAlgo = isPostHardSquareOffBlockedIst(new Date(), riskProtCfg);
        if (hardSqAlgo.blocked) {
          void this.squareOffAll(currentTimeStr);
          continue;
        }

        // Stop-Loss Check (Premium SL or Spot SL — includes target-protected trailing floor)
        const isStopLossHit =
          !justArmedOptionTargetFloor &&
          ((pos.premiumStopLoss && liveOptionPrem <= pos.premiumStopLoss) ||
            (pos.optionType === 'CE' ? ltp <= pos.stopLossPrice : ltp >= pos.stopLossPrice));

        if (isStopLossHit) {
          const exitStatus = pos.trailingStopActivated && pos.pnl > 0 ? 'TARGET_HIT' : 'SL_HIT';
          if (pos.executionMode === 'BROKER_LIVE') {
            void this.executeBrokerLiveExit(pos, liveOptionPrem, exitStatus, currentTimeStr);
            netUnrealized += pos.pnl;
            updatedPositions.push(pos);
            continue;
          }
          pos.status = exitStatus;
          pos.exitPrice = liveOptionPrem;
          pos.exitTime = currentTimeStr;
          this.totalRealizedPnl += pos.pnl;
          this.availableCapital += entryPrem * pos.quantity + pos.pnl;
          this.usedMargin = Math.max(0, this.usedMargin - entryPrem * pos.quantity);
          this.pushUniqueHistory(pos);
          this.addLog(
            pos.symbol,
            exitStatus === 'TARGET_HIT' ? 'TARGET_REACHED' : 'SL_TRIGGERED',
            exitStatus === 'TARGET_HIT'
              ? `PROFIT-PROTECTED TRAILING EXIT: ${pos.optionSymbol || pos.symbol} locked profit at ₹${liveOptionPrem}.`
              : `PAPER AUTO-EXIT [ATM OPTION SL HIT]: ${pos.optionSymbol || pos.symbol} hit stop-loss ₹${pos.premiumStopLoss || liveOptionPrem}.`,
            `Exit Prem: ₹${liveOptionPrem} (Spot ₹${ltp}). Realized P&L: ₹${pos.pnl.toFixed(2)} (${pos.pnlPercent}%).`
          );
          continue;
        }
      } else if (pos.side === 'BUY') {
        pos.pnl = Number(((ltp - pos.entryPrice) * pos.quantity).toFixed(2));
        pos.pnlPercent = Number((((ltp - pos.entryPrice) / Math.max(0.01, pos.entryPrice)) * 100).toFixed(2));

        if (this.trailingStopLossEnabled) {
          const prevHigh = pos.trailingHighWaterMark ?? pos.entryPrice;
          if (ltp > prevHigh) pos.trailingHighWaterMark = ltp;
          const peakSpot = pos.trailingHighWaterMark ?? ltp;
          const candidateSL = Number((peakSpot * (1 - this.stopLossPct / 100)).toFixed(2));
          if (candidateSL > pos.stopLossPrice) {
            pos.stopLossPrice = candidateSL;
            pos.trailingStopActivated = true;
          }
        }

        // Profit-Protection Trailing Mode on Target Achievement (DO NOT auto-exit on target activation tick)
        let justArmedSpotTargetFloor = false;
        if (ltp >= pos.targetPrice) {
          justArmedSpotTargetFloor = !pos.trailingStopActivated || pos.stopLossPrice < pos.targetPrice;
          const peakSpot = Math.max(pos.trailingHighWaterMark ?? ltp, ltp);
          pos.trailingHighWaterMark = peakSpot;
          const tightFloor = Number(
            Math.max(pos.targetPrice, peakSpot * (1 - Math.min(0.4, this.stopLossPct * 0.5) / 100)).toFixed(2)
          );
          if (tightFloor > pos.stopLossPrice) {
            pos.stopLossPrice = tightFloor;
          }
          pos.trailingStopActivated = true;
        }

        if (!justArmedSpotTargetFloor && ltp <= pos.stopLossPrice) {
          const exitStatus = pos.trailingStopActivated && pos.pnl > 0 ? 'TARGET_HIT' : 'SL_HIT';
          if (pos.executionMode === 'BROKER_LIVE') {
            void this.executeBrokerLiveExit(pos, ltp, exitStatus, currentTimeStr);
            netUnrealized += pos.pnl;
            updatedPositions.push(pos);
            continue;
          }
          pos.status = exitStatus;
          pos.exitPrice = ltp;
          pos.exitTime = currentTimeStr;
          this.totalRealizedPnl += pos.pnl;
          this.availableCapital += pos.entryPrice * pos.quantity + pos.pnl;
          this.usedMargin = Math.max(0, this.usedMargin - pos.entryPrice * pos.quantity);
          this.pushUniqueHistory(pos);
          continue;
        }
      }

      netUnrealized += pos.pnl;
      updatedPositions.push(pos);
    }

    this.activePositions = this.dedupeOrders(updatedPositions);
    this.totalUnrealizedPnl = Number(netUnrealized.toFixed(2));

    // CENTRALIZED DAILY PROFIT TARGET + MONOTONIC DYNAMIC TSL EXIT RULE:
    const totalOrdersCount = this.tradeHistory.length + this.activePositions.length;
    const estCharges = Number((totalOrdersCount * 55).toFixed(2));
    const cumulativeNetPnl = Number((this.totalRealizedPnl + this.totalUnrealizedPnl - estCharges).toFixed(2));
    const activeRuleCfg = sanitizeProfitLockConfig({
      ...this.profitLockConfig,
      dailyTargetAmount: this.dailyProfitTargetInr,
    });

    const lockEval = evaluateProfitLockTsl({
      currentMTM: cumulativeNetPnl,
      state: {
        isProfitLocked: this.dailyProfitTargetAchieved,
        peakMTM: this.dailyProfitTargetAchieved ? this.dailyPeakNetPnlInr : null,
        activeProfitFloor: this.dailyProfitTargetAchieved ? this.dailyProfitFloorInr : null,
        isExiting: this.dailyProfitTargetSquareOffInFlight,
      },
      config: activeRuleCfg,
      hasOpenPositions: this.activePositions.length > 0,
    });

    if (lockEval.isProfitLocked) {
      this.dailyProfitTargetAchieved = true;
      this.dailyPeakNetPnlInr = lockEval.peakMTM ?? cumulativeNetPnl;
      this.dailyProfitFloorInr = lockEval.activeProfitFloor;

      if (lockEval.activatedNow) {
        this.dailyProfitProtectionActive = this.activePositions.length > 0;
        this.addLog(
          'PROFIT_TARGET',
          'TARGET_REACHED',
          `PROFIT LOCKED (Daily Target ₹${activeRuleCfg.dailyTargetAmount.toLocaleString('en-IN')} reached @ +₹${cumulativeNetPnl.toFixed(2)}).`,
          `Unlimited upside active. Active Profit Floor initialized at ₹${this.dailyProfitFloorInr.toLocaleString('en-IN')}. New entries disabled.`
        );
        return;
      }

      if (this.activePositions.length === 0) {
        this.dailyProfitProtectionActive = false;
        if (!this.dailyProfitTargetSquareOffTime) {
          this.dailyProfitTargetSquareOffTime = currentTimeStr;
        }
        return;
      }

      if (lockEval.shouldSquareOffAll) {
        this.dailyProfitTargetSquareOffInFlight = true;
        this.dailyProfitProtectionActive = false;
        this.isEnabled = false;
        void this.squareOffAll(currentTimeStr).finally(() => {
          this.dailyProfitTargetSquareOffInFlight = false;
          this.dailyProfitTargetSquareOffTime = currentTimeStr;
        });
        this.addLog(
          'PROFIT_TARGET',
          'AUTO_SQUAREOFF',
          `ACTIVE PROFIT FLOOR TRIGGERED: Net MTM ₹${cumulativeNetPnl.toFixed(2)} touched locked floor ₹${this.dailyProfitFloorInr.toLocaleString('en-IN')}.`,
          lockEval.triggerReason ||
            `Immediately squared off all open positions to lock daily profit for ${this.dailyProfitTargetDate}.`
        );
      }
      return;
    }

    // 2. AUTONOMOUS ENTRY DECISION EVALUATION (Only place new entries when bot is armed & target not yet achieved)
    if (!this.isEnabled || this.dailyProfitTargetAchieved) {
      return;
    }
    if (this.activePositions.length >= this.maxOpenPositions) {
      return;
    }

    // In BROKER_LIVE mode, foTradingEngine is the single authoritative live F&O execution engine
    // (enforcing fixed configured lots, SQLite dedup, max 2 concurrent trades, and daily loss lock).
    // Never fire parallel multi-lot live orders from legacy algoEngine on the same tick.
    if (this.executionMode === 'BROKER_LIVE') {
      return;
    }

    const openSymbols = new Set(this.activePositions.map((p) => p.symbol));

    const drawdownEval = drawdownTradeSettingsService.evaluateDrawdownEnforcement({
      currentNetPnl: cumulativeNetPnl,
      tradesTakenToday: totalOrdersCount,
    });
    if (drawdownEval.blocked) {
      return;
    }

    for (const stock of qualifiedStocks) {
      if (this.activePositions.length + this.inFlightEntrySymbols.size >= this.maxOpenPositions) break;
      const currentTotalTrades = this.tradeHistory.length + this.activePositions.length;
      const effectiveDailyTradeCap =
        drawdownEval.active && drawdownEval.maxTradesAllowed !== null
          ? Math.min(this.dailyTradeLimit, drawdownEval.maxTradesAllowed)
          : this.dailyTradeLimit;
      if (currentTotalTrades >= effectiveDailyTradeCap) {
        break;
      }
      if (openSymbols.has(stock.symbol) || this.inFlightEntrySymbols.has(stock.symbol)) continue;

      const { symbol, name, ltp, changePercent, oiChangePercent, referenceCandle } = stock;
      const refHigh = referenceCandle.high;
      const refLow = referenceCandle.low;

      const isTop10Mover = Boolean(stock.step1GainerRank || stock.step1LoserRank);
      if (!isTop10Mover) continue;

      // Condition 1: Bullish side -> BUY CALL (ATM CE)
      if (stock.isFullyQualified && changePercent > 0 && nifty.candleStatus === 'GREEN' && ltp > refHigh) {
        const atmStrike = stock.atmStrike || calculateATMStrike(ltp);
        const lotSize = stock.lotSize || getOptionLotSize(symbol, ltp);
        const estimatedPremium = stock.atmEstimatedPremium || estimateATMOptionPremium(ltp);
        const optionSymbol = stock.atmContractSymbol || `${symbol} ${atmStrike} CE`;

        const costPerLot = lotSize * estimatedPremium;
        if (!Number.isFinite(costPerLot) || costPerLot <= 0) continue;
        // Single Source of Truth for Trade Lots: Target & Respective Lots Calculation
        const numberOfLots = adminTradingStrategyStore.getCalculatedLots();
        const qty = numberOfLots * lotSize;
        const marginRequired = Number((qty * estimatedPremium).toFixed(2));

        const targetPremium = Number((estimatedPremium * 1.35).toFixed(2));
        const stopLossPremium = Number((estimatedPremium * 0.8).toFixed(2));
        const spotTargetPrice = Number((ltp * (1 + this.targetPct / 100)).toFixed(2));
        const spotStopLossPrice = Number((ltp * (1 - this.stopLossPct / 100)).toFixed(2));
        const matchedCriteria = [
          `Top 10 Gainer (+${changePercent.toFixed(2)}%)`,
          `OI Spurt +${oiChangePercent?.toFixed(1)}% > 7%`,
          `NIFTY Green Confirmation`,
          `Breakout above 9:25 High ₹${refHigh.toFixed(2)}`,
          `ATM Call Selected: Strike ${atmStrike} CE`,
        ];

        if (this.availableCapital >= marginRequired) {
          const newOrder: AlgoTradeOrder = {
            id: `algo-order-${symbol}-${Date.now()}-${++this.orderSequence}`,
            symbol,
            name,
            side: 'BUY',
            quantity: qty,
            entryPrice: estimatedPremium,
            currentPrice: ltp,
            targetPrice: spotTargetPrice,
            stopLossPrice: spotStopLossPrice,
            status: 'OPEN',
            entryTime: currentTimeStr,
            pnl: 0,
            pnlPercent: 0,
            matchedCriteria,
            executionMode: 'PAPER_TRADING',
            instrumentType: 'ATM_OPTION',
            optionType: 'CE',
            strikePrice: atmStrike,
            optionSymbol,
            lotSize,
            numberOfLots,
            underlyingSpotPrice: ltp,
            optionPremium: estimatedPremium,
            currentOptionPremium: estimatedPremium,
            premiumTarget: targetPremium,
            premiumStopLoss: stopLossPremium,
          };

          this.activePositions.push(newOrder);
          openSymbols.add(symbol);
          this.availableCapital -= marginRequired;
          this.usedMargin += marginRequired;

          this.addLog(
            symbol,
            'ORDER_PLACED',
            `PAPER BUY CALL (ATM CE): ${optionSymbol} @ ₹${estimatedPremium.toFixed(2)} (${numberOfLots} Lot / ${qty} qty).`,
            `Bullish Breakout > ₹${refHigh.toFixed(2)}. Target Prem ₹${targetPremium} (+35%), SL Prem ₹${stopLossPremium} (-20%).`
          );
        }
      }

      // Condition 2: Bearish side -> BUY PUT (ATM PE)
      if (stock.isFullyQualified && changePercent < 0 && ltp < refLow) {
        const atmStrike = stock.atmStrike || calculateATMStrike(ltp);
        const lotSize = stock.lotSize || getOptionLotSize(symbol, ltp);
        const estimatedPremium = stock.atmEstimatedPremium || estimateATMOptionPremium(ltp);
        const optionSymbol = stock.atmContractSymbol || `${symbol} ${atmStrike} PE`;

        const costPerLot = lotSize * estimatedPremium;
        if (!Number.isFinite(costPerLot) || costPerLot <= 0) continue;
        // Single Source of Truth for Trade Lots: Target & Respective Lots Calculation
        const numberOfLots = adminTradingStrategyStore.getCalculatedLots();
        const qty = numberOfLots * lotSize;
        const marginRequired = Number((qty * estimatedPremium).toFixed(2));

        const targetPremium = Number((estimatedPremium * 1.35).toFixed(2));
        const stopLossPremium = Number((estimatedPremium * 0.8).toFixed(2));
        const spotTargetPrice = Number((ltp * (1 - this.targetPct / 100)).toFixed(2));
        const spotStopLossPrice = Number((ltp * (1 + this.stopLossPct / 100)).toFixed(2));
        const matchedCriteria = [
          `Top 10 Loser (${changePercent.toFixed(2)}%)`,
          `OI Spurt +${oiChangePercent?.toFixed(1)}% > 7%`,
          `Breakdown below 9:25 Low ₹${refLow.toFixed(2)}`,
          `ATM Put Selected: Strike ${atmStrike} PE`,
        ];

        if (this.availableCapital >= marginRequired) {
          const newOrder: AlgoTradeOrder = {
            id: `algo-order-${symbol}-${Date.now()}-${++this.orderSequence}`,
            symbol,
            name,
            side: 'BUY',
            quantity: qty,
            entryPrice: estimatedPremium,
            currentPrice: ltp,
            targetPrice: spotTargetPrice,
            stopLossPrice: spotStopLossPrice,
            status: 'OPEN',
            entryTime: currentTimeStr,
            pnl: 0,
            pnlPercent: 0,
            matchedCriteria,
            executionMode: 'PAPER_TRADING',
            instrumentType: 'ATM_OPTION',
            optionType: 'PE',
            strikePrice: atmStrike,
            optionSymbol,
            lotSize,
            numberOfLots,
            underlyingSpotPrice: ltp,
            optionPremium: estimatedPremium,
            currentOptionPremium: estimatedPremium,
            premiumTarget: targetPremium,
            premiumStopLoss: stopLossPremium,
          };

          this.activePositions.push(newOrder);
          openSymbols.add(symbol);
          this.availableCapital -= marginRequired;
          this.usedMargin += marginRequired;

          this.addLog(
            symbol,
            'ORDER_PLACED',
            `PAPER BUY PUT (ATM PE): ${optionSymbol} @ ₹${estimatedPremium.toFixed(2)} (${numberOfLots} Lot / ${qty} qty).`,
            `Bearish Breakdown < ₹${refLow.toFixed(2)}. Target Prem ₹${targetPremium} (+35%), SL Prem ₹${stopLossPremium} (-20%).`
          );
        }
      }
    }
  }

  // Manual Close Single Position
  public async manualClosePosition(positionId: string, currentTimeStr: string): Promise<boolean> {
    const idx = this.activePositions.findIndex((p) => p.id === positionId);
    if (idx === -1) return false;

    const pos = this.activePositions[idx];
    const isOption = pos.instrumentType === 'ATM_OPTION';
    const exitPrice = isOption ? pos.currentOptionPremium || pos.entryPrice : pos.currentPrice;

    if (pos.executionMode === 'BROKER_LIVE') {
      return await this.executeBrokerLiveExit(pos, exitPrice, 'MANUAL_EXIT', currentTimeStr);
    }

    const entryCost = (isOption ? pos.optionPremium || pos.entryPrice : pos.entryPrice) * pos.quantity;
    pos.status = 'MANUAL_EXIT';
    pos.exitPrice = exitPrice;
    pos.exitTime = currentTimeStr;

    this.totalRealizedPnl += pos.pnl;
    this.availableCapital += entryCost + pos.pnl;
    this.usedMargin = Math.max(0, this.usedMargin - entryCost);

    this.pushUniqueHistory(pos);
    this.activePositions.splice(idx, 1);

    this.addLog(
      pos.symbol,
      'MANUAL_EXIT',
      `MANUAL EXIT (PAPER): Position closed for ${pos.optionSymbol || pos.symbol}.`,
      `Closed @ ₹${exitPrice}. P&L: ₹${pos.pnl.toFixed(2)} (${pos.pnlPercent}%).`
    );

    return true;
  }

  public modifyActivePosition(params: {
    positionId: string;
    targetPrice?: number;
    stopLossPrice?: number;
    trailingSlEnabled?: boolean;
    actorEmail: string;
  }): AlgoTradeOrder {
    const pos = this.activePositions.find((p) => p.id === params.positionId);
    if (!pos) {
      throw new Error('Active Algo position not found.');
    }
    const isOption = pos.instrumentType === 'ATM_OPTION';
    const nextSl =
      typeof params.stopLossPrice === 'number' &&
      Number.isFinite(params.stopLossPrice) &&
      params.stopLossPrice > 0
        ? Number(params.stopLossPrice.toFixed(2))
        : isOption
        ? pos.premiumStopLoss ?? pos.stopLossPrice
        : pos.stopLossPrice;
    const nextTarget =
      typeof params.targetPrice === 'number' &&
      Number.isFinite(params.targetPrice) &&
      params.targetPrice > 0
        ? Number(params.targetPrice.toFixed(2))
        : isOption
        ? pos.premiumTarget ?? pos.targetPrice
        : pos.targetPrice;

    if (pos.side === 'BUY' && nextSl >= nextTarget) {
      throw new Error('Stop-Loss price must be strictly lower than Target price.');
    }

    if (isOption) {
      pos.premiumStopLoss = nextSl;
      pos.premiumTarget = nextTarget;
    } else {
      pos.stopLossPrice = nextSl;
      pos.targetPrice = nextTarget;
    }
    if (typeof params.trailingSlEnabled === 'boolean') {
      pos.trailingStopActivated = params.trailingSlEnabled;
      this.trailingStopLossEnabled = params.trailingSlEnabled;
    }

    this.addLog(
      pos.symbol,
      'EVALUATING',
      `MANUAL OVERRIDE [${pos.optionSymbol || pos.symbol}] by ${params.actorEmail}`,
      `Updated Target: ₹${nextTarget} | SL: ₹${nextSl} | Trailing SL: ${
        this.trailingStopLossEnabled ? 'ON' : 'OFF'
      }`
    );

    return pos;
  }

  // Emergency Square-Off All Positions
  public async squareOffAll(currentTimeStr: string): Promise<number> {
    const snapshot = [...this.activePositions];
    let closedCount = 0;

    for (const pos of snapshot) {
      const isOption = pos.instrumentType === 'ATM_OPTION';
      const exitPrice = isOption ? pos.currentOptionPremium || pos.entryPrice : pos.currentPrice;

      if (pos.executionMode === 'BROKER_LIVE') {
        const ok = await this.executeBrokerLiveExit(pos, exitPrice, 'SQUARED_OFF', currentTimeStr);
        if (ok) closedCount++;
        continue;
      }

      const entryCost = (isOption ? pos.optionPremium || pos.entryPrice : pos.entryPrice) * pos.quantity;
      pos.status = 'SQUARED_OFF';
      pos.exitPrice = exitPrice;
      pos.exitTime = currentTimeStr;

      this.totalRealizedPnl += pos.pnl;
      this.availableCapital += entryCost + pos.pnl;
      this.usedMargin = Math.max(0, this.usedMargin - entryCost);
      this.pushUniqueHistory(pos);
      this.activePositions = this.activePositions.filter((p) => p.id !== pos.id);
      closedCount++;

      this.addLog(
        pos.symbol,
        'AUTO_SQUAREOFF',
        `EMERGENCY SQUARE-OFF (PAPER): Position closed for ${pos.optionSymbol || pos.symbol}.`,
        `Closed @ ₹${exitPrice}. P&L: ₹${pos.pnl.toFixed(2)}.`
      );
    }

    this.totalUnrealizedPnl = this.activePositions.reduce((acc, p) => acc + p.pnl, 0);
    return closedCount;
  }

  // Configuration updates
  public setAlgoEnabled(enabled: boolean): void {
    this.ensureCurrentTradingDay();
    if (enabled && this.dailyProfitTargetAchieved) {
      this.isEnabled = false;
      this.addLog(
        'PROFIT_TARGET',
        'REJECTED_RISK',
        `AUTO-TRADING LOCKED FOR ${this.dailyProfitTargetDate}: Daily Profit Target ₹${this.dailyProfitTargetInr.toLocaleString('en-IN')} already achieved.`,
        `Automated trading cannot restart on the same day after hitting the configured ₹${this.dailyProfitTargetInr.toLocaleString('en-IN')} daily profit target. Resets next trading day.`
      );
      return;
    }
    this.isEnabled = enabled;
  }

  public setExecutionMode(mode: 'PAPER_TRADING' | 'BROKER_LIVE'): void {
    this.executionMode = mode;
  }

  public setTrailingStopLoss(enabled: boolean): void {
    this.trailingStopLossEnabled = enabled;
    if (enabled) {
      for (const pos of this.activePositions) {
        if (pos.instrumentType === 'ATM_OPTION') {
          const entryPrem = pos.optionPremium || pos.entryPrice;
          const livePrem = pos.currentOptionPremium || entryPrem;
          const peakPrem = Math.max(pos.trailingHighWaterMark ?? entryPrem, livePrem);
          pos.trailingHighWaterMark = peakPrem;
          const trailDistance = Number((entryPrem * 0.2).toFixed(2));
          const candidatePremSL = Number(Math.max(0.05, peakPrem - trailDistance).toFixed(2));
          const currentPremSL = pos.premiumStopLoss ?? Number((entryPrem * 0.8).toFixed(2));
          if (candidatePremSL > currentPremSL) {
            pos.premiumStopLoss = candidatePremSL;
            pos.trailingStopActivated = true;
          }
        } else if (pos.side === 'BUY') {
          const peakSpot = Math.max(pos.trailingHighWaterMark ?? pos.entryPrice, pos.currentPrice);
          pos.trailingHighWaterMark = peakSpot;
          const candidateSL = Number((peakSpot * (1 - this.stopLossPct / 100)).toFixed(2));
          if (candidateSL > pos.stopLossPrice) {
            pos.stopLossPrice = candidateSL;
            pos.trailingStopActivated = true;
          }
        }
      }
    }

    this.addLog(
      'ALGO_RISK',
      'EVALUATING',
      `TRAILING STOP-LOSS: ${enabled ? 'ENABLED' : 'DISABLED'}.`,
      enabled
        ? `Stop-loss levels will dynamically step up on favorable price moves to lock in and protect gains.`
        : `Positions will retain static initial stop-loss levels.`
    );
  }

  public updateRiskSettings(settings: {
    maxOpenPositions?: number;
    capitalPerTrade?: number;
    targetPct?: number;
    stopLossPct?: number;
    trailingStopLossEnabled?: boolean;
    dailyProfitTargetInr?: number;
    profitLockConfig?: Partial<ProfitLockRuleConfig>;
  }): void {
    if (settings.maxOpenPositions !== undefined) this.maxOpenPositions = settings.maxOpenPositions;
    if (settings.capitalPerTrade !== undefined) this.capitalPerTrade = settings.capitalPerTrade;
    if (settings.targetPct !== undefined) this.targetPct = settings.targetPct;
    if (settings.stopLossPct !== undefined) this.stopLossPct = settings.stopLossPct;
    if (settings.profitLockConfig) {
      this.profitLockConfig = sanitizeProfitLockConfig({
        ...this.profitLockConfig,
        ...settings.profitLockConfig,
        dailyTargetAmount:
          settings.profitLockConfig.dailyTargetAmount ??
          settings.dailyProfitTargetInr ??
          this.dailyProfitTargetInr,
      });
      this.dailyProfitTargetInr = this.profitLockConfig.dailyTargetAmount;
      if (!this.dailyProfitTargetAchieved) {
        this.dailyProfitFloorInr = this.dailyProfitTargetInr;
      } else {
        this.dailyProfitFloorInr = Math.max(this.dailyProfitFloorInr, this.dailyProfitTargetInr);
      }
    } else if (
      settings.dailyProfitTargetInr !== undefined &&
      Number.isFinite(settings.dailyProfitTargetInr) &&
      settings.dailyProfitTargetInr >= 100
    ) {
      this.dailyProfitTargetInr = Math.round(settings.dailyProfitTargetInr);
      this.profitLockConfig = sanitizeProfitLockConfig({
        ...this.profitLockConfig,
        dailyTargetAmount: this.dailyProfitTargetInr,
      });
      if (!this.dailyProfitTargetAchieved) {
        this.dailyProfitFloorInr = this.dailyProfitTargetInr;
      } else {
        this.dailyProfitFloorInr = Math.max(this.dailyProfitFloorInr, this.dailyProfitTargetInr);
      }
    }
    if (
      settings.trailingStopLossEnabled !== undefined &&
      settings.trailingStopLossEnabled !== this.trailingStopLossEnabled
    ) {
      this.setTrailingStopLoss(settings.trailingStopLossEnabled);
    }
  }

  public getProfitProtectionStatus(): {
    dailyProfitTargetInr: number;
    dailyProfitTargetAchieved: boolean;
    profitProtectionActive: boolean;
    protectedFloorInr: number;
    peakNetPnlInr: number;
  } {
    this.ensureCurrentTradingDay();
    return {
      dailyProfitTargetInr: this.dailyProfitTargetInr,
      dailyProfitTargetAchieved: this.dailyProfitTargetAchieved,
      profitProtectionActive: this.dailyProfitProtectionActive,
      protectedFloorInr: this.dailyProfitFloorInr,
      peakNetPnlInr: this.dailyPeakNetPnlInr,
    };
  }

  public getManualTradeLimits(): { dailyTradeLimit: number; tradeQuantityLots: number } {
    return {
      dailyTradeLimit: this.dailyTradeLimit,
      tradeQuantityLots: this.tradeQuantityLots,
    };
  }

  public applyManualTradeLimits(limits: {
    dailyTradeLimit: number;
    tradeQuantityLots: number;
  }): void {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(Number(limits.dailyTradeLimit) || 2)));
    const safeLots = Math.max(1, Math.min(50, Math.floor(Number(limits.tradeQuantityLots) || 1)));
    this.dailyTradeLimit = safeLimit;
    this.tradeQuantityLots = safeLots;
    this.maxOpenPositions = Math.max(1, Math.min(10, Math.min(this.maxOpenPositions, safeLimit)));
    this.addLog(
      'MANUAL_LIMITS',
      'EVALUATING',
      `Manual Trade Limits synced: Max ${safeLimit} trade(s)/day · ${safeLots} lot(s)/trade.`,
      'Applied across Autonomous Stock Breakout Algo Engine.'
    );
  }

  public resetAccount(): void {
    this.activePositions = [];
    this.tradeHistory = [];
    this.decisionLogs = [];
    this.totalRealizedPnl = 0;
    this.totalUnrealizedPnl = 0;
    this.usedMargin = 0;
    this.availableCapital = this.initialCapital;
    this.dailyProfitTargetDate = getCurrentISTDateStr();
    this.dailyProfitTargetAchieved = false;
    this.dailyProfitProtectionActive = false;
    this.dailyProfitFloorInr = this.dailyProfitTargetInr;
    this.dailyPeakNetPnlInr = 0;
    this.dailyProfitTargetSquareOffTime = null;
    this.dailyProfitTargetSquareOffInFlight = false;
    this.seedInitialHistory();
  }

  private addLog(
    symbol: string,
    action: AlgoDecisionLog['action'],
    message: string,
    details: string
  ): void {
    this.decisionLogs.unshift({
      id: `log-${Date.now()}-${++this.logSequence}-${Math.floor(Math.random() * 1000)}`,
      timestamp: new Date().toLocaleTimeString('en-IN', { hour12: false }) + ' IST',
      symbol,
      action,
      message,
      details,
    });
    if (this.decisionLogs.length > 50) {
      this.decisionLogs = this.decisionLogs.slice(0, 50);
    }
  }

  public setUseRealMoney(enabled: boolean, allocPct?: number): void {
    this.useRealAccountMoney = enabled;
    if (allocPct !== undefined && allocPct > 0 && allocPct <= 100) {
      this.realMoneyAllocatedPct = allocPct;
    }
    this.addLog(
      'ANGEL_ONE',
      'EVALUATING',
      `REAL MONEY ROUTING: ${enabled ? 'ENABLED' : 'DISABLED'}.`,
      enabled
        ? `Order sizing will utilize real Angel One account funds (Allocating ${this.realMoneyAllocatedPct}% of real balance per trade).`
        : `Switched to virtual simulated account margin.`
    );
  }

  public syncRealBrokerMargin(): void {
    const realMargin = angelBrokerService.getAvailableMargin();
    if (this.executionMode === 'BROKER_LIVE' && this.useRealAccountMoney && angelBrokerService.hasVerifiedLiveSession()) {
      this.availableCapital = realMargin;
    }
  }

  public getState(): AlgoEngineState {
    const realFunds = angelBrokerService.getAvailableMargin();
    return {
      isEnabled: this.isEnabled,
      executionMode: this.executionMode,
      useRealAccountMoney: this.useRealAccountMoney,
      realMoneyBalance: realFunds,
      realMoneyAllocatedPct: this.realMoneyAllocatedPct,
      initialCapital: this.initialCapital,
      availableCapital: Number(this.availableCapital.toFixed(2)),
      usedMargin: Number(this.usedMargin.toFixed(2)),
      totalRealizedPnl: Number(this.totalRealizedPnl.toFixed(2)),
      totalUnrealizedPnl: Number(this.totalUnrealizedPnl.toFixed(2)),
      maxOpenPositions: this.maxOpenPositions,
      capitalPerTrade: this.capitalPerTrade,
      targetPct: this.targetPct,
      stopLossPct: this.stopLossPct,
      trailingStopLossEnabled: this.trailingStopLossEnabled,
      routingContract: angelBrokerService.getRoutingContract(),
      brokerStatus: angelBrokerService.getStatus(),
      activePositions: this.dedupeOrders(this.activePositions),
      tradeHistory: this.dedupeOrders(this.tradeHistory),
      decisionLogs: [...this.decisionLogs],
    };
  }
}

export const algoEngine = new AlgoTradingEngine();
