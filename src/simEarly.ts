// Офлайн-проверка стратегии early на сценариях: npm run test:early
// Каждый сценарий — посекундная лента одной монеты: цена (mcap, SOL), покупки/продажи, новые холдеры, объём.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
process.chdir(mkdtempSync(`${tmpdir()}/axsim4-`));
let now = Date.parse('2026-01-01T00:00:00Z'); Date.now = () => now;
const { Engine } = await import('./core/engine.ts');
const { PaperBroker } = await import('./core/paperBroker.ts');
const { config } = await import('./infra/config.ts');
config.strategy.enabled = false; config.strategies.dev.enabled = false; config.strategies.narrative.enabled = false;
config.risk.maxOpenPositions = 10; config.strategies.early.maxOpen = 10;
const e = new Engine('paper'); e.broker = new PaperBroker();
let k = 0; const results: Record<string, string> = {};
// шаг: [секунд, mcap в конце шага, покупок/с, продаж/с, новых холдеров/с, объём SOL/с]
type Step = [number, number, number, number, number, number];
async function run(name: string, steps: Step[], o: any = {}) {
  const mint = ('Early' + String(++k)).padEnd(44, '1'); const sym = o.symbol ?? name.split(' ')[0];
  const leaderMint = ('Lead' + String(k)).padEnd(44, '1');
  // o.leader — более ранний токен с тем же тикером (mcap o.leader, стадия o.leaderStage): «состоявшийся» оригинал или просто тёзка
  const feedLeader = () => e.onToken({ mint: leaderMint, symbol: sym, ageSec: 600, stage: o.leaderStage ?? 'finalStretch', mcap: o.leader, priceUsd: o.leader / 1e9, liquidity: 60, volume: 500, holders: 400,
    buys: 2000, sells: 1500, devPct: 0, snipersPct: 5, bundlePct: 5, top10Pct: 20, socials: { twitter: 'x' }, migrated: false, seenAt: now, bondingPct: 80 } as any);
  if (o.leader) { await feedLeader(); now += 1000; }
  let mcap = o.startMcap ?? 28, buys = 0, sells = 0, holders = 1, volume = 0, dev = o.devPct ?? 3;
  const tradesBefore = e.positions.length;
  const ig = config.strategies.early.ignition.enabled; if (o.noIgnition) config.strategies.early.ignition.enabled = false;
  for (const [sec, to, bps, sps, hps, vps] of steps) {
    const from = mcap;
    for (let i = 1; i <= sec; i++) {
      now += 1000; mcap = from + (to - from) * i / sec; buys += bps; sells += sps; holders += hps; volume += vps;
      await e.onToken({ mint, symbol: sym, ageSec: 5, stage: 'newPairs', mcap, priceUsd: mcap / 1e9, liquidity: 30, volume, holders, buys, sells,
        devPct: dev, snipersPct: 5, bundlePct: 5, top10Pct: 20, socials: { twitter: 'x' }, migrated: false, seenAt: now, bondingPct: (mcap - 28) / 0.6 } as any);
      // o.leader — параллельно живёт другой токен с тем же тикером и большим mcap (оригинал, а мы — клон)
      if (o.leader) await feedLeader();
      if (i % 2 === 0) await e.tick();
    }
  }
  for (let i = 0; i < 200; i++) { now += 1000; await e.tick(); } // дать сработать выходам по времени
  config.strategies.early.ignition.enabled = ig;
  const p = e.positions.slice(tradesBefore).find(p => p.mint === mint);
  const res = !p ? 'нет входа' : `вход (${p.plan?.label ?? '—'}${p.plan?.stopLossPct ? '' : ''}) → ${p.closed ? p.closeReason : 'открыта'}`;
  results[name] = res; console.log(`=== ${name}: ${res}`);
}
// A. Честный рост: снайперы дали свечу и слили, монета пережила слив, дальше ровный рост с новыми холдерами.
//    Ждём вход ПОСЛЕ окна снайперов (≥30 с) и тейк
await run('ORGANIC честный рост', [[8, 40, 3, 0.5, 1, 1], [15, 34, 1, 3, 0.3, 1], [30, 50, 3, 1, 1.5, 0.9], [60, 120, 4, 1, 2, 1.5], [60, 140, 3, 1.5, 1, 1.5], [60, 95, 1, 3, 0, 1.5]]);
// B. Ровный старт, вход, потом импульс заглох (цена стоит, покупают мало): ждём выход stall, а не стоп
await run('STALL импульс заглох', [[10, 32, 1, 0.5, 1, 0.4], [25, 44, 2.5, 1, 1.5, 0.9], [90, 43, 0.4, 1.2, 0, 0.5]]);
// B2. Снайперский старт: x2 за 15 с и слив — в окне снайперов не входим
await run('SNIPE снайперская свеча', [[15, 60, 8, 1, 3, 4], [20, 30, 1, 6, 0, 3]]);
// C. Накрутка: много покупок, новых холдеров почти нет
await run('WASH накрутка', [[10, 32, 1, 0.5, 0, 0.4], [30, 55, 4, 1, 0.1, 1.5], [30, 40, 1, 3, 0, 1]]);
// D. mcap нарисован без объёма
await run('FAKE без объёма', [[10, 32, 1, 0.5, 1, 0.01], [30, 70, 3, 1, 2, 0.02], [30, 20, 1, 3, 0, 0.01]]);
// E. Поздно: монета уже x3 от старта и растёт вертикально
await run('LATE поздний вход', [[3, 90, 10, 2, 5, 6], [20, 120, 4, 1, 2, 2], [30, 60, 1, 4, 0, 2]], { startMcap: 85 });
// F. Импульс x2.5 → откат 45% (холдеры держат) → отскок: ждём вход dip со стопом под минимумом
//    (ignition здесь выключен: иначе бот честно зашёл бы ещё на импульсе — проверяем именно dip)
await run('DIP первый откат', [[10, 32, 1, 0.5, 1, 0.4], [10, 34, 2, 2, 0.3, 0.6], [15, 72, 5, 1, 3, 3], [25, 40, 0.8, 2.5, 0, 2], [8, 40, 1, 1, 0.2, 0.5], [20, 50, 3, 1, 1, 1.5], [40, 110, 4, 1, 2, 2.5], [60, 80, 1, 3, 0, 1.5]], { noIgnition: true });
// H. Клон: та же картина, что ORGANIC, но раньше уже был оригинал с тем же тикером, дошедший до finalStretch / 150 SOL — не берём
await run('CLONE клон тикера', [[8, 40, 3, 0.5, 1, 1], [15, 34, 1, 3, 0.3, 1], [30, 50, 3, 1, 1.5, 0.9], [60, 120, 4, 1, 2, 1.5]], { symbol: 'TWIN', leader: 150 });
// H2. Гонка тёзок: раньше был токен с тем же тикером, но он не состоялся (40 SOL, newPairs) — это не клон, берём
await run('RACE тёзка-неудачник', [[8, 40, 3, 0.5, 1, 1], [15, 34, 1, 3, 0.3, 1], [30, 50, 3, 1, 1.5, 0.9], [60, 120, 4, 1, 2, 1.5], [60, 140, 3, 1.5, 1, 1.5], [60, 95, 1, 3, 0, 1.5]], { symbol: 'RACE', leader: 40, leaderStage: 'newPairs' });
// I. Микро-боты: много мелких сделок по 0.03 SOL рисуют активность — не берём
await run('BOTS микро-сделки', [[10, 32, 1, 0.5, 1, 0.05], [40, 50, 4, 1, 1.5, 0.15], [40, 60, 4, 1, 1.5, 0.15]]);
// G. Дев держит 20% — антискам не пускает
await run('DEVBAG дев держит долю', [[10, 32, 1, 0.5, 1, 0.4], [20, 50, 3, 1, 2, 1.2], [40, 100, 4, 1, 2, 2]], { devPct: 20 });
console.log('\n' + e.status());
const expect: Record<string, RegExp> = { ORGANIC: /^вход.*(TP|trailing)/, STALL: /^вход.*(stall|time stop)/, SNIPE: /нет входа/, WASH: /нет входа/, FAKE: /нет входа/, LATE: /нет входа/,
  DIP: /^вход \(early dip/, CLONE: /нет входа/, RACE: /^вход.*(TP|trailing)/, BOTS: /нет входа/, DEVBAG: /нет входа/ };
let ok = true; for (const [n, r] of Object.entries(results)) { const key = n.split(' ')[0]; const pass = expect[key]?.test(r); if (!pass) ok = false; console.log(`${pass ? '✅' : '❌'} ${n}: ${r}`); }
console.log(ok ? '\nearly-ok' : '\nЕСТЬ ОШИБКИ'); if (!ok) process.exitCode = 1;
