import type { ManualTradeLimitsConfig } from '../src/types/scanner.js';
import { getDb } from './db.js';
import { foTradingEngine } from './foTradingEngine.js';
import { sensexOptionsEngine } from './sensexOptionsEngine.js';
import { highVolumeOptionsEngine } from './highVolumeOptionsEngine.js';
import { directionalMomentumEngine } from './directionalMomentumEngine.js';
import { algoEngine } from './algoEngine.js';
import { subscriptionService } from './subscriptionService.js';
import { adminTradingStrategyStore } from './adminTradingStrategyStore.js';

interface ManualTradeLimitsRow {
  id: string;
  daily_trade_limit: number;
  trade_quantity_lots: number;
  apply_to_all_rules: number;
  updated_by: string;
  updated_at: string;
}

class ManualTradeLimitsService {
  private schemaReady = false;

  private ensureSchema(): void {
    if (this.schemaReady) return;
    const db = getDb();
    db.exec(`
      CREATE TABLE IF NOT EXISTS Manual_Trade_Limits (
        id TEXT PRIMARY KEY,
        daily_trade_limit INTEGER NOT NULL,
        trade_quantity_lots INTEGER NOT NULL,
        apply_to_all_rules INTEGER NOT NULL DEFAULT 1,
        updated_by TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);

    const existing = db
      .prepare(`SELECT * FROM Manual_Trade_Limits WHERE id = 'global'`)
      .get() as ManualTradeLimitsRow | undefined;

    if (!existing) {
      const foCfg = foTradingEngine.getStrategyConfig('global');
      const initialLimit = Math.max(1, Math.min(100, Math.floor(foCfg.maxNormalTrades || 2)));
      const initialLots = Math.max(1, Math.min(50, Math.floor(foCfg.fixedLots || 1)));
      const nowIso = new Date().toISOString();
      db.prepare(
        `INSERT INTO Manual_Trade_Limits
         (id, daily_trade_limit, trade_quantity_lots, apply_to_all_rules, updated_by, updated_at)
         VALUES ('global', ?, ?, 1, 'SYSTEM_INIT', ?)`
      ).run(initialLimit, initialLots, nowIso);
    }

    this.schemaReady = true;
  }

  private readRow(): ManualTradeLimitsRow {
    this.ensureSchema();
    const db = getDb();
    const row = db
      .prepare(`SELECT * FROM Manual_Trade_Limits WHERE id = 'global'`)
      .get() as unknown as ManualTradeLimitsRow;
    return row;
  }

  public getLimits(): ManualTradeLimitsConfig {
    const row = this.readRow();
    const foCfg = foTradingEngine.getStrategyConfig('global');
    const sensexCfg = sensexOptionsEngine.getConfig();
    const hvCfg = highVolumeOptionsEngine.getConfig();
    const dirCfg = directionalMomentumEngine.getConfig();
    const algoLimits = algoEngine.getManualTradeLimits();

    const targetCalculatedLots = adminTradingStrategyStore.getCalculatedLots();
    return {
      dailyTradeLimit: row.daily_trade_limit,
      tradeQuantityLots: targetCalculatedLots,
      applyToAllRules: row.apply_to_all_rules === 1,
      updatedBy: row.updated_by,
      updatedAt: row.updated_at,
      syncedEngines: {
        foStrategyMaxNormalTrades: foCfg.maxNormalTrades,
        foStrategyFixedLots: targetCalculatedLots,
        sensexMaxDailyTrades: sensexCfg.maxDailyTrades,
        sensexLotQuantity: targetCalculatedLots,
        highVolumeMaxDailyTrades: hvCfg.maxDailyTrades,
        highVolumeDefaultLots: targetCalculatedLots,
        directionalMaxDailyTrades: dirCfg.maxDailyTrades,
        directionalDefaultLots: targetCalculatedLots,
        algoDailyTradeLimit: algoLimits.dailyTradeLimit,
        algoConfiguredLots: targetCalculatedLots,
      },
    };
  }

  /**
   * Synchronizes the persisted manual Daily Trade Limit and Trade Quantity (lots)
   * across ALL trading engines & auto-trading services.
   */
  public syncAllEngines(actorEmail = 'SYSTEM_BOOT'): ManualTradeLimitsConfig {
    const row = this.readRow();
    const safeLimit = Math.max(1, Math.min(100, Math.floor(row.daily_trade_limit)));
    // Trade lots always come strictly from Target & Respective Lots Calculation
    const safeLots = adminTradingStrategyStore.getCalculatedLots();

    // 1. F&O Options & Stock F&O Strategy Engine (+ today's active Daily_Trading_Sessions)
    foTradingEngine.applyManualTradeLimits({
      dailyTradeLimit: safeLimit,
      tradeQuantityLots: safeLots,
      actorEmail,
    });

    // 2. BSE SENSEX Options Engine
    sensexOptionsEngine.updateConfig(
      {
        maxDailyTrades: safeLimit,
        lotQuantity: safeLots,
      },
      actorEmail
    );

    // 3. High Volume + OI Options Engine
    highVolumeOptionsEngine.updateConfig(
      {
        maxDailyTrades: safeLimit,
        defaultLots: safeLots,
      },
      actorEmail
    );

    // 4. Directional Momentum Engine
    directionalMomentumEngine.updateConfig(
      {
        maxDailyTrades: safeLimit,
        defaultLots: safeLots,
      },
      actorEmail
    );

    // 5. Autonomous Stock Breakout Algo Engine
    algoEngine.applyManualTradeLimits({
      dailyTradeLimit: safeLimit,
      tradeQuantityLots: safeLots,
    });

    return this.getLimits();
  }

  /**
   * Admin-only manual update of Daily Trade Limit and Trade Quantity (lots).
   * Persists permanently in SQLite and immediately propagates to all trading rules & auto-trading.
   */
  public updateLimits(params: {
    dailyTradeLimit: number;
    tradeQuantityLots: number;
    actorEmail: string;
    ipAddress?: string;
  }): ManualTradeLimitsConfig {
    this.ensureSchema();
    const rawLimit = Number(params.dailyTradeLimit);
    // Trade quantity lots are strictly governed by Target & Respective Lots Calculation
    const targetLots = adminTradingStrategyStore.getCalculatedLots();

    if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 100) {
      const err: any = new Error('Daily trade limit must be a whole number between 1 and 100.');
      err.statusCode = 400;
      throw err;
    }

    const previous = this.readRow();
    const nowIso = new Date().toISOString();
    const cleanActor = String(params.actorEmail || 'admin').trim().slice(0, 120);

    const db = getDb();
    db.prepare(
      `INSERT INTO Manual_Trade_Limits
       (id, daily_trade_limit, trade_quantity_lots, apply_to_all_rules, updated_by, updated_at)
       VALUES ('global', ?, ?, 1, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         daily_trade_limit = excluded.daily_trade_limit,
         trade_quantity_lots = excluded.trade_quantity_lots,
         apply_to_all_rules = 1,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at`
    ).run(rawLimit, targetLots, cleanActor, nowIso);

    const synced = this.syncAllEngines(cleanActor);

    try {
      subscriptionService.logAudit({
        actorEmail: cleanActor,
        actorRole: 'ADMIN',
        action: 'MANUAL_TRADE_LIMITS_UPDATED',
        targetEmail: null,
        entityType: 'Manual_Trade_Limits',
        entityId: 'global',
        details: {
          previousDailyTradeLimit: previous.daily_trade_limit,
          newDailyTradeLimit: rawLimit,
          previousTradeQuantityLots: previous.trade_quantity_lots,
          newTradeQuantityLots: targetLots,
          syncedEngines: synced.syncedEngines,
        },
        ipAddress: params.ipAddress,
      });
    } catch {
      // Non-fatal audit fallback
    }

    return synced;
  }
}

export const manualTradeLimitsService = new ManualTradeLimitsService();
