import { getDb } from './db';
import type {
  TradeQuantityAfterDay15Mode,
  TradeQuantityScheduleDayEntry,
  TradeQuantityScheduleStatus,
} from '../src/types/scanner';

const TOTAL_SCHEDULE_DAYS = 15;
const MIN_LOTS = 1;
const MAX_LOTS = 50;

interface TradeQuantityScheduleRow {
  id: string;
  enabled: number;
  start_trading_date: string;
  day_quantities_json: string;
  after_day15_behavior: string;
  last_synced_date: string | null;
  updated_by: string | null;
  updated_at: string | null;
}

function getCurrentIstDateParts(now = new Date()): {
  year: number;
  month: number;
  day: number;
  dayOfWeek: number;
  dateStr: string;
} {
  const ist = new Date(now.getTime() + now.getTimezoneOffset() * 60_000 + 330 * 60_000);
  const year = ist.getFullYear();
  const month = ist.getMonth() + 1;
  const day = ist.getDate();
  const dayOfWeek = ist.getDay(); // 0=Sun, 6=Sat
  const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return { year, month, day, dayOfWeek, dateStr };
}

function parseYmdToUtcDate(ymd: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || '').trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (!Number.isInteger(y) || !Number.isInteger(mo) || !Number.isInteger(d)) return null;
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  return dt;
}

