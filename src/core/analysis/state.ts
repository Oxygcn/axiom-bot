// Анализ состояния монеты в реальном времени: по снимкам цены, сделок, холдеров, доли дева.
// Итог — health 0..100: насколько монета «живая» прямо сейчас. Используется для решений по удержанию,
// фиксации прибыли и докупкам. 50 — нейтрально, 70+ — сильный приток покупателей, <30 — монету сливают.
import { config } from '../../infra/config.ts';
import type { Token } from '../types.ts';

type Snap = { at: number; price: number; buys: number; sells: number; holders: number; devPct: number; top10: number; volume: number };
/** Жизнь монеты с момента, когда бот её впервые увидел (нужно для ранних входов и откатов) */
export type CoinLife = {
  firstAt: number; firstPrice: number; ageAtFirst: number; // ageAtFirst — возраст по Axiom в момент первого появления
  peak: number; peakAt: number; holdersAtPeak: number;      // максимум цены за всё время наблюдения
  lowAfterPeak: number; lowAt: number;                      // минимум после максимума (для входа на откате)
};
/** Изменения за последние sec секунд */
export type Win = { sec: number; buys: number; sells: number; tx: number; flow?: number; holders: number; volume: number;
  slope: number; hi: number; lo: number; devDrop: number; txPerMin: number };
export type CoinState = {
  health: number;
  flow?: number;          // доля покупок за короткое окно (≈60с)
  flowLong?: number;      // за длинное окно (≈5м)
  slopeShort: number;     // изменение цены за короткое окно, доля (0.1 = +10%)
  slopeLong: number;
  holdersGrowth: number;  // рост холдеров за длинное окно, доля
  txPerMin: number;       // активность сейчас
  accel: number;          // активность сейчас / активность в среднем за длинное окно (>1 — разгоняется)
  devDump: boolean;       // доля дева заметно упала за длинное окно
  newHigh: boolean;       // цена у локального максимума за длинное окно
  flowFast?: number;      // доля покупок за быстрое окно (analysis.fastSec, ≈20с)
  slopeFast: number;      // изменение цены за быстрое окно
  samples: number;
};
const clamp = (x: number, a = 0, b = 1) => Math.max(a, Math.min(b, x));

export class StateAnalyzer {
  private snaps = new Map<string, Snap[]>();
  private lives = new Map<string, CoinLife>();
  private cfg = () => config.analysis ?? {};

  observe(t: Token, now = Date.now()) {
    if (!t.priceUsd) return;
    const a = this.snaps.get(t.mint) ?? [];
    const last = a[a.length - 1];
    const s: Snap = { at: now, price: t.priceUsd, buys: t.buys || 0, sells: t.sells || 0, holders: t.holders || 0, devPct: t.devPct || 0, top10: t.top10Pct || 0, volume: t.volume || 0 };
    let L = this.lives.get(t.mint);
    if (!L) { L = { firstAt: now, firstPrice: t.priceUsd, ageAtFirst: t.ageSec || 0, peak: t.priceUsd, peakAt: now, holdersAtPeak: s.holders, lowAfterPeak: t.priceUsd, lowAt: now }; this.lives.set(t.mint, L); }
    else if (t.priceUsd > L.peak) { L.peak = t.priceUsd; L.peakAt = now; L.holdersAtPeak = s.holders; L.lowAfterPeak = t.priceUsd; L.lowAt = now; }
    else if (t.priceUsd < L.lowAfterPeak) { L.lowAfterPeak = t.priceUsd; L.lowAt = now; }
    // не чаще 1 снимка в секунду: в пределах одной секунды обновляем последний снимок.
    // (Раньше сравнивали с временем последнего снимка — при апдейтах чаще 1/с он «уезжал» вперёд и история не копилась)
    if (last && Math.floor(now / 1000) === Math.floor(last.at / 1000)) a[a.length - 1] = s; else a.push(s);
    const keep = (this.cfg().longSec ?? 300) * 1000 * 1.2;
    while (a.length > 2 && now - a[0].at > keep) a.shift();
    this.snaps.set(t.mint, a);
  }

