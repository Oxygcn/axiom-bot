import { config } from '../infra/config.ts';
import type { Signal, Token } from './types.ts';
const clamp = (x: number) => Math.max(0, Math.min(1, x));

/** Скоринг 0..100. Логика простая и прозрачная — тюним на бумажной торговле */
export function score(t: Token): { score: number; reasons: string[] } {
  const w = config.strategy.weights;
  const reasons: string[] = [];
  const total = t.buys + t.sells;
  const buyRatio = total ? t.buys / total : 0;
  const sBuy = clamp((buyRatio - 0.5) / 0.3);        // 50% → 0, 80% → 1
  const sHold = clamp(Math.log10(Math.max(1, t.holders)) / 3); // 1000 холдеров → 1
  const sVol = t.liquidity ? clamp(t.volume / t.liquidity / 3) : 0; // объём/ликвидность
  const sFresh = clamp(1 - t.ageSec / config.filters.maxAgeSec);
  const sMig = t.migrated ? 1 : 0;
  const s = sBuy * w.buyPressure + sHold * w.holders + sVol * w.volume + sFresh * w.freshness + sMig * w.migrated;
  reasons.push(`buy ${(buyRatio * 100).toFixed(0)}%`, `holders ${t.holders}`, `vol/liq ${(t.liquidity ? t.volume / t.liquidity : 0).toFixed(2)}`);
  if (t.migrated) reasons.push('migrated');
  return { score: Math.round(s), reasons };
}

export function evaluate(t: Token): Signal | null {
  if (config.strategy.enabled === false) return null;
  const { score: s, reasons } = score(t);
  // Немигрировавшие токены не получают бонус за миграцию (15 из 100), поэтому для них отдельный порог
  const min = t.migrated ? config.strategy.minScore : (config.strategy.minScoreNew ?? config.strategy.minScore);
  if (s < min) return null;
  return { mint: t.mint, symbol: t.symbol, score: s, reasons, price: t.priceUsd, at: Date.now() };
}
