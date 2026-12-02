import React, { useState } from 'react';
import { AlgoTradeOrder } from '../types/scanner';
import { authFetch } from '../utils/authClient';
import { OctagonAlert } from 'lucide-react';
import {
  SubscriberStockCardList,
  SubscriberCardItem,
} from './SubscriberStockCardList';

interface ActivePositionsPanelProps {
  positions: AlgoTradeOrder[];
  onRefresh: () => void;
}

export const ActivePositionsPanel: React.FC<ActivePositionsPanelProps> = ({
  positions,
  onRefresh,
}) => {
  const [closingId, setClosingId] = useState<string | null>(null);
  const [confirmExitId, setConfirmExitId] = useState<string | null>(null);
  const [isSquaringOffAll, setIsSquaringOffAll] = useState<boolean>(false);
  const [confirmExitAll, setConfirmExitAll] = useState<boolean>(false);

  const uniquePositions = React.useMemo(() => {
    const seen = new Set<string>();
    return (positions || []).filter((p) => {
      if (!p?.id || seen.has(p.id)) return false;
      seen.add(p.id);
      return true;
    });
  }, [positions]);

  if (uniquePositions.length === 0) {
    return null;
  }

  const handleSingleExit = async (positionId: string) => {
    if (confirmExitId !== positionId) {
      setConfirmExitId(positionId);
      setTimeout(() => {
        setConfirmExitId((prev) => (prev === positionId ? null : prev));
      }, 4000);
      return;
    }

    setConfirmExitId(null);
    setClosingId(positionId);
    try {
      const res = await authFetch('/api/algo/close-position', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ positionId }),
      });
      if (res.ok) onRefresh();
    } catch (e) {
      console.error('Failed to exit position:', e);
    } finally {
      setClosingId(null);
    }
  };

  const handleExitAllPositions = async () => {
    if (!confirmExitAll) {
      setConfirmExitAll(true);
      setTimeout(() => setConfirmExitAll(false), 4000);
      return;
    }

    setConfirmExitAll(false);
    setIsSquaringOffAll(true);
    try {
      const res = await authFetch('/api/algo/square-off-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      if (res.ok) onRefresh();
    } catch (e) {
      console.error('Failed to exit all positions:', e);
    } finally {
      setIsSquaringOffAll(false);
    }
  };

  const netPnl = uniquePositions.reduce((acc, p) => acc + p.pnl, 0);
  const isNetProfit = netPnl >= 0;

  const cardItems: SubscriberCardItem[] = uniquePositions.map((pos) => {
    const isOption = pos.instrumentType === 'ATM_OPTION';
    const entryVal = isOption ? (pos.optionPremium || pos.entryPrice) : pos.entryPrice;
    const liveVal = isOption
      ? (pos.currentOptionPremium ?? pos.currentPrice)
      : (pos.liveSpotPrice ?? pos.currentPrice);
    const dayChange = pos.side === 'BUY' ? liveVal - entryVal : entryVal - liveVal;
    const isConfirming = confirmExitId === pos.id;

    return {
      id: pos.id,
      symbol: pos.symbol,
      displayTitle: pos.optionSymbol || pos.symbol,
      subtitle: `${pos.name}${pos.strikePrice ? ` · Strike ₹${pos.strikePrice}` : ''}`,
      quantity: pos.quantity,
      avgPrice: entryVal,
      livePrice: liveVal,
      dayChange,
      dayChangePct: pos.pnlPercent,
      currentValue: liveVal * pos.quantity,
      todayPnl: pos.netPnl ?? pos.pnl,
      unrealizedPnl: pos.pnl,
      unrealizedPnlPct: pos.pnlPercent,
      leftLabel: 'Current Value',
      centerLabel: "Today's P&L",
      rightLabel: 'Unrealized P&L',
      spotPrice: isOption ? pos.liveSpotPrice : undefined,
      targetPrice: pos.premiumTarget || pos.targetPrice,
      stopLossPrice: pos.premiumStopLoss || pos.stopLossPrice,
      updatedAt: pos.priceUpdatedAt || pos.entryTime,
      actionLabel:
        closingId === pos.id
          ? 'Exiting...'
          : isConfirming
          ? 'Confirm Exit'
          : 'Exit Position',
      secondaryActionLabel: isConfirming ? 'Cancel' : undefined,
      actionVariant: 'rose',
      actionDisabled: closingId === pos.id,
      onAction: () => handleSingleExit(pos.id),
      onSecondaryAction: isConfirming ? () => setConfirmExitId(null) : undefined,
    };
  });

  return (
    <section className="rounded-xl bg-[#0b1120] border border-slate-800/80 p-3 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
        <div className="flex items-center gap-2">
          <h3 className="font-display text-sm font-bold text-white tracking-tight">
            Open Positions
          </h3>
          <span className="font-mono text-[11px] text-orange-400 tabular-nums">
            · {uniquePositions.length} Open
          </span>
        </div>

        <div className="text-right font-mono text-xs">
          <span className="text-slate-400 mr-1.5">Net P&amp;L:</span>
          <span className={`font-bold text-xs sm:text-sm tabular-nums ${isNetProfit ? 'text-emerald-400' : 'text-rose-400'}`}>
            {isNetProfit ? '+' : '-'}₹{Math.abs(netPnl).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
          </span>
        </div>
      </div>

      <SubscriberStockCardList items={cardItems} alwaysShowActions={true} />

      <div className="pt-0.5 flex flex-col sm:flex-row items-center gap-2">
        <button
          type="button"
          onClick={handleExitAllPositions}
          disabled={isSquaringOffAll}
          className={`w-full min-h-[36px] py-1.5 px-3 rounded-lg text-white font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 transition-colors ${
            confirmExitAll ? 'bg-rose-700 hover:bg-rose-600' : 'bg-rose-600 hover:bg-rose-500'
          }`}
        >
          <OctagonAlert size={14} />
          <span>
            {isSquaringOffAll
              ? 'Exiting All Positions...'
              : confirmExitAll
              ? `Click Again to Confirm Exit All (${uniquePositions.length})`
              : `Exit All Positions (${uniquePositions.length} Open)`}
          </span>
        </button>

        {confirmExitAll && (
          <button
            type="button"
            onClick={() => setConfirmExitAll(false)}
            className="w-full sm:w-auto min-h-[36px] px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold text-xs shrink-0 cursor-pointer"
          >
            Cancel
          </button>
        )}
      </div>
    </section>
  );
};
