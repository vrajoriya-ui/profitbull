import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Layers, Save, SlidersHorizontal } from 'lucide-react';
import type { ManualTradeLimitsConfig } from '../../types/scanner';
import { authFetch, safeJsonResponse } from '../../utils/authClient';
import { IconBadge } from '../ui/PremiumIcon';
import { formatDateTimeShort } from './AdminConsoleShared';

interface AdminManualTradeLimitsCardProps {
  onUpdated?: (config: ManualTradeLimitsConfig) => void;
  onNotify?: (type: 'success' | 'error', text: string) => void;
}

const PRESET_LIMITS = [1, 2, 3, 5, 10];
const PRESET_LOTS = [1, 2, 3, 5, 10];

export const AdminManualTradeLimitsCard: React.FC<AdminManualTradeLimitsCardProps> = ({
  onUpdated,
  onNotify,
}) => {
  const [config, setConfig] = useState<ManualTradeLimitsConfig | null>(null);
  const [dailyTradeLimit, setDailyTradeLimit] = useState<number>(2);
  const [tradeQuantityLots, setTradeQuantityLots] = useState<number>(1);
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const loadLimits = useCallback(async () => {
    try {
      const res = await authFetch('/api/admin/trade-limits', { cache: 'no-store' });
      const json = await safeJsonResponse(res);
      if (res.ok && json?.success && json.limits) {
        const limits = json.limits as ManualTradeLimitsConfig;
        setConfig(limits);
        setDailyTradeLimit(limits.dailyTradeLimit);
        setTradeQuantityLots(limits.tradeQuantityLots);
      }
    } catch {
      // non-fatal
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadLimits();
  }, [loadLimits]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const safeLimit = Math.max(1, Math.min(50, Math.floor(Number(dailyTradeLimit) || 1)));
    const safeLots = Math.max(1, Math.min(50, Math.floor(Number(tradeQuantityLots) || 1)));
    setDailyTradeLimit(safeLimit);
    setTradeQuantityLots(safeLots);
    setSaving(true);
    setStatusMessage(null);
    try {
      const res = await authFetch('/api/admin/trade-limits', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dailyTradeLimit: safeLimit,
          tradeQuantityLots: safeLots,
        }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success || !json.limits) {
        throw new Error(json?.error || 'Failed to update daily trade limit and quantity.');
      }
      const next = json.limits as ManualTradeLimitsConfig;
      setConfig(next);
      setDailyTradeLimit(next.dailyTradeLimit);
      setTradeQuantityLots(next.tradeQuantityLots);
      const msg = `Saved & synced across all rules: Max ${next.dailyTradeLimit} trade${
        next.dailyTradeLimit === 1 ? '' : 's'
      }/day · ${next.tradeQuantityLots} lot${next.tradeQuantityLots === 1 ? '' : 's'}/trade.`;
      setStatusMessage({ type: 'success', text: msg });
      onNotify?.('success', msg);
      onUpdated?.(next);
    } catch (err: any) {
      const msg = err?.message || 'Unable to save manual trade limits.';
      setStatusMessage({ type: 'error', text: msg });
      onNotify?.('error', msg);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={handleSave}
      className="bg-[#0B1221] border border-slate-800/90 rounded-xl p-5 space-y-4"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <IconBadge icon={SlidersHorizontal} tone="orange" size="md" className="mt-0.5" />
          <div>
            <h2 className="font-display text-base font-bold text-white">
              Manual Daily Trade Limit &amp; Trade Quantity
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Set and update the daily trade limit and lot quantity manually anytime. Applies automatically to all Stock F&amp;O, NIFTY/BANKNIFTY, SENSEX, High Volume + OI, Directional Momentum &amp; Auto-Trading rules.
            </p>
          </div>
        </div>

        {config && (
          <div className="text-left sm:text-right shrink-0">
            <div className="text-[11px] text-slate-400">Active Global Setting</div>
            <div className="font-mono text-sm font-bold text-orange-400 tabular-nums">
              {config.dailyTradeLimit} Trades/Day · {config.tradeQuantityLots} Lot
              {config.tradeQuantityLots === 1 ? '' : 's'}
            </div>
          </div>
        )}
      </div>

      {loading ? (
        <div className="py-4 text-xs text-slate-400">Loading current trade limits...</div>
      ) : (
        <>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Daily Trade Limit */}
            <div className="rounded-xl border border-slate-800 bg-[#070D19] p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="pb-manual-daily-trade-limit"
                  className="text-xs font-semibold text-slate-200"
                >
                  Daily Trade Limit (Trades / Day)
                </label>
                <span className="text-[11px] font-mono text-slate-400">Range: 1–50</span>
              </div>
              <input
                id="pb-manual-daily-trade-limit"
                type="number"
                min={1}
                max={50}
                step={1}
                value={dailyTradeLimit}
                onChange={(e) => setDailyTradeLimit(Number(e.target.value))}
                className="w-full px-3.5 py-2 rounded-lg bg-[#0B1221] border border-slate-700 text-sm font-mono font-bold text-white tabular-nums focus:outline-none focus:border-orange-500"
              />
              <div className="flex flex-wrap items-center gap-1.5">
                {PRESET_LIMITS.map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setDailyTradeLimit(n)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-mono font-semibold border cursor-pointer transition-colors ${
                      dailyTradeLimit === n
                        ? 'bg-orange-500/20 border-orange-400/70 text-orange-300'
                        : 'bg-[#0B1221] border-slate-800 text-slate-400 hover:text-white'
                    }`}
                  >
                    {n} {n === 1 ? 'Trade' : 'Trades'}
                  </button>
                ))}
              </div>
            </div>

            {/* Trade Quantity (Lots) */}
            <div className="rounded-xl border border-slate-800 bg-[#070D19] p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="pb-manual-trade-qty-lots"
                  className="text-xs font-semibold text-slate-200"
                >
                  Trade Quantity (Lots / Trade)
                </label>
                <span className="text-[11px] font-mono text-slate-400">Range: 1–50</span>
              </div>
              <input
                id="pb-manual-trade-qty-lots"
                type="number"
                min={1}
                max={50}
                step={1}
                value={tradeQuantityLots}
                onChange={(e) => setTradeQuantityLots(Number(e.target.value))}
                className="w-full px-3.5 py-2 rounded-lg bg-[#0B1221] border border-slate-700 text-sm font-mono font-bold text-white tabular-nums focus:outline-none focus:border-orange-500"
              />
              <div className="flex flex-wrap items-center gap-1.5">
                {PRESET_LOTS.map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setTradeQuantityLots(n)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-mono font-semibold border cursor-pointer transition-colors ${
                      tradeQuantityLots === n
                        ? 'bg-emerald-500/20 border-emerald-400/70 text-emerald-300'
                        : 'bg-[#0B1221] border-slate-800 text-slate-400 hover:text-white'
                    }`}
                  >
                    {n} {n === 1 ? 'Lot' : 'Lots'}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Synced Engines Strip */}
          {config?.syncedEngines && (
            <div className="rounded-lg border border-slate-800/90 bg-[#070D19] px-3.5 py-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-slate-400">
              <span className="inline-flex items-center gap-1.5 text-slate-300 font-semibold">
                <Layers size={12} className="text-emerald-400" />
                <span>Synced Rules:</span>
              </span>
              <span className="font-mono">
                F&amp;O: {config.syncedEngines.foStrategyMaxNormalTrades}T /{' '}
                {config.syncedEngines.foStrategyFixedLots}L
              </span>
              <span className="font-mono">
                SENSEX: {config.syncedEngines.sensexMaxDailyTrades}T /{' '}
                {config.syncedEngines.sensexLotQuantity}L
              </span>
              <span className="font-mono">
                High Vol+OI: {config.syncedEngines.highVolumeMaxDailyTrades}T /{' '}
                {config.syncedEngines.highVolumeDefaultLots}L
              </span>
              <span className="font-mono">
                Directional: {config.syncedEngines.directionalMaxDailyTrades}T /{' '}
                {config.syncedEngines.directionalDefaultLots}L
              </span>
              <span className="font-mono">
                Auto-Algo: {config.syncedEngines.algoDailyTradeLimit}T /{' '}
                {config.syncedEngines.algoConfiguredLots}L
              </span>
            </div>
          )}

          {statusMessage && (
            <div
              className={`rounded-lg px-3.5 py-2.5 text-xs border flex items-center gap-2 ${
                statusMessage.type === 'success'
                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                  : 'bg-rose-500/10 border-rose-500/30 text-rose-200'
              }`}
            >
              <CheckCircle2 size={14} className="shrink-0" />
              <span>{statusMessage.text}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-slate-800/70">
            <div className="text-[11px] text-slate-500">
              {config?.updatedAt ? (
                <>
                  Last updated by <strong className="text-slate-300">{config.updatedBy}</strong> ·{' '}
                  {formatDateTimeShort(config.updatedAt)}
                </>
              ) : (
                'Applies permanently across Paper & Live modes until updated again.'
              )}
            </div>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold bg-orange-500 hover:bg-orange-400 text-slate-950 disabled:opacity-50 cursor-pointer whitespace-nowrap transition-colors"
            >
              <Save size={14} />
              <span>{saving ? 'Saving & Syncing...' : 'Save & Apply to All Rules'}</span>
            </button>
          </div>
        </>
      )}
    </form>
  );
};
