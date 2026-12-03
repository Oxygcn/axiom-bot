import { config } from '../../infra/config.ts';
import { evaluate as momentumEval } from '../strategy.ts';
import { devStrategy } from './dev.ts';
import { narrativeStrategy } from './narrative.ts';
import { earlyStrategy } from './early.ts';
import type { Strategy, StrategyCfg, StrategyName } from './types.ts';
export type { Strategy, StrategyCfg, StrategyCtx, StrategyName } from './types.ts';

// Старая стратегия (скоринг по давлению покупок / холдерам / объёму) — настройки в config.strategy
export const momentumStrategy: Strategy = {
  name: 'momentum',
  cfg: () => config.strategy,
  evaluate: (t) => { const s = momentumEval(t); return s && { ...s, strategy: 'momentum' }; },
};
export const strategies: Strategy[] = [earlyStrategy, devStrategy, narrativeStrategy, momentumStrategy];
export const cfgOf = (name: StrategyName | undefined): StrategyCfg => (strategies.find(s => s.name === (name ?? 'momentum')) ?? momentumStrategy).cfg();
