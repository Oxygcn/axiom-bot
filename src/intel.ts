// Разведка по записям: репутация девов + какие нарративы были.
//   npm run intel -- recordings/<папка1>/ws.jsonl [recordings/<папка2>/ws.jsonl ...]
// Дописывает историю девов в data/devs.json (её потом использует стратегия dev вживую)
// и сохраняет intel-report.json. Записи подавай в хронологическом порядке.
import { writeFileSync } from 'node:fs';
import { readLines } from './infra/lines.ts';
const files = process.argv.slice(2).filter(a => !a.startsWith('--'));
if (!files.length) { console.error('Укажи файл: npm run intel -- recordings/<папка>/ws.jsonl'); process.exit(1); }
let now = Date.now(); const realNow = Date.now; Date.now = () => now;
const { parseAxiomFrame } = await import('./core/axiomAdapter.ts');
const { TokenCache } = await import('./core/normalizer.ts');
const { DevTracker } = await import('./core/intel/devs.ts');
const { keywords } = await import('./core/intel/narratives.ts');
const { config } = await import('./infra/config.ts');
const cache = new TokenCache(); const devs = new DevTracker();
const before = Object.keys(devs.devs).length;
// нарративы за всю запись: слово → токены
const words = new Map<string, Map<string, { symbol: string; maxMcap: number; runner: boolean; first: number }>>();
const runnerMcap = config.narratives?.runnerMcapSol ?? 150;
for (const file of files) {
  for await (const l of readLines(file)) {
    let r: any; try { r = JSON.parse(l); } catch { continue; }
    now = r.t; if (r.src === 'http') continue;
    for (const ev of parseAxiomFrame(r.text, r.binary)) {
      if (ev.kind === 'migration') for (const t of cache.map.values()) if (t.pair === ev.fromPair) { t.migrated = true; devs.observe(t); }
      if (ev.kind !== 'token') continue;
      const t = cache.upsert(ev.token); devs.observe(t);
      if (!t.symbol || t.symbol === '?') continue;
      for (const w of keywords(t)) {
        const m = words.get(w) ?? new Map(); words.set(w, m);
        const e = m.get(t.mint) ?? { symbol: t.symbol, maxMcap: 0, runner: false, first: now };
        e.maxMcap = Math.max(e.maxMcap, t.mcap || 0); e.runner ||= t.migrated || t.stage === 'finalStretch' || t.stage === 'migrated' || e.maxMcap >= runnerMcap;
        m.set(t.mint, e);
      }
    }
  }
}
devs.maybeSave(true);
const all = devs.all(now);
const cnt = (c: string) => all.filter(s => s.cls === c).length;
console.log(`Девов в базе: ${all.length} (было ${before}). good: ${cnt('good')}, bad: ${cnt('bad')}, serial: ${cnt('serial')}, unknown: ${cnt('unknown')}`);
const good = all.filter(s => s.cls === 'good' || s.cls === 'white').sort((a, b) => b.success - a.success || b.rate - a.rate);
console.log('Лучшие девы:'); console.table(good.slice(0, 25).map(s => ({ dev: s.addr, success: s.success, finished: s.finished, rate: +s.rate.toFixed(2), rugs: s.rugs, bestMcapSol: +s.bestMcap.toFixed(0) })));
const multi = all.filter(s => s.launches >= 2).length;
if (multi < 20) console.log('⚠️ Мало девов с 2+ запусками — нужно больше записей / дней работы бота, иначе стратегия dev почти не будет срабатывать.');
const narr = [...words.entries()].map(([word, m]) => {
  const es = [...m.values()]; const lead = es.sort((a, b) => b.maxMcap - a.maxMcap)[0];
  return { word, launches: es.length, runners: es.filter(e => e.runner).length, leader: lead.symbol, leaderMaxMcapSol: +lead.maxMcap.toFixed(0) };
}).filter(n => n.launches >= 3).sort((a, b) => b.runners - a.runners || b.launches - a.launches);
console.log('Нарративы за запись (3+ запуска):'); console.table(narr.slice(0, 30));
Date.now = realNow;
writeFileSync('intel-report.json', JSON.stringify({ devs: good.slice(0, 200), narratives: narr.slice(0, 200) }, null, 2));
console.log('Сохранено: intel-report.json, data/devs.json');
