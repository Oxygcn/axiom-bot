// Сброс бумажного счёта: npm run reset [-- --profile=small]
// Удаляет data/risk.json и data/positions.json (баланс вернётся к startBalance, стопы снимутся).
// История девов (data/devs.json) и журналы сделок НЕ трогаются.
import { existsSync, renameSync } from 'node:fs';
const { config } = await import('./infra/config.ts');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
for (const f of ['risk', 'positions']) {
  const p = `data/${f}.json`;
  if (existsSync(p)) { renameSync(p, `data/${f}.${stamp}.bak.json`); console.log(`${p} → резервная копия`); }
}
console.log(`Готово. Стартовый баланс: ${config.risk.startBalance} SOL. data/devs.json и журналы сохранены.`);
