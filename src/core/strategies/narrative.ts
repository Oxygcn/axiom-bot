// Стратегия нарративов: покупаем лидера темы, когда вокруг неё начинают массово запускать копии.
// Ручные темы (config.narratives.manual — то, что ты видишь в X/новостях) получают бонус и не требуют копий.
import { config } from '../../infra/config.ts';
import { buyRatio, clamp, type Strategy } from './types.ts';

export const narrativeStrategy: Strategy = {
  name: 'narrative',
  cfg: () => config.strategies?.narrative ?? { enabled: false, minScore: 101 },
  evaluate(t, ctx) {
    const cfg = this.cfg();
    const m = ctx.narratives.match(t, ctx.now); if (!m) return null;
    const auto = m.launches >= (cfg.minLaunches ?? 3) && m.runners >= (cfg.minRunners ?? 1);
    if (!auto && !m.manual) return null;
    if (m.launches > (cfg.maxLaunches ?? 40)) return null;  // тема перегрета — поздно
    if (m.rank > (cfg.maxRank ?? 2)) return null;            // берём только лидеров, копии в основном умирают
    const br = buyRatio(t);
    if (br < (cfg.minBuyRatio ?? 0.55)) return null;
    const sc = clamp(m.runners / 3) * 25
      + clamp((m.launches - 1) / 8) * 15
      + clamp(m.recent / Math.max(1, m.launches)) * 10       // тема разгоняется прямо сейчас
      + (m.rank === 1 ? 20 : m.rank === 2 ? 12 : 5)
      + (m.firstMint === t.mint ? 5 : 0)                      // оригинал
      + (m.manual ? 15 : 0)
      + clamp((br - 0.5) / 0.3) * 15;
    const score = Math.round(Math.min(100, sc));
    if (score < cfg.minScore) return null;
    const reasons = [`narr "${m.word}"${m.manual ? ' (ручн.)' : ''}`, `launches ${m.launches} (+${m.recent})`, `runners ${m.runners}`, `rank ${m.rank}`, `buy ${(br * 100).toFixed(0)}%`];
    return { mint: t.mint, symbol: t.symbol, score, reasons, price: t.priceUsd, at: ctx.now, strategy: 'narrative', meta: { narrative: m } };
  },
};
