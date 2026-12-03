// ЭТАП 1 — разведка: пишем всё, что приходит в страницу Axiom, в recordings/
import { mkdirSync, appendFileSync, writeFileSync } from 'node:fs';
import { openSession, closeSession, getCdpBrowser, getAxiomPage } from './browser/session.ts';
import { startCapture } from './browser/capture.ts';
import { snapshotDom } from './browser/domParser.ts';
import { parseFrame } from './core/normalizer.ts';
import { parseAxiomFrame } from './core/axiomAdapter.ts';
import { config } from './infra/config.ts';

const minutes = Number(process.argv.find(a => a.startsWith('--min='))?.slice(6) ?? 10);
const dir = `recordings/${new Date().toISOString().replace(/[:.]/g, '-')}`;
mkdirSync(dir, { recursive: true });
writeFileSync(`${dir}/ws.jsonl`, ''); writeFileSync(`${dir}/http.jsonl`, '');
type Stat = { source: string; frames: number; binary: number; tokens: number; samples: string[] };
const stats = new Map<string, Stat>();
const rooms: Record<string, number> = {};
const binSamples: Record<string, { count: number; samples: unknown[] }> = {};
let newTokens = 0;
const sig = (d: unknown): string => Array.isArray(d) ? `[${d.slice(0, 3).map(x => Array.isArray(x) ? 'arr' : typeof x === 'string' ? JSON.stringify(x).slice(0, 12) : typeof x).join(',')}]` : typeof d;

const ctx = await openSession();
const page = await getAxiomPage(ctx);
const diag = await startCapture(ctx, page, getCdpBrowser(), (src, url, text, binary) => {
  appendFileSync(`${dir}/${src === 'http' ? 'http' : 'ws'}.jsonl`, JSON.stringify({ t: Date.now(), src, url, binary, text: binary ? text : text.slice(0, 20000) }) + '\n');
  const s = stats.get(url) ?? { source: src, frames: 0, binary: 0, tokens: 0, samples: [] };
  s.frames++; if (binary) s.binary++;
  s.tokens += binary ? 0 : parseFrame(text).length;
  for (const ev of parseAxiomFrame(text, binary)) {
    const key = ev.kind === 'other' ? ev.room : ev.kind;
    rooms[key] = (rooms[key] ?? 0) + 1;
    if (ev.kind === 'token') newTokens++;
    if (ev.kind === 'binary') {
      const k = sig(ev.data); const b = (binSamples[k] ??= { count: 0, samples: [] });
      b.count++; if (b.samples.length < 5) b.samples.push(ev.data);
    }
  }
  if (s.samples.length < 3) s.samples.push(text.slice(0, 1500));
  stats.set(url, s);
});

// Перезагружаем/открываем страницу ПОСЛЕ подключения перехвата — иначе сокет уже создан и мы его не увидим
if (page.url().includes('axiom.trade')) await page.reload({ waitUntil: 'domcontentloaded' });
else await page.goto(config.axiomUrl, { waitUntil: 'domcontentloaded' });
console.log(`Пишу ${minutes} мин в ${dir} ... Не закрывай вкладку Axiom.`);

const save = async () => {
  const dom = await snapshotDom(page).catch(() => []);
  writeFileSync(`${dir}/dom-last.json`, JSON.stringify(dom, null, 1));
  writeFileSync(`${dir}/summary.json`, JSON.stringify({
    pageUrl: page.url(), pageTitle: await page.title().catch(() => '?'), domLinks: dom.length,
    newTokens, rooms, ...diag, streams: Object.fromEntries(stats),
  }, null, 2));
  writeFileSync(`${dir}/binary-samples.json`, JSON.stringify(binSamples, (_k, v) => v instanceof Uint8Array ? `<bin ${v.length}b>` : v, 1).slice(0, 3_000_000));
  console.log(`page=${page.url()} | ws создано: ${diag.wsCreated.length} | воркеров: ${diag.workers.length} | http json: ${Object.keys(diag.httpJson).length} | dom ссылок: ${dom.length} | новых токенов: ${newTokens} | бинарных типов: ${Object.keys(binSamples).length}`);
  console.table([...stats].map(([url, s]) => ({ src: s.source, url: url.slice(0, 60), frames: s.frames, binary: s.binary, tokens: s.tokens })));
};
setTimeout(save, 10_000);                 // первая диагностика через 10 сек
const timer = setInterval(save, 30_000);  // summary.json обновляется постоянно — можно прервать Ctrl+C
await new Promise(r => setTimeout(r, minutes * 60_000));
clearInterval(timer); await save();
console.log(`Готово. Пришли ${dir}/summary.json`);
await closeSession(ctx);