  forget(mint: string) { this.snaps.delete(mint); this.lives.delete(mint); }
  life(mint: string) { return this.lives.get(mint); }

  /** Что изменилось за последние sec секунд (по снимкам не чаще 1/с) */
  window(mint: string, sec: number, now = Date.now()): Win | null {
    const a = this.snaps.get(mint); if (!a || a.length < 2) return null;
    const cur = a[a.length - 1], from = this.since(a, sec * 1000, now);
    if (from === cur) return null;
    const buys = Math.max(0, cur.buys - from.buys), sells = Math.max(0, cur.sells - from.sells), tx = buys + sells;
    const inWin = a.filter(s => now - s.at <= sec * 1000 || s === from);
    const dtMin = Math.max(1 / 60, (cur.at - from.at) / 60000);
    return { sec: (cur.at - from.at) / 1000, buys, sells, tx, flow: tx >= 3 ? buys / tx : undefined,
      holders: cur.holders - from.holders, volume: Math.max(0, cur.volume - from.volume),
      slope: from.price ? cur.price / from.price - 1 : 0,
      hi: Math.max(...inWin.map(s => s.price)), lo: Math.min(...inWin.map(s => s.price)),
      devDrop: from.devPct >= 0.5 ? 1 - cur.devPct / from.devPct : 0, txPerMin: tx / dtMin };
  }

  private since(a: Snap[], ms: number, now: number) { let i = a.length - 1; while (i > 0 && now - a[i - 1].at <= ms) i--; return a[i]; }

  state(mint: string, now = Date.now()): CoinState | null {
    const a = this.snaps.get(mint); if (!a || a.length < 2) return null;
    const c = this.cfg(), shortMs = (c.shortSec ?? 60) * 1000, longMs = (c.longSec ?? 300) * 1000;
    const cur = a[a.length - 1], sh = this.since(a, shortMs, now), lg = this.since(a, longMs, now);
    const ratio = (from: Snap) => { const db = cur.buys - from.buys, ds = cur.sells - from.sells; return db + ds >= 5 && db >= 0 && ds >= 0 ? db / (db + ds) : undefined; };
    const flow = ratio(sh), flowLong = ratio(lg);
    const slopeShort = sh.price ? cur.price / sh.price - 1 : 0, slopeLong = lg.price ? cur.price / lg.price - 1 : 0;
    const holdersGrowth = lg.holders ? cur.holders / lg.holders - 1 : 0;
    const txShort = (cur.buys + cur.sells - sh.buys - sh.sells) / Math.max(1 / 60, (cur.at - sh.at) / 60000);
    const txLong = (cur.buys + cur.sells - lg.buys - lg.sells) / Math.max(1 / 60, (cur.at - lg.at) / 60000);
    const accel = txLong > 0 ? txShort / txLong : 1;
    const devDump = lg.devPct >= 1 && cur.devPct < lg.devPct * 0.5;
    const hi = Math.max(...a.filter(s => now - s.at <= longMs).map(s => s.price));
    const newHigh = cur.price >= hi * 0.97;
    // health: взвешенная сумма, каждая часть 0..1
    const h = 0.35 * clamp(((flow ?? flowLong ?? 0.5) - 0.35) / 0.4)   // 35% покупок → 0, 75% → 1
      + 0.20 * clamp(0.5 + slopeShort * 2.5)                            // −20% → 0, +20% → 1
      + 0.20 * clamp(0.5 + holdersGrowth * 5)                           // −10% → 0, +10% → 1
      + 0.15 * clamp(accel / 2)                                         // активность растёт
      + 0.10 * (devDump ? 0 : 1);
    const fw = this.window(mint, c.fastSec ?? 20, now);
    return { health: Math.round(h * 100), flowFast: fw?.flow, slopeFast: fw?.slope ?? 0, flow, flowLong, slopeShort, slopeLong, holdersGrowth, txPerMin: Math.round(txShort), accel: +accel.toFixed(2), devDump, newHigh, samples: a.length };
  }
}
