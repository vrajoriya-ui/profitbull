// ============================================================================
// SERVER-SIDE STORE FOR CENTRALIZED ADMIN STRATEGY CONTROL PANEL
// Mirrors the dedicated Firestore document `admin_config/trading_strategy`
// in memory for low-latency trading engine hydration without modifying any
// existing engine, auth, or broker execution hooks.
// ============================================================================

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

  public getStrategy(): AdminTradingStrategyDocument {
    return {
      ...this.current,
      admin_inputs: { ...this.current.admin_inputs },
      auto_computed: { ...this.current.auto_computed },
    };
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

    return this.getStrategy();
  }
}

export const adminTradingStrategyStore = new AdminTradingStrategyStore();
