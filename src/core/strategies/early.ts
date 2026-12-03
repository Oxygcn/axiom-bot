// Стратегия «ранний импульс» (early): ловим монету в первые минуты, пока импульс только начинается,
// а не когда он уже закончился. Смотрим не на накопленные цифры (всего холдеров/покупок — они растут
// у любой монеты и запаздывают), а на СКОРОСТЬ изменений за последние 20 и 60 секунд.
//
// Два входа:
//  • ignition — «зажигание»: монета только что появилась, почти не выросла от старта (≤ maxRunupX),
//    и прямо сейчас идёт волна покупок, приходят новые холдеры, объём реальный, цена растёт, но не вертикально.
//  • dip — первый откат: монета уже показала импульс (x1.8+ от старта), откатилась на 25–55%,
//    холдеры при этом НЕ ушли, и покупки вернулись (цена отскочила от минимума). Вход дешевле пика,
//    стоп — под локальным минимумом.
//
// Логика трейдера (v2, под исполнение через браузер с задержкой 3–10 с):
//  • Первые ~30 с — окно снайперов и бандлов: там цену двигают боты, а мы через UI опаздываем. Не входим.
//  • Покупаем «выживших»: монета пережила первый слив, холдеров уже 20+, давление покупок держится
//    не только 20 с, но и 60 с, сделки нормального размера (не микро-боты и не пара китов).
//  • Клоны тикера не берём: деньги в лидере, а не в 5-й копии ASSCOIN.
//  • Вертикальную свечу не покупаем: пока UI нажмёт Buy, она уже закончится.
// Все пороги — config.strategies.early. Подбирать по записям: npm run early-scan -- recordings/<папка>/ws.jsonl
import { config } from '../../infra/config.ts';
import { clamp, type Strategy } from './types.ts';
import type { Token } from '../types.ts';

const hasSocial = (t: Token) => !!(t.socials.twitter || t.socials.telegram || t.socials.website);

