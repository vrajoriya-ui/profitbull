import type {
  ActiveRuleSetMode,
  RuleSetsConfig,
  StrategyModuleKey,
  StrategyModulesConfig,
} from '../src/types/scanner';

export const DEFAULT_STRATEGY_MODULES: StrategyModulesConfig = {
  precision_rules_engine: true,
  qualified_stocks_options: true,
  directional_momentum: true,
  high_vol_options_trail_sl: true,
  sensex_options_scalping: true,
};

export const DEFAULT_RULE_SETS: RuleSetsConfig = {
  old_rules_enabled: true,
  new_rules_enabled: true,
  active_rule_set: 'BOTH',
  new_rules_items: {
    fo_price_action_confluence: true,
  },
};

export const STRATEGY_MODULE_LABELS: Record<StrategyModuleKey, string> = {
  precision_rules_engine: 'Precision Rules Engine',
  qualified_stocks_options: 'Qualified Stocks / Options',
  directional_momentum: 'Directional Momentum',
  high_vol_options_trail_sl: 'High Vol Options & Trail SL',
  sensex_options_scalping: 'SENSEX Options (BSE) Scalping',
};

let activeStrategyModules: StrategyModulesConfig = { ...DEFAULT_STRATEGY_MODULES };
let activeRuleSets: RuleSetsConfig = {
  ...DEFAULT_RULE_SETS,
  new_rules_items: { ...DEFAULT_RULE_SETS.new_rules_items },
};

export function sanitizeStrategyModules(
  input?: Partial<StrategyModulesConfig> | null,
  fallback: StrategyModulesConfig = DEFAULT_STRATEGY_MODULES
): StrategyModulesConfig {
  const src = input && typeof input === 'object' ? input : {};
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

export function deriveActiveRuleSetMode(
  oldEnabled: boolean,
  newEnabled: boolean
): ActiveRuleSetMode {
  if (oldEnabled && newEnabled) return 'BOTH';
  if (oldEnabled) return 'OLD_RULES';
  if (newEnabled) return 'NEW_RULES';
  return 'NONE';
}

export function sanitizeRuleSets(
  input?: Partial<RuleSetsConfig> | null,
  fallback: RuleSetsConfig = DEFAULT_RULE_SETS
): RuleSetsConfig {
  const src = input && typeof input === 'object' ? input : {};
  const oldEnabled =
    typeof src.old_rules_enabled === 'boolean'
      ? src.old_rules_enabled
      : fallback.old_rules_enabled;
  const newEnabled =
    typeof src.new_rules_enabled === 'boolean'
      ? src.new_rules_enabled
      : fallback.new_rules_enabled;
  const itemsSrc: Partial<RuleSetsConfig['new_rules_items']> =
    src.new_rules_items && typeof src.new_rules_items === 'object'
      ? src.new_rules_items
      : {};
  const foConfluence =
    typeof itemsSrc.fo_price_action_confluence === 'boolean'
      ? itemsSrc.fo_price_action_confluence
      : fallback.new_rules_items.fo_price_action_confluence;
  return {
    old_rules_enabled: oldEnabled,
    new_rules_enabled: newEnabled,
    active_rule_set: deriveActiveRuleSetMode(oldEnabled, newEnabled),
    new_rules_items: {
      fo_price_action_confluence: foConfluence,
    },
  };
}

export function setStrategyModulesState(modules: StrategyModulesConfig): void {
  activeStrategyModules = sanitizeStrategyModules(modules, activeStrategyModules);
}

export function setRuleSetsState(ruleSets: RuleSetsConfig): void {
  activeRuleSets = sanitizeRuleSets(ruleSets, activeRuleSets);
}

export function getStrategyModulesState(): StrategyModulesConfig {
  return { ...activeStrategyModules };
}

export function getRuleSetsState(): RuleSetsConfig {
  return {
    ...activeRuleSets,
    new_rules_items: { ...activeRuleSets.new_rules_items },
  };
}

export function isStrategyModuleEnabled(moduleKey: StrategyModuleKey): boolean {
  return activeRuleSets.old_rules_enabled === true && activeStrategyModules[moduleKey] === true;
}

export function assertStrategyModuleEnabled(moduleKey: StrategyModuleKey): void {
  if (!activeRuleSets.old_rules_enabled) {
    const err: any = new Error(
      'Existing / Old Rules are currently turned OFF in Settings → Trading Rules Control. Enable Old Rules before placing orders from this module.'
    );
    err.statusCode = 403;
    err.errorCode = 'OLD_RULES_DISABLED';
    throw err;
  }
  if (!isStrategyModuleEnabled(moduleKey)) {
    const label = STRATEGY_MODULE_LABELS[moduleKey] || moduleKey;
    const err: any = new Error(
      `${label} is currently turned OFF in Settings → Trading Rules Control. Enable this module before placing orders.`
    );
    err.statusCode = 403;
    err.errorCode = 'STRATEGY_MODULE_DISABLED';
    throw err;
  }
}
