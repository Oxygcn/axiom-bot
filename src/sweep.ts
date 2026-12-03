// Перебор настроек на одной записи: npm run sweep -- recordings/<папка>/ws.jsonl [--grid=sweep.json]
// Для каждой комбинации из sweep.json запускает replay в тихом режиме и сводит результаты в таблицу.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { cpus } from 'node:os';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const file = args.find(a => !a.startsWith('--'));
if (!file) { console.error('Укажи файл: npm run sweep -- recordings/<папка>/ws.jsonl'); process.exit(1); }
const gridPath = args.find(a => a.startsWith('--grid='))?.slice(7) ?? 'sweep.json';
const grid: Record<string, unknown[]> = existsSync(gridPath) ? JSON.parse(readFileSync(gridPath, 'utf8')) : {
  'strategy.minScoreNew': [40, 50, 60], 'filters.minHolders': [15, 30, 50], 'filters.requireSocial': [true, false], 'strategy.confirmSec': [15, 30],
};
let combos: string[][] = [[]];
for (const [k, vals] of Object.entries(grid)) if (!k.startsWith('_')) combos = combos.flatMap(c => vals.map(v => [...c, `${k}=${JSON.stringify(v)}`]));
const replay = fileURLToPath(new URL('./replay.ts', import.meta.url));
const par = Math.max(1, Math.min(4, cpus().length - 1));
console.log(`Комбинаций: ${combos.length}, параллельно: ${par}`);

function run(sets: string[]): Promise<any> {
  return new Promise(res => {
    const prof = args.filter(a => a.startsWith('--profile='));
    const p = spawn(process.execPath, [...process.execArgv, replay, file!, '--json', ...prof, ...sets.flatMap(s => ['--set', s])], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', d => (out += d)); p.stderr.on('data', d => (err += d));
    p.on('close', () => {
      const line = out.split('\n').find(l => l.startsWith('@@RESULT '));
      res(line ? JSON.parse(line.slice(9)) : { sets, error: err.trim().split('\n').slice(-3).join(' ') || 'нет результата' });
    });
  });
}
const results: any[] = []; let i = 0, done = 0;
await Promise.all(Array.from({ length: par }, async () => {
  while (i < combos.length) { const c = combos[i++]; results.push(await run(c)); process.stdout.write(`\r${++done}/${combos.length} `); }
}));
console.log('');
const failed = results.filter(r => r.error);
if (failed.length) console.log('Ошибки:', failed.slice(0, 3));
// Сортировка: сначала комбинации со сделками, потом по итоговому PnL (с открытыми позициями)
const ok = results.filter(r => !r.error).sort((a, b) => (+(b.trades + b.open > 0) - +(a.trades + a.open > 0)) || b.totalPnl - a.totalPnl);
const short = (s: string) => s.replace(/^(filters|strategy|exits|risk|strategies)\./, '');
console.table(ok.slice(0, 20).map(r => ({ settings: r.sets.map(short).join(' '), trades: r.trades, wins: r.wins,
  winrate: r.trades ? `${Math.round(r.wins / r.trades * 100)}%` : '-', open: r.open, pnl: r.pnl, total: r.totalPnl, pf: r.profitFactor, missed2x: r.exitsMissed2x, ddPct: r.maxDDPct, fees: r.fees,
  byStrat: Object.entries(r.byStrat ?? {}).map(([k, v]) => `${k}:${v}`).join(' ') })));
const maxTrades = Math.max(0, ...ok.map(r => r.trades));
if (maxTrades < 20) console.log(`⚠️ Максимум ${maxTrades} сделок на комбинацию. Это шум, а не статистика: запиши 2+ часа и прогони снова.`);
writeFileSync('sweep-report.json', JSON.stringify(ok, null, 2));
console.log('Полный список: sweep-report.json');
