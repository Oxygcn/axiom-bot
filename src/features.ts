// Какие поля Pulse отличают «ракеты» от сливов: npm run features -- recordings/<папка>/ws.jsonl
// Для каждой пары берём снимок всех числовых полей в момент, когда она впервые появилась в колонке
// (finalStretch / migrated), и смотрим, что было дальше: x1.5 раньше стопа (tp) или стоп раньше (sl).
// Для каждого поля сравниваем медианы в группах tp и sl. Поле с большой разницей — кандидат в фильтр/скоринг.
import { writeFileSync } from 'node:fs';
import { readLines } from './infra/lines.ts';
import { tryDecodeB64 } from './infra/msgpack.ts';
import { config } from './infra/config.ts';
import { PulseState } from './core/pulse.ts';
const file = process.argv[2];
if (!file) { console.error('Укажи файл: npm run features -- recordings/<папка>/ws.jsonl'); process.exit(1); }
const TP = config.exits.takeProfits[0].x, SL = 1 - config.exits.stopLossPct / 100;
const F: Record<string, number> = config.pulse.fields;
const nameOf: Record<number, string> = Object.fromEntries(Object.entries(F).map(([k, v]) => [v, k]));
let now = 0; Date.now = () => now; // возраст токена считаем по времени записи
const pulse = new PulseState();
type Snap = { stage: string; symbol: string; entry: number; vals: Record<number, number>; ageSec: number; first?: 'tp' | 'sl'; max: number };
const snaps = new Map<string, Snap>(); // `${pair}:${stage}`
const byPair = new Map<string, Snap[]>();
for await (const l of readLines(file)) {
  let r: any; try { r = JSON.parse(l); } catch { continue; }
  now = r.t; if (!r.binary) continue;
  const d = tryDecodeB64(r.text); if (d === undefined) continue;
  for (const pair of pulse.apply(d)) {
    const row = (pulse as any).rows.get(pair); const t = pulse.toToken(pair); if (!row || !t || !t.priceUsd) continue;
    for (const s of byPair.get(pair) ?? []) if (!s.first) {
      const x = t.priceUsd / s.entry; s.max = Math.max(s.max, x);
      if (x >= TP) s.first = 'tp'; else if (x <= SL) s.first = 'sl';
    }
    const key = `${pair}:${row.stage}`;
    if (row.stage === 'newPairs' || snaps.has(key)) continue;
    const vals: Record<number, number> = {};
    row.data.forEach((v: unknown, i: number) => { if (typeof v === 'number' && Number.isFinite(v)) vals[i] = v; });
    const snap: Snap = { stage: row.stage, symbol: t.symbol, entry: t.priceUsd, vals, ageSec: t.ageSec, max: 1 };
    snaps.set(key, snap); byPair.set(pair, [...(byPair.get(pair) ?? []), snap]);
  }
}
const med = (a: number[]) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return +s[Math.floor(s.length / 2)].toPrecision(4); };
const report: Record<string, unknown> = {};
for (const stage of ['finalStretch', 'migrated']) {
  const all = [...snaps.values()].filter(s => s.stage === stage);
  const tp = all.filter(s => s.first === 'tp'), sl = all.filter(s => s.first === 'sl');
  console.log(`\n=== ${stage}: всего ${all.length}, сначала x${TP}: ${tp.length}, сначала стоп: ${sl.length}, ни то ни другое: ${all.length - tp.length - sl.length}`);
  if (tp.length < 5 || sl.length < 5) { console.log('Мало данных для сравнения'); continue; }
  const idx = new Set<number>(); for (const s of all) for (const k of Object.keys(s.vals)) idx.add(+k);
  const rows: any[] = [];
  for (const i of [...idx].sort((a, b) => a - b)) {
    const vt = tp.map(s => s.vals[i]).filter(v => v !== undefined), vs = sl.map(s => s.vals[i]).filter(v => v !== undefined);
    if (vt.length < 5 || vs.length < 5) continue;
    const allV = [...vt, ...vs]; const m = med(allV)!;
    if (allV.every(v => v === allV[0])) continue; // константа
    // Доля значений выше общей медианы в группе tp минус в группе sl: от -100 до +100. |>25| — заметная разница
    const above = (a: number[]) => a.filter(v => v > m).length / a.length;
    rows.push({ i, name: nameOf[i] ?? '', medTP: med(vt), medSL: med(vs), diff: Math.round((above(vt) - above(vs)) * 100) });
  }
  const ages = { medTP: med(tp.map(s => s.ageSec / 60)), medSL: med(sl.map(s => s.ageSec / 60)) };
  rows.sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));
  console.log(`Возраст, мин: tp ${ages.medTP}, sl ${ages.medSL}`);
  console.table(rows.slice(0, 25));
  report[stage] = { total: all.length, tp: tp.length, sl: sl.length, ages, fields: rows };
}
writeFileSync('features-report.json', JSON.stringify(report, null, 2));
console.log('\nСохранено: features-report.json');
