import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Save, TrendingDown } from 'lucide-react';
import type {
  AdminFOMonitorOverview,
  DrawdownTradeSettingsStatus,
} from '../../types/scanner';
import { authFetch, safeJsonResponse } from '../../utils/authClient';
import { IconBadge } from '../ui/PremiumIcon';
import { ToggleSwitch, formatDateTimeShort } from './AdminConsoleShared';

interface AdminDrawdownTradeSettingsCardProps {
  onNotify: (type: 'success' | 'error', text: string) => void;
  onFoOverviewUpdated?: (overview: AdminFOMonitorOverview) => void;
}

export const AdminDrawdownTradeSettingsCard: React.FC<AdminDrawdownTradeSettingsCardProps> = ({
  onNotify,
  onFoOverviewUpdated,
}) => {
  const [settings, setSettings] = useState<DrawdownTradeSettingsStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [isEnabled, setIsEnabled] = useState<boolean>(false);
  const [drawdownTradeCount, setDrawdownTradeCount] = useState<string>('5');
  const [targetCalculatedLots, setTargetCalculatedLots] = useState<number>(1);

  const applyServerSettings = useCallback((next: DrawdownTradeSettingsStatus) => {
    setSettings(next);
    setIsEnabled(Boolean(next.is_enabled));
    setDrawdownTradeCount(String(Math.max(1, Math.min(50, Math.floor(Number(next.drawdown_trade_count) || 5)))));
  }, []);

  const loadSettings = useCallback(async () => {
    setLoading(true);
    try {
      const [res, stratRes] = await Promise.all([
        authFetch('/api/admin/drawdown-trade-settings', { cache: 'no-store' }),
        authFetch('/api/admin/trading-strategy', { cache: 'no-store' }).catch(() => null),
      ]);
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success || !json?.settings) {
        throw new Error(json?.error || 'Unable to load Drawdown Trade Settings.');
      }
      applyServerSettings(json.settings as DrawdownTradeSettingsStatus);
      if (stratRes && stratRes.ok) {
        const stratJson = await safeJsonResponse(stratRes).catch(() => null);
        const calcLots = Number(stratJson?.strategy?.auto_computed?.calculated_lots);
        if (Number.isFinite(calcLots) && calcLots >= 1) {
          setTargetCalculatedLots(Math.floor(calcLots));
        }
      }
    } catch (err: any) {
      onNotify('error', err?.message || 'Failed to load Drawdown Trade Settings.');
    } finally {
      setLoading(false);
    }
  }, [applyServerSettings, onNotify]);

  useEffect(() => {
    loadSettings();
    const onStrategyUpdate = () => {
      void loadSettings();
    };
    window.addEventListener('profitbull:trading-strategy-updated', onStrategyUpdate);
    return () => {
      window.removeEventListener('profitbull:trading-strategy-updated', onStrategyUpdate);
    };
  }, [loadSettings]);

  const handleSave = async () => {
    const parsedTradeCount = Number(drawdownTradeCount);

    if (!Number.isInteger(parsedTradeCount) || parsedTradeCount < 1 || parsedTradeCount > 50) {
      onNotify('error', 'Trade Count in Drawdown must be a whole number between 1 and 50.');
      return;
    }

    setSaving(true);
    try {
      const res = await authFetch('/api/admin/drawdown-trade-settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          is_enabled: isEnabled,
          drawdown_trade_count: parsedTradeCount,
          drawdown_lot_size: targetCalculatedLots,
        }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success || !json?.settings) {
        throw new Error(json?.error || 'Unable to save Drawdown Trade Settings.');
      }
      applyServerSettings(json.settings as DrawdownTradeSettingsStatus);
      if (json.overview && onFoOverviewUpdated) {
        onFoOverviewUpdated(json.overview as AdminFOMonitorOverview);
      }
      onNotify('success', json.message || 'Drawdown Trade Settings saved.');
    } catch (err: any) {
      onNotify('error', err?.message || 'Unable to save Drawdown Trade Settings.');
    } finally {
      setSaving(false);
    }
  };

  const busy = loading || saving;

  return (
    <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl p-5 space-y-4">
      {/* Header & Toggle Controls */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <IconBadge
            icon={TrendingDown}
            tone={isEnabled ? 'orange' : 'navy'}
            size="md"
            className="mt-0.5"
          />
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-base font-bold text-white">
                Drawdown Trade Settings
              </h2>
              <span
                className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded border ${
                  isEnabled
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                    : 'border-slate-700 bg-slate-800/70 text-slate-400'
                }`}
              >
                {isEnabled ? 'ACTIVE' : 'PAUSED'}
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              Set maximum trade count during drawdown periods. Lot sizing remains strictly controlled by Target &amp; Respective Lots Calculation.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3 self-start shrink-0">
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium text-slate-300">
              {isEnabled ? 'Enabled' : 'Disabled'}
            </span>
            <ToggleSwitch
              checked={isEnabled}
              onChange={setIsEnabled}
              label="Enable Drawdown Trade Settings"
              disabled={busy}
            />
          </div>
          <button
            type="button"
            onClick={loadSettings}
            disabled={busy}
            className="min-h-[34px] px-2.5 py-1.5 rounded-lg border border-slate-700 bg-[#0F182B] hover:bg-slate-800 text-xs text-slate-300 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition-colors"
            title="Refresh drawdown trade settings"
          >
            <RefreshCw size={12} className={loading ? 'animate-spin text-orange-400' : ''} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Drawdown Limit Inputs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
        <div>
          <label
            htmlFor="pb-drawdown-trade-count"
            className="block text-xs font-medium text-slate-300 mb-1.5"
          >
            Trade Count in Drawdown
          </label>
          <div className="relative flex items-center">
            <input
              id="pb-drawdown-trade-count"
              type="number"
              min={1}
              max={50}
              step={1}
              disabled={busy}
              value={drawdownTradeCount}
              onChange={(e) => setDrawdownTradeCount(e.target.value)}
              className="w-full h-10 pl-3 pr-16 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono font-semibold tabular-nums text-white focus:outline-none focus:border-emerald-500 disabled:opacity-50"
            />
            <span className="pointer-events-none absolute right-3 text-xs font-medium text-slate-400">
              trades
            </span>
          </div>
        </div>

        <div>
          <span className="block text-xs font-medium text-slate-300 mb-1.5">
            Trade Lot Size (Target Calc Controlled)
          </span>
          <div className="h-10 px-3 rounded-lg border border-slate-800 bg-[#070D19] flex items-center justify-between text-xs">
            <span className="font-mono font-bold text-emerald-300 tabular-nums">
              {targetCalculatedLots} {targetCalculatedLots === 1 ? 'lot' : 'lots'}
            </span>
            <span className="text-[11px] text-slate-400">Read-Only</span>
          </div>
        </div>
      </div>

      {/* Metadata & Full-Width Save Button */}
      <div className="space-y-3 pt-2 border-t border-slate-800/80">
        {settings?.updatedAt && (
          <div className="text-[11px] text-slate-400">
            Last updated by <strong className="text-slate-200">{settings.updatedBy}</strong> ·{' '}
            {formatDateTimeShort(settings.updatedAt)} · Applies across Paper Trading and Live Trading modes
          </div>
        )}
        <button
          type="button"
          onClick={handleSave}
          disabled={busy}
          className="w-full min-h-[40px] px-4 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 transition-colors"
        >
          <Save size={14} />
          <span>{saving ? 'Saving...' : 'Save Settings'}</span>
        </button>
      </div>
    </div>
  );
};
