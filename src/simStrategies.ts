// Офлайн-проверка стратегий dev и narrative на синтетике: npm run test:strategies
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
process.chdir(mkdtempSync(`${tmpdir()}/axsim2-`));
let now = Date.parse('2026-01-01T00:00:00Z'); Date.now = () => now;
const { Engine } = await import('./core/engine.ts');
const { PaperBroker } = await import('./core/paperBroker.ts');
const { config } = await import('./infra/config.ts');
config.strategy.enabled = false; // проверяем только новые стратегии
const e = new Engine('paper'); e.broker = new PaperBroker();
let k = 0; const mint = () => ('Mint' + String(k++).replace(/0/g, 'z')).padEnd(44, '1');
const tok = (o: any) => ({ symbol: '?', ageSec: 60, mcap: 30, priceUsd: 30 / 1e9, liquidity: 30, volume: 50, holders: 40, top10Pct: 15, devPct: 3,
  bundlePct: 2, snipersPct: 2, buys: 60, sells: 20, socials: { twitter: 'x' }, migrated: false, stage: 'newPairs', seenAt: now, ...o });
const step = (sec: number) => { now += sec * 1000; };
const feed = async (t: any, mcaps: number[], dt = 5) => { for (const m of mcaps) { step(dt); await e.onToken(tok({ ...t, mcap: m, priceUsd: m / 1e9, ageSec: t.ageSec + dt })); } };

// --- DEV: у дева 2 прошлых токена мигрировали, 1 умер
const DEV = 'Dev'.padEnd(44, '9');
for (const ok of [true, true, false]) {
  const m = mint();
  await feed({ mint: m, symbol: 'OLD', name: 'old', deployer: DEV }, ok ? [40, 120, 400] : [40, 20, 5]);
  if (ok) await e.onToken(tok({ mint: m, symbol: 'OLD', deployer: DEV, migrated: true, stage: 'migrated', mcap: 450, priceUsd: 450 / 1e9 }));
  step(4000);
}
const fresh = mint();
await feed({ mint: fresh, symbol: 'NEWDEV', name: 'new dev coin', deployer: DEV, ageSec: 20 }, [30, 35, 45, 70, 100, 50, 30], 10);
console.log('dev stats:', e.devs.stats(DEV, fresh));

// --- SERIAL: 9 запусков за час — должен быть забанен
const SER = 'Ser'.padEnd(44, '8');
for (let i = 0; i < 9; i++) { await feed({ mint: mint(), symbol: 'S' + i, deployer: SER }, [30]); step(300); }
console.log('serial banned:', e.devs.banned(tok({ mint: mint(), symbol: 'X', deployer: SER })));

// --- NARRATIVE: лидер "PENGU KING" растёт, вокруг появляются копии
step(4000);
const leader = mint();
await feed({ mint: leader, symbol: 'PKING', name: 'Pengu King', ageSec: 300, holders: 300 }, [80, 120, 160]);
for (const s of ['BABYPENGU', 'PENGU2', 'PENGUWIFHAT', 'PENGU']) await feed({ mint: mint(), symbol: s, name: s.toLowerCase() + ' pengu' }, [25, 20]);
await feed({ mint: leader, symbol: 'PKING', name: 'Pengu King', ageSec: 600, holders: 400, stage: 'finalStretch' }, [170, 180, 190, 200, 260, 400, 300], 5);
console.log(e.narrativesStatus());
for (let i = 0; i < 400; i++) { step(5); await e.tick(); }
console.log('\n' + e.status());
