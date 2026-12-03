// Диагностика полей Pulse: npm run fields -- recordings/<папка>/ws.jsonl
// Для каждого индекса строки показывает, как часто поле заполнено в каждой колонке,
// сколько раз оно менялось в апдейтах и примеры значений. Нужно, чтобы найти правильный индекс холдеров и т.п.
import { writeFileSync } from 'node:fs';
import { readLines } from './infra/lines.ts';
import { tryDecodeB64 } from './infra/msgpack.ts';
import { config } from './infra/config.ts';
const file = process.argv[2];
if (!file) { console.error('Укажи файл: npm run fields -- recordings/<папка>/ws.jsonl'); process.exit(1); }
const F: Record<string, number> = config.pulse.fields;
const CHAINS = new Set<string>(config.pulse.chains);
const nameOf: Record<number, string> = Object.fromEntries(Object.entries(F).map(([k, v]) => [v, k]));
const rows = new Map<string, { list: string; data: unknown[] }>();
const upd: Record<number, number> = {};
const lastByList: Record<string, Map<string, unknown[]>> = {};
for await (const l of readLines(file)) {
  let r: any; try { r = JSON.parse(l); } catch { continue; }
  if (!r.binary) continue;
  const d: any = tryDecodeB64(r.text); if (!Array.isArray(d) || !Array.isArray(d[1])) continue;
  if (!CHAINS.has(d[0])) continue; // как и бот, смотрим только выбранные сети (в Pulse бывают строки BNB и др.)
  for (const op of d[1]) {
    if (!Array.isArray(op)) continue;
    if (op[0] === 0) for (const [list, rs] of Object.entries(op[1] ?? {})) for (const row of rs as any[]) rows.set(String(row[F.pair]), { list, data: [...row] });
    if (op[0] === 2) { const [list, row] = op[1] ?? []; if (Array.isArray(row)) rows.set(String(row[F.pair]), { list, data: [...row] }); }
    if (op[0] === 1) { const row = rows.get(op[1]); for (const [i, v] of op[2] ?? []) { upd[i] = (upd[i] ?? 0) + 1; if (row) row.data[i] = v; } }
    if (op[0] === 3) { const [list, pair] = op[1] ?? []; const row = rows.get(pair); if (row && row.list === list) row.list = list + '(ушёл)'; }
  }
}
const lists = new Map<string, unknown[][]>();
for (const r of rows.values()) { const k = r.list.replace('(ушёл)', ''); if (!lists.has(k)) lists.set(k, []); lists.get(k)!.push(r.data); }
const maxLen = Math.max(0, ...[...rows.values()].map(r => r.data.length));
const show = (v: unknown) => v === null || v === undefined ? '·' : typeof v === 'string' ? (v.length > 14 ? v.slice(0, 12) + '…' : v) : typeof v === 'number' ? +v.toFixed(3) : JSON.stringify(v).slice(0, 14);
const out: any[] = [];
for (let i = 0; i < maxLen; i++) {
  const o: any = { i, name: nameOf[i] ?? '', updates: upd[i] ?? 0 };
  for (const [list, ds] of lists) {
    const vals = ds.map(d => d[i]);
    const filled = vals.filter(v => v !== null && v !== undefined && v !== 0 && v !== '' && v !== false).length;
    o[`${list} заполн.`] = `${Math.round(filled / ds.length * 100)}%`;
    o[`${list} пример`] = vals.filter(v => v !== null && v !== undefined).slice(-3).map(show).join(' | ');
  }
  out.push(o);
}
console.log('Строк:', [...lists].map(([k, v]) => `${k}=${v.length}`).join(', '));
console.table(out);
writeFileSync('fields-report.json', JSON.stringify(out, null, 2));
console.log('Сохранено: fields-report.json');
