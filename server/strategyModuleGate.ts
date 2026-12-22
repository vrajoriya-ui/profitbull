import type {
  ActiveRuleSetMode,
  RuleSetsConfig,
  StrategyModuleKey,
  StrategyModulesConfig,
} from '../src/types/scanner';

// ============================================================================
// DECOUPLED INDEPENDENT TRADING RULES GATE (SINGLE SOURCE OF TRUTH)
// ============================================================================
// Every existing rule and every new rule evaluates strictly by its OWN
// independent ON/OFF switch. Turning any rule OFF cleanly bypasses that rule
// without blocking, gating, or chaining any other rule.
// ============================================================================

export type NewRuleKey =
  | 'fo_price_action_confluence'
  | 'first_5m_orb'
  | 'tradingview_jay_ganesh_v3';

export const DEFAULT_STRATEGY_MODULES: StrategyModulesConfig = {
  precision_rules_engine: true,
  qualified_stocks_options: true,
  directional_momentum: true,
  high_vol_options_trail_sl: true,
  sensex_options_scalping: true,
};

export const DEFAULT_NEW_RULES_ITEMS: Required<RuleSetsConfig['new_rules_items']> = {
  fo_price_action_confluence: true,
  first_5m_orb: true,
  tradingview_jay_ganesh_v3: false,
};

export const DEFAULT_RULE_SETS: RuleSetsConfig = {
  old_rules_enabled: true,
  new_rules_enabled: true,
  active_rule_set: 'BOTH',
  new_rules_items: { ...DEFAULT_NEW_RULES_ITEMS },
};

export const STRATEGY_MODULE_LABELS: Record<StrategyModuleKey, string> = {
  precision_rules_engine: 'Precision Rules Engine',
  qualified_stocks_options: 'Qualified Stocks / Options',
  directional_momentum: 'Directional Momentum',
  high_vol_options_trail_sl: 'High Vol Options & Trail SL',
  sensex_options_scalping: 'SENSEX Options (BSE)',
};

export const NEW_RULE_LABELS: Record<NewRuleKey, string> = {
  fo_price_action_confluence: 'F&O 3-Pillar Price Action, Volume & Momentum Confluence',
  first_5m_orb: '9:15–9:20 AM First 5-Min Candle Breakout',
  tradingview_jay_ganesh_v3: 'TradingView Webhook — Jay-Ganesh Multisignal V3 (BSE:SENSEX)',
};

let activeStrategyModules: StrategyModulesConfig = { ...DEFAULT_STRATEGY_MODULES };
let activeNewRules: Required<RuleSetsConfig['new_rules_items']> = { ...DEFAULT_NEW_RULES_ITEMS };
let activeRuleSets: RuleSetsConfig = {
  ...DEFAULT_RULE_SETS,
  new_rules_items: { ...DEFAULT_NEW_RULES_ITEMS },
};

export function deriveActiveRuleSetMode(
  oldEnabled: boolean,
  newEnabled: boolean
): ActiveRuleSetMode {
  if (oldEnabled && newEnabled) return 'BOTH';
  if (oldEnabled && !newEnabled) return 'OLD_RULES';
  if (!oldEnabled && newEnabled) return 'NEW_RULES';
  return 'NONE';
}

export function sanitizeStrategyModules(
  raw?: Partial<StrategyModulesConfig> | Record<string, unknown> | null,
  fallback: StrategyModulesConfig = DEFAULT_STRATEGY_MODULES
): StrategyModulesConfig {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    precision_rules_engine:
      typeof src.precision_rules_engine === 'boolean'
        ? src.precision_rules_engine
        : fallback.precision_rules_engine,
    qualified_stocks_options:
      typeof src.qualified_stocks_options === 'boolean'
        ? src.qualified_stocks_options
        : fallback.qualified_stocks_options,
    directional_momentum:
      typeof src.directional_momentum === 'boolean'
        ? src.directional_momentum
        : fallback.directional_momentum,
    high_vol_options_trail_sl:
      typeof src.high_vol_options_trail_sl === 'boolean'
        ? src.high_vol_options_trail_sl
        : fallback.high_vol_options_trail_sl,
    sensex_options_scalping:
      typeof src.sensex_options_scalping === 'boolean'
        ? src.sensex_options_scalping
        : fallback.sensex_options_scalping,
  };
}

