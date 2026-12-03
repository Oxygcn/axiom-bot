// Офлайн-проверка выходов на сценариях: npm run test:exits [-- --profile=small]
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
process.chdir(mkdtempSync(`${tmpdir()}/axsim3-`));
let now = Date.parse('2026-01-01T00:00:00Z'); Date.now = () => now;
const { Engine } = await import('./core/engine.ts');
const { PaperBroker } = await import('./core/paperBroker.ts');
const { config } = await import('./infra/config.ts');
config.strategy.enabled = true; config.strategy.confirmSec = 0; config.strategy.minScore = 0; config.strategy.minScoreNew = 0;
config.risk.cooldownSec = 7200; config.risk.lossStreakPause = 0;
const e = new Engine('paper'); e.broker = new PaperBroker();
let k = 0;
// Сценарий: массив [секунд, цена относительно входа, доля покупок в эти секунды]
async function run(name: string, path: [number, number, number][], extra: any = {}) {
  const only = process.argv.find(a => a.startsWith('--only='))?.slice(7);
  if (only && !name.startsWith(only)) return;
  const mint = ('Exit' + String(++k)).padEnd(44, '1');
  console.log(`\n=== ${name}`);
  let buys = 100, sells = 40, price = 1e-7, holders = 300;
  const push = async () => e.onToken({ mint, symbol: name.split(' ')[0], ageSec: 120, mcap: price * 1e9, priceUsd: price, liquidity: 40, volume: 200,
    holders, top10Pct: 15, devPct: 0, bundlePct: 0, snipersPct: 0, buys, sells, socials: { twitter: 'x' }, migrated: true, stage: 'migrated', seenAt: now, ...extra } as any);
  await push(); // вход
  const entry = e.positions.find(p => p.mint === mint)?.entryPrice ?? price;
  for (const [sec, x, br] of path) for (let s = 0; s < sec; s += 2) {
    now += 2000; price = entry * x; const n = 6; holders += br >= 0.6 ? 3 : br < 0.4 ? -3 : 0; buys += Math.round(n * br); sells += n - Math.round(n * br);
    await push(); await e.tick();
  }
  const trades = e.positions.filter(p => p.mint === mint);
  console.log(trades.map(p => `${p.reentry ? 'повтор' : 'вход'}${p.plan ? ` (${p.plan.label})` : ''}: ${p.closed ? p.closeReason + `, итог ${((p.realizedSol - (p.investedSol ?? p.sizeSol) - (p.feesSol ?? 0)) / (p.investedSol ?? p.sizeSol) * 100).toFixed(0)}%` : 'держим x' + (price / p.entryPrice).toFixed(2)}`).join(' | '));
}
await run('WICK — прокол −35% на 8с, потом x3', [[30, 1.1, .6], [8, 0.63, .5], [40, 1.5, .7], [40, 2.2, .7], [40, 3, .7]]);
await run('DUMP — падает и не отрастает', [[30, 1, .5], [60, 0.65, .3], [30, 0.5, .3]]);
await run('RUG — мгновенно −70%', [[30, 1.05, .6], [4, 0.3, .1]]);
await run('COMEBACK — стоп, потом разворот x2', [[30, 1, .5], [60, 0.6, .3], [30, 0.85, .7], [30, 1.0, .75], [60, 1.6, .75]]);
await run('PEAK WICK — после x2 прокол трейлинга на 6с, потом x4', [[30, 1.5, .7], [20, 2.2, .7], [6, 1.45, .4], [40, 3, .7], [40, 4, .7]]);
// Хороший дев: 3 прошлых токена мигрировали и выросли ~x5 от старта. Новый токен растёт до x6 и падает
const DEV = 'GoodDev'.padEnd(44, '7');
e.devs.devs[DEV] = { tokens: Object.fromEntries([1, 2, 3].map(i => [`Old${i}`.padEnd(44, '6'), { symbol: 'OLD' + i, first: now - 86_400_000 * i, last: now - 86_400_000 * i + 3_600_000,
  maxMcap: 160, firstMcap: 30, migrated: true, peakDevPct: 3, devSold: false }])) };
config.strategy.enabled = false;
await run('DEVRUN — хороший дев: x1.5 → x2.3 → x3.2 → x4.5 → x6 → слив', [[20, 1.2, .7], [30, 1.6, .75], [20, 2.3, .75], [10, 2.1, .55], [30, 3.2, .75], [30, 4.5, .75], [30, 6, .72], [20, 5.0, .45], [40, 3.0, .25], [40, 2.0, .2]],
  { deployer: DEV, migrated: false, stage: 'newPairs', ageSec: 40, devPct: 3, holders: 30 });
console.log('\n' + e.status());