function formatUtcDateYmd(dt: Date): string {
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function isWeekdayUtc(dt: Date): boolean {
  const dow = dt.getUTCDay();
  return dow !== 0 && dow !== 6;
}

/**
 * Normalizes a YYYY-MM-DD date to a trading day (Mon-Fri).
 * If it falls on Saturday or Sunday, advances to the following Monday.
 */
function normalizeToTradingDay(ymd: string): string {
  const dt = parseYmdToUtcDate(ymd) || parseYmdToUtcDate(getCurrentIstDateParts().dateStr)!;
  while (!isWeekdayUtc(dt)) {
    dt.setUTCDate(dt.getUTCDate() + 1);
  }
  return formatUtcDateYmd(dt);
}

/**
 * Adds (or subtracts) N consecutive trading days (Mon-Fri) from a given YYYY-MM-DD date.
 */
function addTradingDays(ymd: string, tradingDaysDelta: number): string {
  const dt = parseYmdToUtcDate(normalizeToTradingDay(ymd))!;
  if (tradingDaysDelta === 0) return formatUtcDateYmd(dt);
  const step = tradingDaysDelta > 0 ? 1 : -1;
  let remaining = Math.abs(tradingDaysDelta);
  while (remaining > 0) {
    dt.setUTCDate(dt.getUTCDate() + step);
    if (isWeekdayUtc(dt)) {
      remaining--;
    }
  }
  return formatUtcDateYmd(dt);
}

/**
 * Returns the 0-based count of trading days elapsed from `startYmd` to `currentYmd`.
 * - Same trading day -> 0 (Day 1)
 * - Next weekday -> 1 (Day 2)
 * - Weekend between Fri and Mon -> Fri=0, Sat=0, Sun=0, Mon=1 (consecutive trading days only)
 * - If currentYmd is before startYmd -> 0 (Day 1)
 */
function countElapsedTradingDays(startYmd: string, currentYmd: string): number {
  const startDt = parseYmdToUtcDate(normalizeToTradingDay(startYmd));
  const curDt = parseYmdToUtcDate(currentYmd);
  if (!startDt || !curDt) return 0;
  if (curDt.getTime() <= startDt.getTime()) return 0;

  let elapsed = 0;
  const cursor = new Date(startDt.getTime());
  // Guard against extreme date spans (> 50 years)
  let safetyCounter = 0;
  while (cursor.getTime() < curDt.getTime() && safetyCounter < 20_000) {
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    if (isWeekdayUtc(cursor)) {
      elapsed++;
    }
    safetyCounter++;
  }
  return elapsed;
}

function clampLots(value: unknown, fallback = 1): number {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(MIN_LOTS, Math.min(MAX_LOTS, n));
}

function sanitizeDayQuantities(input: unknown, fallback = 1): number[] {
  const arr = Array.isArray(input) ? input : [];
  const result: number[] = [];
  for (let i = 0; i < TOTAL_SCHEDULE_DAYS; i++) {
    result.push(clampLots(arr[i] ?? fallback, fallback));
  }
  return result;
}

class TradeQuantityScheduleService {
  private schemaReady = false;
  private dailyRolloverTimer: ReturnType<typeof setInterval> | null = null;
  private onDailySyncCallbacks: Array<(activeLots: number, activeDay: number, dateStr: string) => void> = [];

  private ensureSchema(): void {
    if (this.schemaReady) return;
    const db = getDb();
    db.exec(`
      CREATE TABLE IF NOT EXISTS Trade_Quantity_Schedule (
        id TEXT PRIMARY KEY,
        enabled INTEGER NOT NULL DEFAULT 0,
        start_trading_date TEXT NOT NULL,
        day_quantities_json TEXT NOT NULL,
        after_day15_behavior TEXT NOT NULL DEFAULT 'HOLD_DAY_15',
        last_synced_date TEXT,
        updated_by TEXT,
        updated_at TEXT
      );
    `);

    const existing = db
      .prepare(`SELECT id FROM Trade_Quantity_Schedule WHERE id = 'global'`)
      .get() as { id: string } | undefined;

    if (!existing) {
      let defaultLots = 1;
      try {
        const foRow = db
          .prepare(`SELECT fixed_lots FROM FO_Strategy_Config WHERE id = 'global' LIMIT 1`)
          .get() as { fixed_lots?: number } | undefined;
        if (foRow?.fixed_lots) {
          defaultLots = clampLots(foRow.fixed_lots, 1);
        }
      } catch {
        defaultLots = 1;
      }

      const todayTradingDate = normalizeToTradingDay(getCurrentIstDateParts().dateStr);
      const initialQuantities = Array.from({ length: TOTAL_SCHEDULE_DAYS }, () => defaultLots);
      const nowIso = new Date().toISOString();

      db.prepare(
        `INSERT INTO Trade_Quantity_Schedule (
          id, enabled, start_trading_date, day_quantities_json,
          after_day15_behavior, last_synced_date, updated_by, updated_at
        ) VALUES ('global', 0, ?, ?, 'HOLD_DAY_15', ?, 'system', ?)`
      ).run(todayTradingDate, JSON.stringify(initialQuantities), todayTradingDate, nowIso);
    }

    this.schemaReady = true;
  }

  private getRow(): TradeQuantityScheduleRow {
    this.ensureSchema();
    const db = getDb();
    const row = db
      .prepare(`SELECT * FROM Trade_Quantity_Schedule WHERE id = 'global' LIMIT 1`)
      .get() as TradeQuantityScheduleRow | undefined;
    if (!row) {
      const today = normalizeToTradingDay(getCurrentIstDateParts().dateStr);
      return {
        id: 'global',
        enabled: 0,
        start_trading_date: today,
        day_quantities_json: JSON.stringify(Array.from({ length: TOTAL_SCHEDULE_DAYS }, () => 1)),
        after_day15_behavior: 'HOLD_DAY_15',
        last_synced_date: today,
        updated_by: 'system',
        updated_at: new Date().toISOString(),
      };
    }
    return row;
  }

  public registerDailySyncListener(
    cb: (activeLots: number, activeDay: number, dateStr: string) => void
  ): void {
    this.onDailySyncCallbacks.push(cb);
  }

  private notifyListeners(activeLots: number, activeDay: number, dateStr: string): void {
    for (const cb of this.onDailySyncCallbacks) {
      try {
        cb(activeLots, activeDay, dateStr);
      } catch {
        // Non-fatal listener failure
      }
    }
  }

  public startDailyRolloverWatcher(): void {
    if (this.dailyRolloverTimer) return;
    this.syncForCurrentTradingDay();
    this.dailyRolloverTimer = setInterval(() => {
      this.syncForCurrentTradingDay();
    }, 60_000);
    this.dailyRolloverTimer.unref?.();
  }

  private computeActiveState(row: TradeQuantityScheduleRow, referenceDateYmd?: string): {
    enabled: boolean;
    startTradingDate: string;
    currentTradingDate: string;
    activeDay: number;
    activeQuantity: number;
    dayQuantities: number[];
    afterDay15Behavior: TradeQuantityAfterDay15Mode;
    schedule: TradeQuantityScheduleDayEntry[];
  } {
    const enabled = Boolean(row.enabled);
    const startTradingDate = normalizeToTradingDay(row.start_trading_date);
    const currentTradingDate =
      referenceDateYmd && parseYmdToUtcDate(referenceDateYmd)
        ? referenceDateYmd.trim()
        : getCurrentIstDateParts().dateStr;

    let parsedQuantities: number[];
    try {
      parsedQuantities = sanitizeDayQuantities(JSON.parse(row.day_quantities_json), 1);
    } catch {
      parsedQuantities = Array.from({ length: TOTAL_SCHEDULE_DAYS }, () => 1);
    }

    const afterDay15Behavior: TradeQuantityAfterDay15Mode =
      row.after_day15_behavior === 'LOOP_TO_DAY_1' ? 'LOOP_TO_DAY_1' : 'HOLD_DAY_15';

    const elapsed = countElapsedTradingDays(startTradingDate, currentTradingDate);
    let activeDay: number;
    let cycleStartDate = startTradingDate;
    if (elapsed < TOTAL_SCHEDULE_DAYS) {
      activeDay = elapsed + 1;
    } else if (afterDay15Behavior === 'LOOP_TO_DAY_1') {
      const completedCycles = Math.floor(elapsed / TOTAL_SCHEDULE_DAYS);
      activeDay = (elapsed % TOTAL_SCHEDULE_DAYS) + 1;
      cycleStartDate = addTradingDays(startTradingDate, completedCycles * TOTAL_SCHEDULE_DAYS);
    } else {
      activeDay = TOTAL_SCHEDULE_DAYS;
    }

    const activeQuantity = clampLots(parsedQuantities[activeDay - 1], 1);

    const schedule: TradeQuantityScheduleDayEntry[] = parsedQuantities.map((qty, idx) => {
      const dayNum = idx + 1;
      const scheduledDate = addTradingDays(cycleStartDate, idx);
      const status: TradeQuantityScheduleDayEntry['status'] =
        dayNum < activeDay ? 'COMPLETED' : dayNum === activeDay ? 'ACTIVE' : 'UPCOMING';
      return {
        day: dayNum,
        quantity: qty,
        scheduledDate,
        status,
      };
    });

    return {
      enabled,
      startTradingDate,
      currentTradingDate,
      activeDay,
      activeQuantity,
      dayQuantities: parsedQuantities,
      afterDay15Behavior,
      schedule,
    };
  }

  /**
   * Automatically checks if a new IST trading day has started and synchronizes
   * active scheduled trade quantity across all trading engines when enabled.
   */
  public syncForCurrentTradingDay(forceNotify = false): TradeQuantityScheduleStatus {
    const row = this.getRow();
    const computed = this.computeActiveState(row);
    const todayIst = getCurrentIstDateParts().dateStr;

    if (row.last_synced_date !== todayIst || forceNotify) {
      const db = getDb();
      db.prepare(
        `UPDATE Trade_Quantity_Schedule SET last_synced_date = ? WHERE id = 'global'`
      ).run(todayIst);

      if (computed.enabled) {
        this.notifyListeners(computed.activeQuantity, computed.activeDay, todayIst);
      }
    }

    return {
      ...computed,
      lastSyncedDate: todayIst,
      updatedBy: row.updated_by || 'system',
      updatedAt: row.updated_at || new Date().toISOString(),
    };
  }

  public getStatus(referenceDateYmd?: string): TradeQuantityScheduleStatus {
    const row = this.getRow();
    if (!referenceDateYmd) {
      return this.syncForCurrentTradingDay(false);
    }
    const computed = this.computeActiveState(row, referenceDateYmd);
    return {
      ...computed,
      lastSyncedDate: row.last_synced_date || null,
      updatedBy: row.updated_by || 'system',
      updatedAt: row.updated_at || new Date().toISOString(),
    };
  }

  /**
   * Returns today's configured Trade Quantity (in Lots) if the 15-day schedule is enabled,
   * or `null` when the schedule is disabled (allowing existing engine defaults to apply).
   * Automatically advances on every new consecutive IST trading day.
   */
  public getActiveLotsIfEnabled(referenceDateYmd?: string): number | null {
    const status = this.getStatus(referenceDateYmd);
    if (!status.enabled) return null;
    return status.activeQuantity;
  }

  /**
   * Resolves the effective lot quantity for any eligible trade in Paper or Live mode.
   */
  public resolveTradeLots(fallbackLots: number): number {
    const scheduled = this.getActiveLotsIfEnabled();
    if (scheduled !== null) {
      return scheduled;
    }
    return clampLots(fallbackLots, 1);
  }

  /**
   * Admin-only permanent update of the 15-day Trade Quantity Schedule.
   * Supports editing all 15 day quantities, toggling enabled/disabled, changing
   * the active day (1..15) or startTradingDate, and selecting after-Day-15 behavior.
   */
  public updateSchedule(params: {
    enabled?: boolean;
    dayQuantities?: number[];
    activeDay?: number;
    startTradingDate?: string;
    afterDay15Behavior?: TradeQuantityAfterDay15Mode;
    actorEmail: string;
  }): TradeQuantityScheduleStatus {
    this.ensureSchema();
    const current = this.getRow();
    const currentComputed = this.computeActiveState(current);
    const todayTradingDate = normalizeToTradingDay(getCurrentIstDateParts().dateStr);

    let nextDayQuantities = currentComputed.dayQuantities;
    if (params.dayQuantities !== undefined) {
      if (!Array.isArray(params.dayQuantities) || params.dayQuantities.length !== TOTAL_SCHEDULE_DAYS) {
        const err: any = new Error(
          `Provide exactly ${TOTAL_SCHEDULE_DAYS} day-wise quantities (Day 1 to Day 15).`
        );
        err.statusCode = 400;
        throw err;
      }
      const validated: number[] = [];
      for (let i = 0; i < TOTAL_SCHEDULE_DAYS; i++) {
        const raw = Number(params.dayQuantities[i]);
        if (!Number.isInteger(raw) || raw < MIN_LOTS || raw > MAX_LOTS) {
          const err: any = new Error(
            `Day ${i + 1} quantity must be a whole number between ${MIN_LOTS} and ${MAX_LOTS} lot(s).`
          );
          err.statusCode = 400;
          throw err;
        }
        validated.push(raw);
      }
      nextDayQuantities = validated;
    }

    const nextEnabled =
      typeof params.enabled === 'boolean' ? params.enabled : currentComputed.enabled;

    const nextAfterDay15: TradeQuantityAfterDay15Mode =
      params.afterDay15Behavior === 'LOOP_TO_DAY_1' || params.afterDay15Behavior === 'HOLD_DAY_15'
        ? params.afterDay15Behavior
        : currentComputed.afterDay15Behavior;

    let nextStartTradingDate = currentComputed.startTradingDate;
    if (typeof params.activeDay === 'number' && Number.isFinite(params.activeDay)) {
      const targetDay = Math.floor(params.activeDay);
      if (targetDay < 1 || targetDay > TOTAL_SCHEDULE_DAYS) {
        const err: any = new Error(`Active trading day must be between 1 and ${TOTAL_SCHEDULE_DAYS}.`);
        err.statusCode = 400;
        throw err;
      }
      // Shift start_trading_date back by (targetDay - 1) trading days so today maps exactly to targetDay
      nextStartTradingDate = addTradingDays(todayTradingDate, -(targetDay - 1));
    } else if (typeof params.startTradingDate === 'string' && params.startTradingDate.trim()) {
      const parsed = parseYmdToUtcDate(params.startTradingDate.trim());
      if (!parsed) {
        const err: any = new Error('Invalid startTradingDate format. Use YYYY-MM-DD.');
        err.statusCode = 400;
        throw err;
      }
      nextStartTradingDate = normalizeToTradingDay(params.startTradingDate.trim());
    }

    const nowIso = new Date().toISOString();
    const todayIst = getCurrentIstDateParts().dateStr;
    const db = getDb();
    db.prepare(
      `UPDATE Trade_Quantity_Schedule
       SET enabled = ?,
           start_trading_date = ?,
           day_quantities_json = ?,
           after_day15_behavior = ?,
           last_synced_date = ?,
           updated_by = ?,
           updated_at = ?
       WHERE id = 'global'`
    ).run(
      nextEnabled ? 1 : 0,
      nextStartTradingDate,
      JSON.stringify(nextDayQuantities),
      nextAfterDay15,
      todayIst,
      params.actorEmail,
      nowIso
    );

    const updated = this.syncForCurrentTradingDay(true);
    return updated;
  }

  /**
   * Admin-only reset: resets all 15 trading days to `defaultQuantity` (default 1 lot)
   * and restarts the schedule from Day 1 (today's trading day).
   */
  public resetSchedule(params: {
    defaultQuantity?: number;
    keepEnabled?: boolean;
    actorEmail: string;
  }): TradeQuantityScheduleStatus {
    this.ensureSchema();
    const current = this.getRow();
    const qty = clampLots(params.defaultQuantity ?? 1, 1);
    const resetQuantities = Array.from({ length: TOTAL_SCHEDULE_DAYS }, () => qty);
    const todayTradingDate = normalizeToTradingDay(getCurrentIstDateParts().dateStr);
    const nextEnabled =
      typeof params.keepEnabled === 'boolean' ? params.keepEnabled : Boolean(current.enabled);
    const nowIso = new Date().toISOString();
    const todayIst = getCurrentIstDateParts().dateStr;

    const db = getDb();
    db.prepare(
      `UPDATE Trade_Quantity_Schedule
       SET enabled = ?,
           start_trading_date = ?,
           day_quantities_json = ?,
           last_synced_date = ?,
           updated_by = ?,
           updated_at = ?
       WHERE id = 'global'`
    ).run(
      nextEnabled ? 1 : 0,
      todayTradingDate,
      JSON.stringify(resetQuantities),
      todayIst,
      params.actorEmail,
      nowIso
    );

    return this.syncForCurrentTradingDay(true);
  }
}

export const tradeQuantityScheduleService = new TradeQuantityScheduleService();
