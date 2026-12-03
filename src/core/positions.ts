// Позиции + Exit Engine. Решения принимаются по плану позиции (exitPlan.ts) и текущему состоянию монеты (analysis/state.ts).
//  • Аварийный стоп (hardStopPct) — мгновенно: раг.
//  • Стоп и трейлинг — только если цена ДЕРЖИТСЯ за уровнем N секунд (фильтр виков); при сильных покупках ждём дольше.
//  • Тейк при сильной монете не продаётся сразу, а «взводится»: продаём на первом откате tpPullbackPct от нового пика.
//  • Трейлинг шире, когда монета сильная, и уже, когда её сливают.
//  • После тейка: если монета «умирает» (health < weakHealth weakSec секунд) — продаём остаток, не ждём трейлинга.
import { config } from '../infra/config.ts';
import type { Order, Position } from './types.ts';
import type { CoinState } from './analysis/state.ts';
import { cfgOf } from './strategies/index.ts';
/** Выходы: config.exits ← strategies.<name>.exits ← план позиции */
export const exitsFor = (strategy?: string, p?: Position) => ({ ...config.exits, ...(cfgOf(strategy as any).exits ?? {}), ...(p?.plan ?? {}) });

function trailPct(e: any, peakX: number, st?: CoinState | null): number {
  let pct = e.trailingPct;
  for (const t of e.trailingTiers ?? []) if (peakX >= t.fromX) pct = t.pct;
  if (st) { if (st.health >= (e.strongHealth ?? 70)) pct *= e.strongTrailMult ?? 1.25; else if (st.health <= (e.weakHealth ?? 30)) pct *= e.weakTrailMult ?? 0.7; }
  return pct;
}

export function checkExit(p: Position, price: number, now = Date.now(), st?: CoinState | null): Order | null {
  if (p.closed || !price) return null;
  const e = exitsFor(p.strategy, p);
  p.peakPrice = Math.max(p.peakPrice, price);
  const x = price / p.entryPrice, peakX = p.peakPrice / p.entryPrice;
  const base = { side: 'sell' as const, mint: p.mint, symbol: p.symbol };
  const hp = st ? ` h${st.health}` : '';
  const buying = !!st && ((st.flow ?? 0) >= (e.holdBuyRatio ?? 0.6) || st.health >= (e.strongHealth ?? 70));
  const strong = !!st && st.health >= (e.strongHealth ?? 70);

  // 1) Аварийный стоп
  if (e.hardStopPct && x <= 1 - e.hardStopPct / 100) return { ...base, pct: 100, reason: `hard SL x${x.toFixed(2)}${hp}` };

  // 2) Стоп с подтверждением
  const grace = now - p.openedAt < (e.slGraceSec ?? 0) * 1000;
  if (!grace && x <= 1 - e.stopLossPct / 100) {
    p.slSince ??= now;
    // Ждать подтверждения имеет смысл только для вика у здоровой монеты. Если монету сливают (health низкий)
    // или цена ушла глубоко за стоп — продаём сразу, иначе за время ожидания убыток удваивается
    const deep = x <= 1 - (e.stopLossPct + (e.slDeepPct ?? 15)) / 100;
    const dumping = !!st && st.health < (e.slNoWaitHealth ?? 40);
    const need = deep || dumping ? 0 : (e.slConfirmSec ?? 0) * 1000 * (buying ? 2 : 1);
    if (now - p.slSince >= need) return { ...base, pct: 100, reason: `SL x${x.toFixed(2)}${need ? ` (${Math.round((now - p.slSince) / 1000)}s)` : ''}${hp}` };
  } else p.slSince = undefined;

  // 3) Тейки: при сильной монете — продажа на откате от пика, а не сразу
  // Все тейки, чей уровень уже пройден, продаём ОДНОЙ транзакцией (экономия комиссий на гэпах и после «взвода»)
  const sellTps = (why = ''): Order => {
    const idx = e.takeProfits.map((tp: any, i: number) => ({ tp, i })).filter(({ tp, i }: any) => !p.tpHit.includes(i) && (x >= tp.x || i === p.tpArm?.i));
    let pct = idx.reduce((a: number, { tp }: any) => a + tp.sellPct, 0);
    for (const { i } of idx) p.tpHit.push(i);
    p.tpArm = undefined;
    const per1 = p.sizeSol / 100 * x; // SOL за 1% позиции; мелкую продажу увеличиваем до minPartSellSol
    if (e.minPartSellSol && per1 * pct < e.minPartSellSol) pct = Math.min(100, Math.ceil(e.minPartSellSol / per1));
    return { ...base, pct: Math.min(pct, 100), reason: `TP${idx.map(({ i }: any) => i + 1).join('+')} x${x.toFixed(2)}${why}${hp}` };
  };
  if (p.tpArm) {
    p.tpArm.high = Math.max(p.tpArm.high, price);
    const pull = e.tpPullbackPct ?? 12;
    if (price <= p.tpArm.high * (1 - pull / 100) || (st && st.health < (e.armReleaseHealth ?? 50)))
      return sellTps(` (откат от x${(p.tpArm.high / p.entryPrice).toFixed(2)})`);
  } else {
    const i = e.takeProfits.findIndex((tp: any, j: number) => x >= tp.x && !p.tpHit.includes(j));
    if (i >= 0) {
      if ((e.tpPullbackPct ?? 0) > 0 && strong && st!.newHigh) { p.tpArm = { i, high: price }; return null; } // пусть растёт
      return sellTps();
    }
  }

  // 4) Трейлинг после первого тейка
  if (p.tpHit.length > 0 && price <= p.peakPrice * (1 - trailPct(e, peakX, st) / 100)) {
    p.trailSince ??= now;
    const need = (e.trailConfirmSec ?? 0) * 1000 * (buying ? 2 : 1);
    if (now - p.trailSince >= need) return { ...base, pct: 100, reason: `trailing x${x.toFixed(2)} (пик x${peakX.toFixed(2)})${hp}` };
  } else p.trailSince = undefined;

  // 5) Слабость после тейка: прибыль уже зафиксирована частично, монету сливают — забираем остаток
  if (p.tpHit.length > 0 && st && (e.weakSec ?? 0) > 0 && st.health < (e.weakHealth ?? 30) && (st.flow ?? 1) < 0.4) {
    p.weakSince ??= now;
    if (now - p.weakSince >= e.weakSec * 1000) return { ...base, pct: 100, reason: `weak x${x.toFixed(2)}${hp}` };
  } else p.weakSince = undefined;

  // 5b) Импульс заглох (до первого тейка): прошло stallSec, монета так и не ушла выше stallMinX,
  // а за быстрое окно покупок мало и цена не растёт — выходим, пока не стало стопом
  if ((e.stallSec ?? 0) > 0 && p.tpHit.length === 0 && st && now - p.openedAt >= e.stallSec * 1000 && x < (e.stallMinX ?? 1.05)
    && (st.flowFast ?? st.flow ?? 0.5) < (e.stallFlow ?? 0.45) && st.slopeFast <= 0)
    return { ...base, pct: 100, reason: `stall x${x.toFixed(2)} buy${Math.round((st.flowFast ?? st.flow ?? 0) * 100)}%${hp}` };

  // 6) Тайм-стоп: монета стоит. Пока её активно покупают — продлеваем до timeStopMaxSec
  const age = now - p.openedAt;
  if (age > e.timeStopSec * 1000 && x < e.timeStopMinX && p.tpHit.length === 0) {
    const max = (e.timeStopMaxSec ?? e.timeStopSec) * 1000;
    if (!buying || age > max) return { ...base, pct: 100, reason: `time stop x${x.toFixed(2)}${hp}` };
  }
  return null;
}

