// ============================================================================
// SERVER-SIDE SINGLE SOURCE OF TRUTH FOR TRADE LOTS & TARGET STRATEGY
// Mirrors Firestore `admin_config/trading_strategy` + durable SQLite backup
// so EVERY execution engine (Admin & all synced subscribers) strictly reads
// `auto_computed.calculated_lots` from Target & Respective Lots Calculation.
// ============================================================================

import { getDb } from './db';
import { getAdminFirestore } from './firebaseAdminFirestore';
import {
  AdminStrategyInputs,
  AdminTradingStrategyDocument,
  computeAutoStrategyParameters,
  DEFAULT_ADMIN_STRATEGY_INPUTS,
  sanitizeAdminStrategyInputs,
  validateAdminStrategyInputs,
} from '../src/types/adminTradingStrategy';

class AdminTradingStrategyStore {
  private current: AdminTradingStrategyDocument;
  private tableReady = false;

  constructor() {
    const defaults = sanitizeAdminStrategyInputs(DEFAULT_ADMIN_STRATEGY_INPUTS);
    this.current = {
      configKey: 'trading_strategy',
      admin_inputs: defaults,
      auto_computed: computeAutoStrategyParameters(defaults),
      updated_by: 'system',
      created_at: null,
      updated_at: null,
    };
  }

  private ensureTable(): void {
    if (this.tableReady) return;
    try {
      const db = getDb();
      db.exec(`
        CREATE TABLE IF NOT EXISTS Admin_Trading_Strategy_Config (
          id TEXT PRIMARY KEY,
          inputs_json TEXT NOT NULL,
          computed_json TEXT NOT NULL,
          updated_by TEXT NOT NULL DEFAULT 'system',
          created_at TEXT,
          updated_at TEXT NOT NULL
        );
      `);
      this.tableReady = true;

      const row = db
        .prepare(
          `SELECT inputs_json, updated_by, created_at, updated_at
             FROM Admin_Trading_Strategy_Config
            WHERE id = 'trading_strategy'
            LIMIT 1`
        )
        .get() as
        | {
            inputs_json: string;
            updated_by: string;
            created_at: string | null;
            updated_at: string;
          }
        | undefined;

      if (row?.inputs_json) {
        const parsed = JSON.parse(row.inputs_json) as Partial<AdminStrategyInputs>;
        const sanitized = sanitizeAdminStrategyInputs(parsed);
        this.current = {
          configKey: 'trading_strategy',
          admin_inputs: sanitized,
          auto_computed: computeAutoStrategyParameters(sanitized),
          updated_by: row.updated_by || 'Admin',
          created_at: row.created_at || row.updated_at,
          updated_at: row.updated_at,
        };
      }
    } catch {
      // Non-fatal during early boot; will retry on next call
    }
  }

  private persistToSqlite(doc: AdminTradingStrategyDocument): void {
    try {
      this.ensureTable();
      const db = getDb();
      const nowIso = doc.updated_at || new Date().toISOString();
      db.prepare(
        `INSERT INTO Admin_Trading_Strategy_Config (
           id, inputs_json, computed_json, updated_by, created_at, updated_at
         ) VALUES ('trading_strategy', ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           inputs_json = excluded.inputs_json,
           computed_json = excluded.computed_json,
           updated_by = excluded.updated_by,
           created_at = COALESCE(Admin_Trading_Strategy_Config.created_at, excluded.created_at),
           updated_at = excluded.updated_at`
      ).run(
        JSON.stringify(doc.admin_inputs),
        JSON.stringify(doc.auto_computed),
        doc.updated_by,
        doc.created_at || nowIso,
        nowIso
      );
    } catch {
      // Non-fatal
    }
  }

  /**
   * Attempts to hydrate `admin_config/trading_strategy` directly from Firestore
   * on server startup; gracefully preserves the SQLite mirror if Firestore IAM
   * is unavailable to the server process.
   */
  public async hydrateFromFirestore(): Promise<boolean> {
    this.ensureTable();
    try {
      const db = getAdminFirestore();
      const snap = await db.collection('admin_config').doc('trading_strategy').get();
      if (!snap.exists) return false;
      const data = snap.data() as Record<string, unknown> | undefined;
      if (!data || !data.admin_inputs || typeof data.admin_inputs !== 'object') {
        return false;
      }
      const sanitized = sanitizeAdminStrategyInputs(
        data.admin_inputs as Partial<AdminStrategyInputs>
      );
      const updatedAt =
        typeof (data.updated_at as any)?.toDate === 'function'
          ? (data.updated_at as any).toDate().toISOString()
          : typeof data.updated_at === 'string'
          ? data.updated_at
          : new Date().toISOString();
      const createdAt =
        typeof (data.created_at as any)?.toDate === 'function'
          ? (data.created_at as any).toDate().toISOString()
          : typeof data.created_at === 'string'
          ? data.created_at
          : updatedAt;

      this.current = {
        configKey: 'trading_strategy',
        admin_inputs: sanitized,
        auto_computed: computeAutoStrategyParameters(sanitized),
        updated_by: String(data.updated_by || 'Admin').slice(0, 160),
        created_at: createdAt,
        updated_at: updatedAt,
      };
      this.persistToSqlite(this.current);
      return true;
    } catch {
      return false;
    }
  }

  public getStrategy(): AdminTradingStrategyDocument {
    this.ensureTable();
    return {
      ...this.current,
      admin_inputs: { ...this.current.admin_inputs },
      auto_computed: { ...this.current.auto_computed },
    };
  }

  /**
   * SINGLE SOURCE OF TRUTH FOR TRADE LOTS ACROSS ALL ENGINES (Admin & Subscribers).
   * Strictly returns `auto_computed.calculated_lots` from Target & Respective Lots Calculation.
   */
  public getCalculatedLots(): number {
    this.ensureTable();
    const lots = Number(this.current.auto_computed?.calculated_lots);
    if (!Number.isFinite(lots) || lots < 1) return 1;
    return Math.max(1, Math.floor(lots));
  }

  /**
   * Validates inputs strictly on the server and recomputes `auto_computed`
   * deterministically (never trusts client-computed risk numbers).
   */
  public applyStrategy(
    rawInputs: Partial<AdminStrategyInputs>,
    actor: string,
    updatedAtIso?: string | null
  ): AdminTradingStrategyDocument {
    this.ensureTable();
    const validation = validateAdminStrategyInputs(rawInputs);
    if (!validation.valid) {
      const firstErr = Object.values(validation.errors)[0] || 'Invalid strategy parameters.';
      throw new Error(firstErr);
    }

    const sanitizedInputs = sanitizeAdminStrategyInputs(rawInputs);
    const autoComputed = computeAutoStrategyParameters(sanitizedInputs);
    const ts = updatedAtIso || new Date().toISOString();

    this.current = {
      configKey: 'trading_strategy',
      admin_inputs: sanitizedInputs,
      auto_computed: autoComputed,
      updated_by: String(actor || 'Admin').slice(0, 160),
      created_at: this.current.created_at || ts,
      updated_at: ts,
    };

    this.persistToSqlite(this.current);
    return this.getStrategy();
  }
}

export const adminTradingStrategyStore = new AdminTradingStrategyStore();
