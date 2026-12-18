import type { StrategyModuleKey, StrategyModulesConfig } from '../src/types/scanner';

export const DEFAULT_STRATEGY_MODULES: StrategyModulesConfig = {
  precision_rules_engine: true,
  qualified_stocks_options: true,
  directional_momentum: true,
  high_vol_options_trail_sl: true,
  sensex_options_scalping: true,
};

export const STRATEGY_MODULE_LABELS: Record<StrategyModuleKey, string> = {
  precision_rules_engine: 'Precision Rules Engine',
  qualified_stocks_options: 'Qualified Stocks / Options',
  directional_momentum: 'Directional Momentum',
  high_vol_options_trail_sl: 'High Vol Options & Trail SL',
  sensex_options_scalping: 'SENSEX Options (BSE) Scalping',
};

let activeStrategyModules: StrategyModulesConfig = { ...DEFAULT_STRATEGY_MODULES };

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

export function setStrategyModulesState(modules: StrategyModulesConfig): void {
  activeStrategyModules = sanitizeStrategyModules(modules, activeStrategyModules);
}

export function getStrategyModulesState(): StrategyModulesConfig {
  return { ...activeStrategyModules };
}

export function isStrategyModuleEnabled(moduleKey: StrategyModuleKey): boolean {
  return activeStrategyModules[moduleKey] === true;
}

export function assertStrategyModuleEnabled(moduleKey: StrategyModuleKey): void {
  if (!isStrategyModuleEnabled(moduleKey)) {
    const label = STRATEGY_MODULE_LABELS[moduleKey] || moduleKey;
    const err: any = new Error(
      `${label} is currently turned OFF in Settings Console. Enable this module in Settings Console before placing orders.`
    );
    err.statusCode = 403;
    err.errorCode = 'STRATEGY_MODULE_DISABLED';
    throw err;
  }
}
