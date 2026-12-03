// Офлайн-проверка логики без браузера: генерируем фейковые токены и гоняем engine
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
process.chdir(mkdtempSync(`${tmpdir()}/axsim-`)); // чтобы не трогать реальные data/
const { config } = await import('./infra/config.ts');
config.strategy.enabled = true; config.strategy.confirmSec = 0; // momentum в config выключен, здесь проверяем именно его. В симуляции время не идёт — подтверждение отключаем
const { Engine } = await import('./core/engine.ts');
const { PaperBroker } = await import('./core/paperBroker.ts');
const e = new Engine('paper'); e.broker = new PaperBroker();
const mint = (i: number) => ('Sim' + i).padEnd(44, '1').replace(/[0OIl]/g, '2');
const { objectToToken } = await import('./core/normalizer.ts');
let seed = 42; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
for (let i = 0; i < 40; i++) {
  const base = { tokenAddress: mint(i), tokenTicker: `T${i}`, createdAt: Date.now() - 300_000, liquiditySol: 30 + rnd() * 50,
    numHolders: 100 + Math.floor(rnd() * 800), top10HoldersPercent: 10 + rnd() * 30, devHoldsPercent: rnd() * 8,
    bundlersHoldPercent: rnd() * 15, buyCount: 100 + Math.floor(rnd() * 300), sellCount: 40 + Math.floor(rnd() * 120),
    volumeSol: 50 + rnd() * 200, twitter: 'https://x.com/t', migrated: rnd() > 0.5 };
  let price = 0.0001;
  const drift = rnd() > 0.6 ? 1.04 : 0.97; // 40% «ракет», 60% сливов
  for (let step = 0; step < 40; step++) {
    price *= drift + (rnd() - 0.5) * 0.08;
    await e.onToken(objectToToken({ ...base, priceUsd: price })!);
  }
}
console.log('\n' + e.status());
