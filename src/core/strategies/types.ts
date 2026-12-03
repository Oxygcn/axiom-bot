import type { DevTracker } from '../intel/devs.ts';
import type { NarrativeTracker } from '../intel/narratives.ts';
import type { StateAnalyzer } from '../analysis/state.ts';
import type { Signal, Token } from '../types.ts';
export type StrategyName = 'momentum' | 'dev' | 'narrative' | 'early';
export type StrategyCfg = {
  enabled?: boolean; minScore: number; minScoreNew?: number; confirmSec?: number;
  positionPct?: number; maxOpen?: number;
  filters?: Record<string, unknown>;  // переопределение config.filters только для этой стратегии
  exits?: Record<string, unknown>;    // переопределение config.exits только для этой стратегии
  [k: string]: any;
};
export type StrategyCtx = { devs: DevTracker; narratives: NarrativeTracker; now: number; analyzer?: StateAnalyzer };
export interface Strategy { name: StrategyName; cfg: () => StrategyCfg; evaluate(t: Token, ctx: StrategyCtx): Signal | null }
export const clamp = (x: number) => Math.max(0, Math.min(1, x));
export const buyRatio = (t: Token) => { const tot = (t.buys || 0) + (t.sells || 0); return tot ? t.buys / tot : 0; };