/** Почему токен не прошёл (для early-scan). Пустой массив + score = сигнал */
export function earlyCheck(t: Token, ctx: Parameters<Strategy['evaluate']>[1]): { kind: 'ignition' | 'dip'; score: number; reasons: string[]; stopPx?: number } | { reject: string } {
  const c = config.strategies?.early ?? {};
  const A = ctx.analyzer; if (!A) return { reject: 'no analyzer' };
  const L = A.life(t.mint); if (!L) return { reject: 'no life' };
  const w20 = A.window(t.mint, c.fastSec ?? 20, ctx.now), w60 = A.window(t.mint, c.midSec ?? 60, ctx.now);
  if (!w20 || !w60) return { reject: 'общее: мало данных' };
  // Цена старта: у pump.fun все монеты стартуют с mcap ≈ 28 SOL, поэтому «x от старта» = mcap / 28 —
  // не нужно видеть рождение монеты. Для других протоколов — первая цена, которую видел бот (нужно видеть с рождения)
  const pumpStart = (c.startMcapSol ?? 0) > 0 && new RegExp(c.startMcapProtocols ?? 'pump', 'i').test(t.protocol ?? '');
  if (!pumpStart && (L.ageAtFirst ?? 0) > (c.maxAgeAtFirstSec ?? 240)) return { reject: 'общее: родился до записи' }; // не знаем цену старта
  const startPx = pumpStart ? c.startMcapSol * t.priceUsd / t.mcap : L.firstPrice;
  // Дев продал свою стартовую покупку в первые секунды — на pump.fun это норма и монете не мешает.
  // Опасен дев, который ДЕРЖИТ большую долю (фильтр maxDevPct), и дев, который продаёт ПОСЛЕ нашего входа (exits.devSellExitPct).
  if ((c.maxDevDrop ?? 0) > 0 && w60.devDrop >= c.maxDevDrop) return { reject: 'общее: дев продаёт' };
  // Возраст монеты: сколько бот её видит + возраст по Axiom в момент первого появления.
  // Важно для монет, подхваченных не с рождения (pump.fun-старт по mcap): иначе 20-минутная монета выглядела бы новой
  const seenSec = (ctx.now - L.firstAt) / 1000 + (pumpStart ? Math.max(0, L.ageAtFirst ?? 0) : 0);
  const runup = t.priceUsd / startPx;
  const accel = w60.txPerMin > 0 ? w20.txPerMin / w60.txPerMin : 1;
  const social = (t.socials.twitter ? 5 : 0) + (t.socials.telegram || t.socials.website ? 3 : 0);
  const dev = ctx.devs.stats(t.deployer, t.mint, ctx.now, t);
  const devBonus = dev && (dev.cls === 'good' || dev.cls === 'white') ? 7 : 0;
  if (c.requireSocial && !hasSocial(t)) return { reject: 'общее: нет соцсетей' };
  // Клон тикера: раньше уже был токен с тем же тикером, который «состоялся» (finalStretch/migrated/100+ SOL) — это копия на чужом хайпе
  const ac = c.antiClone ?? {};
  if (ac.enabled !== false) {
    const cl = ctx.narratives.clones(t, ctx.now, ac.windowSec ?? 1800, ac.aliveSec ?? 120, ac.originalMcapSol ?? 100);
    if (cl.original) return { reject: `общее: клон тикера ${Math.round(cl.original.maxMcap)} SOL` };
  }
  const avgTrade = w60.volume / Math.max(1, w60.tx); // средний размер сделки за 60 с, SOL

  // ---------- ignition ----------
  const ig = c.ignition ?? {};
  const igRej = (() => {
    if (ig.enabled === false) return 'выкл';
    if (!(ig.stages ?? ['newPairs']).includes(t.stage ?? '')) return `стадия ${t.stage}`;
    if (seenSec > (ig.maxSeenSec ?? 300)) return 'поздно (возраст)';
    if (seenSec < (ig.minSeenSec ?? 0)) return 'рано (окно снайперов)';
    if (t.mcap < (ig.minMcapSol ?? 33)) return 'mcap мал';
    if (t.mcap > (ig.maxMcapSol ?? 85)) return 'mcap велик';
    if (runup > (ig.maxRunupX ?? 2.6)) return 'уже вырос';
    if (t.bondingPct !== undefined && t.bondingPct > (ig.maxBondingPct ?? 60)) return 'кривая заполнена';
    if ((t.holders || 0) < (ig.minHolders ?? 0)) return 'мало холдеров всего';
    if (w20.buys < (ig.minBuys20 ?? 5)) return 'мало покупок 20с';
    if ((w20.flow ?? 0) < (ig.minFlow20 ?? 0.62)) return 'покупок < продаж 20с';
    if ((ig.minFlow60 ?? 0) > 0 && (w60.flow ?? 0) < ig.minFlow60) return 'нет давления 60с';
    if (w20.txPerMin < (ig.minTxPerMin ?? 15)) return 'мало активности';
    if (w60.holders < (ig.minNewHolders60 ?? 6)) return 'нет новых холдеров';
    if (w60.holders / Math.max(1, w60.buys) < (ig.minOrganic ?? 0.25)) return 'накрутка (покупки без новых холдеров)';
    if (w60.volume < (ig.minVol60Sol ?? 3)) return 'мал объём 60с';
    if ((ig.minAvgTradeSol ?? 0) > 0 && avgTrade < ig.minAvgTradeSol) return 'мелкие сделки (боты)';
    if ((ig.maxAvgTradeSol ?? 0) > 0 && avgTrade > ig.maxAvgTradeSol) return 'крупные сделки (киты/бандл)';
    if (t.volume / Math.max(1, t.mcap - startPx * (t.mcap / t.priceUsd)) < (ig.minBacking ?? 0.15)) return 'рост mcap без объёма';
    if (w20.slope < (ig.minSlope20 ?? 0.03)) return 'цена не растёт';
    if (w20.slope > (ig.maxSlope20 ?? 1)) return 'вертикальный памп (поздно)';
    if (t.priceUsd < w60.hi * (1 - (ig.maxOffHigh ?? 0.15))) return 'ниже максимума 60с';
    return '';
  })();
  let best: { kind: 'ignition' | 'dip'; score: number; reasons: string[]; stopPx?: number } | null = null;
  if (!igRej) {
    const org = w60.holders / Math.max(1, w60.buys);
    // Вес смещён с «сколько всего влили за минуту» (у бандлов это много) на устойчивость:
    // давление 20 и 60 с, приток новых людей, общее число холдеров, разгон, небольшой рост от старта.
    const sc = clamp(((w20.flow ?? 0) - 0.55) / 0.3) * 15
      + clamp(((w60.flow ?? 0.5) - 0.5) / 0.3) * 15
      + clamp(w60.holders / 20) * 15
      + clamp((org - 0.2) / 0.5) * 10
      + clamp(((t.holders || 0) - 15) / 60) * 10
      + clamp(w60.volume / 15) * 5
      + clamp((accel - 0.8) / 1.2) * 10
      + clamp(1 - (runup - 1) / 1.6) * 10
      + social + devBonus;
    best = { kind: 'ignition', score: Math.round(Math.min(100, sc)), reasons: ['⚡ignition', `x${runup.toFixed(2)} от старта`, `${Math.round(seenSec)}с`,
      `buy20 ${Math.round((w20.flow ?? 0) * 100)}%`, `buy60 ${Math.round((w60.flow ?? 0) * 100)}%`, `+${Math.round(w60.holders)} холд/60с`, `${Math.round(t.holders)} холд`,
      `vol60 ${w60.volume.toFixed(1)}`, `avg ${avgTrade.toFixed(2)}`, `accel ${accel.toFixed(1)}`, `mcap ${t.mcap.toFixed(0)}`] };
  }

  // ---------- dip (первый откат) ----------
  const dp = c.dip ?? {};
  const impulse = L.peak / startPx, retr = L.lowAfterPeak / L.peak, bounce = t.priceUsd / L.lowAfterPeak;
  const hRet = L.holdersAtPeak ? t.holders / L.holdersAtPeak : 1;
  const sincePeak = (ctx.now - L.peakAt) / 1000, sinceLow = (ctx.now - L.lowAt) / 1000;
  const dpRej = (() => {
    if (dp.enabled === false) return 'выкл';
    if (!(dp.stages ?? ['newPairs', 'finalStretch']).includes(t.stage ?? '')) return `стадия ${t.stage}`;
    if (seenSec > (dp.maxSeenSec ?? 1200)) return 'поздно (возраст)';
    if (impulse < (dp.minImpulseX ?? 1.8)) return 'не было импульса';
    if (retr > 1 - (dp.minRetracePct ?? 25) / 100) return 'откат мал';
    if (retr < 1 - (dp.maxRetracePct ?? 55) / 100) return 'откат слишком глубокий';
    if (sincePeak < (dp.minSecSincePeak ?? 20) || sincePeak > (dp.maxSecSincePeak ?? 600)) return 'не то время после пика';
    if (sinceLow < (dp.minSecSinceLow ?? 5)) return 'дно ещё не сформировано';
    if (bounce < (dp.minBounce ?? 1.06)) return 'нет отскока';
    if (bounce > (dp.maxBounce ?? 1.35)) return 'отскок уже прошёл';
    if (hRet < (dp.minHoldersKeep ?? 0.95)) return 'холдеры уходят';
    if ((t.holders || 0) < (dp.minHolders ?? 0)) return 'мало холдеров всего';
    if (t.mcap > (dp.maxMcapSol ?? 250)) return 'mcap велик';
    if (w20.buys < (dp.minBuys20 ?? 4) || (w20.flow ?? 0) < (dp.minFlow20 ?? 0.6)) return 'покупки не вернулись';
    if ((dp.minFlow60 ?? 0) > 0 && (w60.flow ?? 0) < dp.minFlow60) return 'нет давления 60с';
    if (w20.slope < (dp.minSlope20 ?? 0.03)) return 'цена не растёт';
    return '';
  })();
  if (!dpRej) {
    const sc = clamp((impulse - 1.5) / 2) * 20
      + clamp((hRet - 0.95) / 0.2) * 20
      + clamp(((w20.flow ?? 0) - 0.55) / 0.3) * 20
      + clamp(w60.volume / 15) * 10
      + clamp((0.75 - Math.abs(retr - 0.6)) / 0.75) * 10 // лучше всего откат ~40%
      + clamp((accel - 0.8) / 1.2) * 10
      + social + devBonus;
    const s = Math.round(Math.min(100, sc));
    if (!best || s > best.score) best = { kind: 'dip', score: s, stopPx: L.lowAfterPeak, reasons: ['↩️dip', `импульс x${impulse.toFixed(2)}`, `откат ${Math.round((1 - retr) * 100)}%`,
      `отскок +${Math.round((bounce - 1) * 100)}%`, `холдеры ${Math.round(hRet * 100)}% от пика`, `${Math.round(t.holders)} холд`, `buy20 ${Math.round((w20.flow ?? 0) * 100)}%`, `mcap ${t.mcap.toFixed(0)}`] };
  }
  if (best) { if (devBonus) best.reasons.push(`dev ${dev!.cls}`); if (social) best.reasons.push('soc'); return best; }
  return { reject: `ignition: ${igRej}; dip: ${dpRej}` };
}

export const earlyStrategy: Strategy = {
  name: 'early',
  cfg: () => config.strategies?.early ?? { enabled: false, minScore: 101 },
  evaluate(t, ctx) {
    const cfg = this.cfg();
    const r = earlyCheck(t, ctx);
    if ('reject' in r) return null;
    const min = r.kind === 'dip' ? (cfg.dip?.minScore ?? cfg.minScore) : (cfg.ignition?.minScore ?? cfg.minScore);
    if (r.score < min) return null;
    return { mint: t.mint, symbol: t.symbol, score: r.score, reasons: r.reasons, price: t.priceUsd, at: ctx.now, strategy: 'early', meta: { early: { kind: r.kind, stopPx: r.stopPx } } };
  },
};