export function sanitizeRuleSets(
  raw?: Partial<RuleSetsConfig> | Record<string, unknown> | null,
  fallback: RuleSetsConfig = DEFAULT_RULE_SETS,
  modulesSnapshot?: StrategyModulesConfig
): RuleSetsConfig {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const rawItems =
    src.new_rules_items && typeof src.new_rules_items === 'object'
      ? (src.new_rules_items as Record<string, unknown>)
      : {};

  const foPriceActionConfluence =
    typeof rawItems.fo_price_action_confluence === 'boolean'
      ? rawItems.fo_price_action_confluence
      : Boolean(fallback.new_rules_items?.fo_price_action_confluence ?? true);
  const first5mOrb =
    typeof rawItems.first_5m_orb === 'boolean'
      ? rawItems.first_5m_orb
      : Boolean(fallback.new_rules_items?.first_5m_orb ?? true);
  const tradingviewJayGaneshV3 =
    typeof rawItems.tradingview_jay_ganesh_v3 === 'boolean'
      ? rawItems.tradingview_jay_ganesh_v3
      : Boolean(fallback.new_rules_items?.tradingview_jay_ganesh_v3 ?? false);

  const anyNewEnabled =
    foPriceActionConfluence || first5mOrb || tradingviewJayGaneshV3;
  const anyOldEnabled = modulesSnapshot
    ? Object.values(modulesSnapshot).some(Boolean)
    : typeof src.old_rules_enabled === 'boolean'
    ? src.old_rules_enabled
    : fallback.old_rules_enabled;

  return {
    old_rules_enabled: anyOldEnabled,
    new_rules_enabled: anyNewEnabled,
    active_rule_set: deriveActiveRuleSetMode(anyOldEnabled, anyNewEnabled),
    new_rules_items: {
      fo_price_action_confluence: foPriceActionConfluence,
      first_5m_orb: first5mOrb,
      tradingview_jay_ganesh_v3: tradingviewJayGaneshV3,
    },
  };
}

export function setStrategyModulesState(next: StrategyModulesConfig): void {
  activeStrategyModules = sanitizeStrategyModules(next, activeStrategyModules);
  const anyOld = Object.values(activeStrategyModules).some(Boolean);
  const anyNew = Object.values(activeNewRules).some(Boolean);
  activeRuleSets = {
    ...activeRuleSets,
    old_rules_enabled: anyOld,
    new_rules_enabled: anyNew,
    active_rule_set: deriveActiveRuleSetMode(anyOld, anyNew),
  };
}

export function setRuleSetsState(next: RuleSetsConfig): void {
  const sanitized = sanitizeRuleSets(next, activeRuleSets, activeStrategyModules);
  activeNewRules = {
    fo_price_action_confluence: Boolean(sanitized.new_rules_items.fo_price_action_confluence),
    first_5m_orb: Boolean(sanitized.new_rules_items.first_5m_orb ?? true),
    tradingview_jay_ganesh_v3: Boolean(sanitized.new_rules_items.tradingview_jay_ganesh_v3 ?? false),
  };
  activeRuleSets = {
    ...sanitized,
    new_rules_items: { ...activeNewRules },
  };
}

export function setTradingViewJayGaneshRuleEnabled(enabled: boolean): void {
  activeNewRules = {
    ...activeNewRules,
    tradingview_jay_ganesh_v3: Boolean(enabled),
  };
  const anyOld = Object.values(activeStrategyModules).some(Boolean);
  const anyNew = Object.values(activeNewRules).some(Boolean);
  activeRuleSets = {
    old_rules_enabled: anyOld,
    new_rules_enabled: anyNew,
    active_rule_set: deriveActiveRuleSetMode(anyOld, anyNew),
    new_rules_items: { ...activeNewRules },
  };
}

export function getStrategyModulesState(): StrategyModulesConfig {
  return { ...activeStrategyModules };
}

export function getRuleSetsState(): RuleSetsConfig {
  return {
    ...activeRuleSets,
    new_rules_items: { ...activeNewRules },
  };
}

export function isOldRulesEnabled(): boolean {
  return Object.values(activeStrategyModules).some(Boolean);
}

export function isNewRulesEnabled(): boolean {
  return Object.values(activeNewRules).some(Boolean);
}

/**
 * Independent rule check: evaluates ONLY the requested existing rule's own toggle.
 * Never blocked or chained by any other rule or master switch.
 */
export function isStrategyModuleEnabled(moduleKey: StrategyModuleKey): boolean {
  return activeStrategyModules[moduleKey] === true;
}

/**
 * Independent rule check: evaluates ONLY the requested New Rule's own toggle.
 * Never blocked or chained by any other rule or master switch.
 */
export function isNewRuleEnabled(ruleKey: NewRuleKey): boolean {
  return activeNewRules[ruleKey] === true;
}

export function isFoPriceActionConfluenceEnabled(): boolean {
  return activeNewRules.fo_price_action_confluence === true;
}

export function isFirst5mOrbRuleEnabled(): boolean {
  return activeNewRules.first_5m_orb === true;
}

export function isTradingViewJayGaneshRuleEnabled(): boolean {
  return activeNewRules.tradingview_jay_ganesh_v3 === true;
}

export function assertStrategyModuleEnabled(moduleKey: StrategyModuleKey): void {
  if (!isStrategyModuleEnabled(moduleKey)) {
    throw new Error(
      `${STRATEGY_MODULE_LABELS[moduleKey]} is currently OFF in Settings → Trading Rules Control. Enable its independent toggle to run or execute this strategy.`
    );
  }
}

export function assertNewRuleEnabled(ruleKey: NewRuleKey): void {
  if (!isNewRuleEnabled(ruleKey)) {
    throw new Error(
      `${NEW_RULE_LABELS[ruleKey]} is currently OFF in Settings → Trading Rules Control. Enable its independent toggle to run or execute this rule.`
    );
  }
}
