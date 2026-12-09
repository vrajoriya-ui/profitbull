import { getDb } from './db';
import type { DrawdownTradeSettingsStatus } from '../src/types/scanner';

const DEFAULT_DRAWDOWN_TRADE_COUNT = 5;
const DEFAULT_DRAWDOWN_LOT_SIZE = 1;
const MIN_TRADE_COUNT = 1;
const MAX_TRADE_COUNT = 50;
const MIN_LOT_SIZE = 1;
const MAX_LOT_SIZE = 50;

interface DrawdownTradeSettingsRow {
  id: string;
  is_enabled: number;
  drawdown_trade_count: number;
  drawdown_lot_size: number;
  updated_by: string | null;
  updated_at: string | null;
}

export interface DrawdownEnforcementContext {
  subscriberId?: string | null;
  tradeDate?: string | null;
  currentNetPnl?: number | null;
  peakNetPnl?: number | null;
  tradesTakenToday?: number | null;
  inDrawdown?: boolean;
}

export interface DrawdownEnforcementResult {
  isEnabled: boolean;
  inDrawdown: boolean;
  active: boolean;
  maxTradesAllowed: number | null;
  enforcedLots: number | null;
  tradesTaken: number;
  remainingDrawdownTrades: number | null;
  blocked: boolean;
  blockReason: string | null;
}

