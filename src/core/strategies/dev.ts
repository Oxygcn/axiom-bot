// Стратегия девов: ранний вход в новый токен дева, у которого уже были успешные запуски.
// Пример: дев запустил 5 токенов, 2 мигрировали → его новый токен покупаем в первые минуты, до толпы.
// Чёрный список / серийные рагеры отсекаются для ВСЕХ стратегий в engine (devs.banned).
import { config } from '../../infra/config.ts';
import { buyRatio, clamp, type Strategy } from './types.ts';

export const devStrategy: Strategy = {
  name: 'dev',
  cfg: () => config.strategies?.dev ?? { enabled: false, minScore: 101 },
  evaluate(t, ctx) {
    const cfg = this.cfg();
    const s = ctx.devs.stats(t.deployer, t.mint, ctx.now, t);
    if (!s || (s.cls !== 'good' && s.cls !== 'white')) return null;
    if ((cfg.maxEntryMcapSol ?? 0) > 0 && t.mcap > cfg.maxEntryMcapSol) return null; // уже улетел без нас
    const br = buyRatio(t);
    if ((t.buys + t.sells) >= 10 && br < (cfg.minBuyRatio ?? 0.5)) return null; // на старте все продают — не лезем
    const sc = (s.cls === 'white' ? 45 : 30)
      + clamp(s.rate / 0.6) * 25                 // доля успешных запусков
      + clamp(s.success / 3) * 15                // сколько всего успехов
      + clamp((br - 0.5) / 0.3) * 15             // давление покупок сейчас
      - clamp(s.rugs / Math.max(1, s.finished)) * 20; // штраф за сливы
    const score = Math.round(Math.max(0, Math.min(100, sc)));
    if (score < cfg.minScore) return null;
    const reasons = [`dev ${s.cls} ${s.success}/${s.finished}`, `rate ${(s.rate * 100).toFixed(0)}%`, `rugs ${s.rugs}`, `best ${s.bestMcap.toFixed(0)} SOL`, ...(s.medianPeakX ? [`обычно x${s.medianPeakX}`] : []), `buy ${(br * 100).toFixed(0)}%`];
    return { mint: t.mint, symbol: t.symbol, score, reasons, price: t.priceUsd, at: ctx.now, strategy: 'dev', meta: { dev: s } };
  },
};
