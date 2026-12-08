import React, { useCallback, useEffect, useState } from 'react';
import { CalendarDays, RefreshCw, RotateCcw, Save } from 'lucide-react';
import type {
  AdminFOMonitorOverview,
  TradeQuantityAfterDay15Mode,
  TradeQuantityScheduleStatus,
} from '../../types/scanner';
import { authFetch, safeJsonResponse } from '../../utils/authClient';
import { IconBadge } from '../ui/PremiumIcon';
import { ToggleSwitch, formatDateTimeShort } from './AdminConsoleShared';

interface AdminTradeQuantityScheduleCardProps {
  onNotify: (type: 'success' | 'error', text: string) => void;
  onConfirm: (opts: {
    title: string;
    message: string;
    confirmLabel: string;
    tone?: 'danger' | 'warning' | 'primary';
    onConfirm: () => Promise<void> | void;
  }) => void;
  onFoOverviewUpdated?: (overview: AdminFOMonitorOverview) => void;
}

function formatShortTradingDate(ymd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || '').trim());
  if (!m) return ymd || '—';
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return dt.toLocaleDateString('en-IN', {
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    timeZone: 'UTC',
  });
}

export const AdminTradeQuantityScheduleCard: React.FC<AdminTradeQuantityScheduleCardProps> = ({
  onNotify,
  onConfirm,
  onFoOverviewUpdated,
}) => {
  const [scheduleStatus, setScheduleStatus] = useState<TradeQuantityScheduleStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);

  const [enabled, setEnabled] = useState(false);
  const [dayQuantities, setDayQuantities] = useState<number[]>(() => Array.from({ length: 15 }, () => 1));
  const [activeDay, setActiveDay] = useState<number>(1);
  const [afterDay15Behavior, setAfterDay15Behavior] =
    useState<TradeQuantityAfterDay15Mode>('HOLD_DAY_15');
  const [bulkLotsInput, setBulkLotsInput] = useState<string>('1');

  const applyServerSchedule = useCallback((sched: TradeQuantityScheduleStatus) => {
    setScheduleStatus(sched);
    setEnabled(Boolean(sched.enabled));
    setDayQuantities(
      Array.isArray(sched.dayQuantities) && sched.dayQuantities.length === 15
        ? sched.dayQuantities.map((v) => Math.max(1, Math.min(50, Math.floor(Number(v) || 1))))
        : Array.from({ length: 15 }, () => 1)
    );
    setActiveDay(Math.max(1, Math.min(15, Math.floor(Number(sched.activeDay) || 1))));
    setAfterDay15Behavior(
      sched.afterDay15Behavior === 'LOOP_TO_DAY_1' ? 'LOOP_TO_DAY_1' : 'HOLD_DAY_15'
    );
  }, []);

  const loadSchedule = useCallback(async () => {
    setLoading(true);
    try {
      const res = await authFetch('/api/admin/trade-quantity-schedule', { cache: 'no-store' });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success || !json?.schedule) {
        throw new Error(json?.error || 'Unable to load 15-Day Trade Quantity Schedule.');
      }
      applyServerSchedule(json.schedule as TradeQuantityScheduleStatus);
    } catch (err: any) {
      onNotify('error', err?.message || 'Failed to load 15-Day Trade Quantity Schedule.');
    } finally {
      setLoading(false);
    }
  }, [applyServerSchedule, onNotify]);

  useEffect(() => {
    loadSchedule();
  }, [loadSchedule]);

  const handleDayQuantityChange = (dayIndex: number, rawValue: string) => {
    const parsed = Math.floor(Number(rawValue));
    const safeVal = Number.isFinite(parsed) ? Math.max(1, Math.min(50, parsed)) : 1;
    setDayQuantities((prev) => {
      const next = [...prev];
      next[dayIndex] = safeVal;
      return next;
    });
  };

  const handleApplyAllDays = () => {
    const parsed = Math.floor(Number(bulkLotsInput));
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 50) {
      onNotify('error', 'Enter a whole number between 1 and 50 lots.');
      return;
    }
    setDayQuantities(Array.from({ length: 15 }, () => parsed));
  };

  const handleSave = async () => {
    for (let i = 0; i < 15; i++) {
      const val = Number(dayQuantities[i]);
      if (!Number.isInteger(val) || val < 1 || val > 50) {
        onNotify('error', `Day ${i + 1} quantity must be a whole number between 1 and 50 lots.`);
        return;
      }
    }

    setSaving(true);
    try {
      const res = await authFetch('/api/admin/trade-quantity-schedule', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled,
          dayQuantities,
          activeDay,
          afterDay15Behavior,
        }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success || !json?.schedule) {
        throw new Error(json?.error || 'Unable to save 15-Day Trade Quantity Schedule.');
      }
      applyServerSchedule(json.schedule as TradeQuantityScheduleStatus);
      if (json.overview && onFoOverviewUpdated) {
        onFoOverviewUpdated(json.overview as AdminFOMonitorOverview);
      }
      onNotify('success', json.message || '15-Day Trade Quantity Schedule saved permanently.');
    } catch (err: any) {
      onNotify('error', err?.message || 'Unable to save 15-Day Trade Quantity Schedule.');
    } finally {
      setSaving(false);
    }
  };

  const handleReset = () => {
    onConfirm({
      title: 'Reset 15-Day Trade Quantity Schedule?',
      message:
        'This will reset Day 1 to Day 15 back to 1 lot per trade and restart the schedule at Day 1 (today).',
      confirmLabel: 'Reset to Day 1',
      tone: 'warning',
      onConfirm: async () => {
        setResetting(true);
        try {
          const res = await authFetch('/api/admin/trade-quantity-schedule/reset', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ defaultQuantity: 1, keepEnabled: enabled }),
          });
          const json = await safeJsonResponse(res);
          if (!res.ok || !json?.success || !json?.schedule) {
            throw new Error(json?.error || 'Unable to reset 15-Day Trade Quantity Schedule.');
          }
          applyServerSchedule(json.schedule as TradeQuantityScheduleStatus);
          if (json.overview && onFoOverviewUpdated) {
            onFoOverviewUpdated(json.overview as AdminFOMonitorOverview);
          }
          onNotify('success', json.message || '15-Day Trade Quantity Schedule reset to Day 1.');
        } catch (err: any) {
          onNotify('error', err?.message || 'Unable to reset 15-Day Trade Quantity Schedule.');
        } finally {
          setResetting(false);
        }
      },
    });
  };

  const currentDayPreviewQty = dayQuantities[activeDay - 1] ?? 1;
  const busy = loading || saving || resetting;

  return (
    <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl p-5 space-y-4">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <IconBadge
            icon={CalendarDays}
            tone={enabled ? 'green' : 'navy'}
            size="md"
            className="mt-0.5"
          />
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-base font-bold text-white">
                15-Day Trade Quantity Schedule (Day 1 – Day 15)
              </h2>
              <span
                className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded border ${
                  enabled
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                    : 'border-slate-700 bg-slate-800/70 text-slate-400'
                }`}
              >
                {enabled
                  ? `Active · Day ${activeDay} (${currentDayPreviewQty} Lot${currentDayPreviewQty === 1 ? '' : 's'})`
                  : 'Paused'}
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              Set trade quantity (in lots) for 15 consecutive trading days (Mon–Fri IST). Advances automatically each trading day and applies to all eligible trades in both Paper Trading and Live Trading modes.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3 self-start shrink-0">
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium text-slate-300">
              {enabled ? 'Enabled' : 'Disabled'}
            </span>
            <ToggleSwitch
              checked={enabled}
              onChange={setEnabled}
              label="Enable 15-Day Trade Quantity Schedule"
              disabled={busy}
            />
          </div>
          <button
            type="button"
            onClick={loadSchedule}
            disabled={busy}
            className="min-h-[34px] px-2.5 py-1.5 rounded-lg border border-slate-700 bg-[#0F182B] hover:bg-slate-800 text-xs text-slate-300 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            title="Refresh schedule status"
          >
            <RefreshCw size={12} className={loading ? 'animate-spin text-orange-400' : ''} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Controls Strip: Active Day, After Day 15 Behavior, Quick Fill */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-1">
        <div>
          <label
            htmlFor="pb-qty-active-day"
            className="block text-[11px] font-medium text-slate-400 mb-1"
          >
            Current Active Trading Day
          </label>
          <select
            id="pb-qty-active-day"
            value={activeDay}
            disabled={busy}
            onChange={(e) => setActiveDay(Number(e.target.value) || 1)}
            className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-xs font-mono text-white focus:outline-none focus:border-emerald-500 disabled:opacity-50"
          >
            {Array.from({ length: 15 }, (_, idx) => {
              const dayNum = idx + 1;
              return (
                <option key={dayNum} value={dayNum}>
                  Day {dayNum} ({dayQuantities[idx]} Lot{dayQuantities[idx] === 1 ? '' : 's'})
                </option>
              );
            })}
          </select>
        </div>

        <div>
          <label
            htmlFor="pb-qty-after-day15"
            className="block text-[11px] font-medium text-slate-400 mb-1"
          >
            After Day 15 Completes
          </label>
          <select
            id="pb-qty-after-day15"
            value={afterDay15Behavior}
            disabled={busy}
            onChange={(e) => setAfterDay15Behavior(e.target.value as TradeQuantityAfterDay15Mode)}
            className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-xs text-white focus:outline-none focus:border-emerald-500 disabled:opacity-50"
          >
            <option value="HOLD_DAY_15">Hold Day 15 Quantity</option>
            <option value="LOOP_TO_DAY_1">Loop Automatically to Day 1</option>
          </select>
        </div>

        <div>
          <label
            htmlFor="pb-qty-bulk-fill"
            className="block text-[11px] font-medium text-slate-400 mb-1"
          >
            Quick Fill All 15 Days (Lots)
          </label>
          <div className="flex items-center gap-2">
            <input
              id="pb-qty-bulk-fill"
              type="number"
              min={1}
              max={50}
              step={1}
              disabled={busy}
              value={bulkLotsInput}
              onChange={(e) => setBulkLotsInput(e.target.value)}
              className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-xs font-mono tabular-nums text-white focus:outline-none focus:border-emerald-500 disabled:opacity-50"
            />
            <button
              type="button"
              disabled={busy}
              onClick={handleApplyAllDays}
              className="h-9 px-3 rounded-lg border border-slate-700 bg-[#0F182B] hover:bg-slate-800 text-xs font-semibold text-slate-200 whitespace-nowrap cursor-pointer disabled:opacity-50 transition-colors"
            >
              Apply All
            </button>
          </div>
        </div>
      </div>

      {/* 15-Day Editable Grid */}
      <div className="grid grid-cols-3 sm:grid-cols-5 gap-2.5 pt-1">
        {dayQuantities.map((qty, idx) => {
          const dayNum = idx + 1;
          const isCurrent = dayNum === activeDay;
          const isCompleted = dayNum < activeDay;
          const scheduledDate = scheduleStatus?.schedule?.[idx]?.scheduledDate;
          return (
            <div
              key={dayNum}
              className={`rounded-lg border p-2.5 transition-colors ${
                isCurrent
                  ? 'border-emerald-500/60 bg-emerald-500/10'
                  : isCompleted
                  ? 'border-slate-800/80 bg-[#070D19]/70'
                  : 'border-slate-800 bg-[#070D19]'
              }`}
            >
              <div className="flex items-center justify-between gap-1 mb-1">
                <label
                  htmlFor={`pb-day-qty-${dayNum}`}
                  className={`text-xs font-bold ${
                    isCurrent ? 'text-emerald-300' : 'text-slate-200'
                  }`}
                >
                  Day {dayNum}
                </label>
                {isCurrent && (
                  <span className="text-[9px] font-bold uppercase tracking-wider text-emerald-300">
                    TODAY
                  </span>
                )}
              </div>
              {scheduledDate && (
                <div className="text-[10px] font-mono text-slate-500 mb-1.5 truncate">
                  {formatShortTradingDate(scheduledDate)}
                </div>
              )}
              <div className="flex items-center gap-1.5">
                <input
                  id={`pb-day-qty-${dayNum}`}
                  type="number"
                  min={1}
                  max={50}
                  step={1}
                  disabled={busy}
                  value={qty}
                  onChange={(e) => handleDayQuantityChange(idx, e.target.value)}
                  aria-label={`Day ${dayNum} trade quantity in lots`}
                  className="w-full h-8 px-2 rounded-md border border-slate-700 bg-[#0B1221] text-xs font-mono font-semibold tabular-nums text-white focus:outline-none focus:border-emerald-400 disabled:opacity-50"
                />
                <span className="text-[10px] text-slate-400 shrink-0">
                  {qty === 1 ? 'lot' : 'lots'}
                </span>
              </div>
            </div>
          );
        })}
      </div>

      {/* Footer Actions */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t border-slate-800/80">
        <div className="text-[11px] text-slate-400">
          {scheduleStatus?.updatedAt ? (
            <span>
              Saved permanently by <strong className="text-slate-200">{scheduleStatus.updatedBy}</strong> ·{' '}
              {formatDateTimeShort(scheduleStatus.updatedAt)} · Start Date:{' '}
              <span className="font-mono text-slate-300">{scheduleStatus.startTradingDate}</span>
            </span>
          ) : (
            <span>Settings are saved permanently in the backend database.</span>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleReset}
            disabled={busy}
            className="min-h-[36px] px-3.5 py-1.5 rounded-lg border border-slate-700 bg-[#0F182B] hover:bg-slate-800 text-xs font-semibold text-slate-200 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition-colors"
          >
            <RotateCcw size={13} />
            <span>{resetting ? 'Resetting...' : 'Reset Quantities'}</span>
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={busy}
            className="min-h-[36px] px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition-colors"
          >
            <Save size={13} />
            <span>{saving ? 'Saving...' : 'Save 15-Day Schedule'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