function getCurrentIstDateStr(now = new Date()): string {
  const ist = new Date(now.getTime() + 330 * 60_000);
  const yyyy = ist.getUTCFullYear();
  const mm = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(ist.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function clampInt(raw: unknown, min: number, max: number, fallback: number): number {
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

class DrawdownTradeSettingsService {
  private schemaReady = false;

  public ensureSchema(): void {
    if (this.schemaReady) return;
    const db = getDb();
    db.exec(`
      CREATE TABLE IF NOT EXISTS Drawdown_Trade_Settings (
        id TEXT PRIMARY KEY,
        is_enabled INTEGER NOT NULL DEFAULT 0,
        drawdown_trade_count INTEGER NOT NULL DEFAULT 5,
        drawdown_lot_size INTEGER NOT NULL DEFAULT 1,
        updated_by TEXT,
        updated_at TEXT
      );
    `);

    const existing = db
      .prepare(`SELECT id FROM Drawdown_Trade_Settings WHERE id = 'global'`)
      .get() as { id?: string } | undefined;

    if (!existing) {
      db.prepare(
        `INSERT INTO Drawdown_Trade_Settings (
          id, is_enabled, drawdown_trade_count, drawdown_lot_size, updated_by, updated_at
        ) VALUES ('global', 0, ?, ?, 'system', ?)`
      ).run(
        DEFAULT_DRAWDOWN_TRADE_COUNT,
        DEFAULT_DRAWDOWN_LOT_SIZE,
        new Date().toISOString()
      );
    }

    this.schemaReady = true;
  }

  private getRow(): DrawdownTradeSettingsRow {
    this.ensureSchema();
    const db = getDb();
    const row = db
      .prepare(`SELECT * FROM Drawdown_Trade_Settings WHERE id = 'global' LIMIT 1`)
      .get() as DrawdownTradeSettingsRow | undefined;

    if (!row) {
      return {
        id: 'global',
        is_enabled: 0,
        drawdown_trade_count: DEFAULT_DRAWDOWN_TRADE_COUNT,
        drawdown_lot_size: DEFAULT_DRAWDOWN_LOT_SIZE,
        updated_by: 'system',
        updated_at: new Date().toISOString(),
      };
    }

    return row;
  }

  public getSettings(): DrawdownTradeSettingsStatus {
    const row = this.getRow();
    return {
      is_enabled: Boolean(row.is_enabled),
      drawdown_trade_count: clampInt(
        row.drawdown_trade_count,
        MIN_TRADE_COUNT,
        MAX_TRADE_COUNT,
        DEFAULT_DRAWDOWN_TRADE_COUNT
      ),
      drawdown_lot_size: clampInt(
        row.drawdown_lot_size,
        MIN_LOT_SIZE,
        MAX_LOT_SIZE,
        DEFAULT_DRAWDOWN_LOT_SIZE
      ),
      updatedBy: String(row.updated_by || 'system'),
      updatedAt: String(row.updated_at || new Date().toISOString()),
    };
  }

  public updateSettings(params: {
    is_enabled?: boolean;
    drawdown_trade_count?: number;
    drawdown_lot_size?: number;
    actorEmail: string;
  }): DrawdownTradeSettingsStatus {
    this.ensureSchema();
    const current = this.getSettings();

    const nextEnabled =
      typeof params.is_enabled === 'boolean' ? params.is_enabled : current.is_enabled;

    let nextTradeCount = current.drawdown_trade_count;
    if (params.drawdown_trade_count !== undefined) {
      const parsed = Number(params.drawdown_trade_count);
      if (!Number.isInteger(parsed) || parsed < MIN_TRADE_COUNT || parsed > MAX_TRADE_COUNT) {
        const err: any = new Error(
          `Trade Count in Drawdown must be a whole number between ${MIN_TRADE_COUNT} and ${MAX_TRADE_COUNT}.`
        );
        err.statusCode = 400;
        throw err;
      }
      nextTradeCount = parsed;
    }

    let nextLotSize = current.drawdown_lot_size;
    if (params.drawdown_lot_size !== undefined) {
      const parsed = Number(params.drawdown_lot_size);
      if (!Number.isInteger(parsed) || parsed < MIN_LOT_SIZE || parsed > MAX_LOT_SIZE) {
        const err: any = new Error(
          `Lot Size in Drawdown must be a whole number between ${MIN_LOT_SIZE} and ${MAX_LOT_SIZE}.`
        );
        err.statusCode = 400;
        throw err;
      }
      nextLotSize = parsed;
    }

    const nowIso = new Date().toISOString();
    const actor = String(params.actorEmail || 'admin').trim().slice(0, 120) || 'admin';
    const db = getDb();

    db.prepare(
      `UPDATE Drawdown_Trade_Settings
       SET is_enabled = ?,
           drawdown_trade_count = ?,
           drawdown_lot_size = ?,
           updated_by = ?,
           updated_at = ?
       WHERE id = 'global'`
    ).run(nextEnabled ? 1 : 0, nextTradeCount, nextLotSize, actor, nowIso);

    return this.getSettings();
  }

  /**
   * Determines whether a subscriber (or the overall trading session) is currently in a drawdown period.
   * A drawdown period is active when:
   * - Current net P&L is negative (< 0), OR
   * - Current net P&L has pulled back below the intraday peak P&L (peak > 0 and current < peak).
   */
  public detectDrawdownFromDatabase(
    subscriberId?: string | null,
    tradeDate?: string | null
  ): boolean {
    const db = getDb();
    const dateStr = String(tradeDate || '').trim() || getCurrentIstDateStr();

    try {
      if (subscriberId) {
        const sess = db
          .prepare(
            `SELECT realized_net_pnl, trailing_peak_net_pnl
             FROM Daily_Trading_Sessions
             WHERE subscriber_id = ? AND trade_date = ?
             ORDER BY updated_at DESC LIMIT 1`
          )
          .get(subscriberId, dateStr) as
          | { realized_net_pnl?: number; trailing_peak_net_pnl?: number | null }
          | undefined;
        if (sess) {
          const netPnl = Number(sess.realized_net_pnl || 0);
          const peak =
            sess.trailing_peak_net_pnl !== null && sess.trailing_peak_net_pnl !== undefined
              ? Number(sess.trailing_peak_net_pnl)
              : 0;
          if (netPnl < 0 || (peak > 0 && netPnl < peak)) {
            return true;
          }
        }
      } else {
        const agg = db
          .prepare(
            `SELECT COALESCE(SUM(realized_net_pnl), 0) AS total_pnl,
                    COALESCE(MAX(trailing_peak_net_pnl), 0) AS max_peak
             FROM Daily_Trading_Sessions
             WHERE trade_date = ?`
          )
          .get(dateStr) as { total_pnl?: number; max_peak?: number } | undefined;
        if (agg) {
          const totalPnl = Number(agg.total_pnl || 0);
          const maxPeak = Number(agg.max_peak || 0);
          if (totalPnl < 0 || (maxPeak > 0 && totalPnl < maxPeak)) {
            return true;
          }
        }
      }
    } catch {
      // Non-fatal if Daily_Trading_Sessions table is not yet initialized
    }

    return false;
  }

  /**
   * Evaluates whether Drawdown Trade Settings currently restrict execution for this session.
   * When enabled and the system/account is in a drawdown period:
   * - Restricts execution to `drawdown_trade_count` maximum trades.
   * - Enforces fixed `drawdown_lot_size` lots across both Paper Trading and Live Trading modes.
   */
  public evaluateDrawdownEnforcement(
    context: DrawdownEnforcementContext = {}
  ): DrawdownEnforcementResult {
    const settings = this.getSettings();
    const tradesTaken = Math.max(0, Math.floor(Number(context.tradesTakenToday ?? 0) || 0));

    if (!settings.is_enabled) {
      return {
        isEnabled: false,
        inDrawdown: false,
        active: false,
        maxTradesAllowed: null,
        enforcedLots: null,
        tradesTaken,
        remainingDrawdownTrades: null,
        blocked: false,
        blockReason: null,
      };
    }

    let inDrawdown = false;
    if (typeof context.inDrawdown === 'boolean') {
      inDrawdown = context.inDrawdown;
    } else {
      const hasExplicitPnl =
        typeof context.currentNetPnl === 'number' && Number.isFinite(context.currentNetPnl);
      if (hasExplicitPnl) {
        const pnl = Number(context.currentNetPnl);
        const peak =
          typeof context.peakNetPnl === 'number' && Number.isFinite(context.peakNetPnl)
            ? Number(context.peakNetPnl)
            : 0;
        inDrawdown = pnl < 0 || (peak > 0 && pnl < peak);
      } else {
        inDrawdown = this.detectDrawdownFromDatabase(context.subscriberId, context.tradeDate);
      }
    }

    if (!inDrawdown) {
      return {
        isEnabled: true,
        inDrawdown: false,
        active: false,
        maxTradesAllowed: null,
        enforcedLots: null,
        tradesTaken,
        remainingDrawdownTrades: null,
        blocked: false,
        blockReason: null,
      };
    }

    const maxTradesAllowed = settings.drawdown_trade_count;
    const enforcedLots = settings.drawdown_lot_size;
    const remainingDrawdownTrades = Math.max(0, maxTradesAllowed - tradesTaken);
    const blocked = tradesTaken >= maxTradesAllowed;
    const blockReason = blocked
      ? `Drawdown Trade Settings limit reached: maximum ${maxTradesAllowed} trade${maxTradesAllowed === 1 ? '' : 's'} allowed during drawdown periods (fixed ${enforcedLots} lot${enforcedLots === 1 ? '' : 's'}).`
      : null;

    return {
      isEnabled: true,
      inDrawdown: true,
      active: true,
      maxTradesAllowed,
      enforcedLots,
      tradesTaken,
      remainingDrawdownTrades,
      blocked,
      blockReason,
    };
  }

  /**
   * Convenience helper returning enforced fixed lot size ONLY when Drawdown Trade Settings
   * are enabled and the account/session is in a drawdown period; otherwise returns null.
   */
  public getEnforcedLotsIfInDrawdown(context: DrawdownEnforcementContext = {}): number | null {
    const result = this.evaluateDrawdownEnforcement(context);
    return result.active ? result.enforcedLots : null;
  }
}

export const drawdownTradeSettingsService = new DrawdownTradeSettingsService();