/** Докупка: «пирамида» в силу (монета обновляет максимум при сильном притоке) или, опционально, откуп просадки */
export function checkAdd(p: Position, price: number, now: number, st: CoinState | null): { kind: 'pyramid' | 'dip'; sizeMult: number; reason: string } | null {
  const a = config.adds; if (!a?.enabled || !st || p.closed || p.tpHit.length || p.tpArm) return null;
  if (!(a.strategies ?? []).includes(p.strategy ?? 'momentum')) return null;
  if ((p.adds ?? 0) >= (a.maxAdds ?? 1)) return null;
  const x = price / p.entryPrice, age = (now - p.openedAt) / 1000;
  const py = a.pyramid ?? {};
  if (py.enabled !== false && age >= (py.minSecAfterEntry ?? 30) && x >= (py.minX ?? 1.4) && x <= (py.maxX ?? 2.5)
    && st.health >= (py.minHealth ?? 70) && (!py.requireNewHigh || st.newHigh) && (st.flow ?? 0) >= (py.minBuyRatio ?? 0.6))
    return { kind: 'pyramid', sizeMult: py.sizeMult ?? 0.5, reason: `pyramid x${x.toFixed(2)} h${st.health}` };
  const dp = a.dip ?? {};
  if (dp.enabled && (dp.strategies ?? ['dev']).includes(p.strategy ?? '') && age >= (dp.minSecAfterEntry ?? 30)
    && x >= (dp.minX ?? 0.7) && x <= (dp.maxX ?? 0.88) && st.health >= (dp.minHealth ?? 65)
    && st.holdersGrowth >= (dp.minHoldersGrowth ?? 0) && !st.devDump)
    return { kind: 'dip', sizeMult: dp.sizeMult ?? 0.5, reason: `dip x${x.toFixed(2)} h${st.health}` };
  return null;
}

/** Учёт докупки: средняя цена входа пересчитывается (докупка только до первых продаж, поэтому remainingPct = 100) */
export function applyAdd(p: Position, sol: number, price: number) {
  const tokens = p.sizeSol / p.entryPrice + sol / price;
  p.sizeSol += sol; p.investedSol = (p.investedSol ?? p.sizeSol - sol) + sol;
  p.entryPrice = p.sizeSol / tokens; p.adds = (p.adds ?? 0) + 1;
  p.slSince = undefined;
}

/** pct — процент от позиции (100 = закрыть всё что осталось) */
export function applySell(p: Position, pct: number, price: number): number {
  const part = Math.min(pct, p.remainingPct);
  const sol = p.sizeSol * (part / 100) * (price / p.entryPrice);
  p.remainingPct -= part; p.realizedSol += sol;
  if (p.remainingPct <= 0.0001) p.closed = true;
  return sol;
}
