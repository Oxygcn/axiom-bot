// Проверка стратегии early по записи: насколько рано и насколько точно она находит монеты, которые потом летят.
//   npm run early-scan -- recordings/<папка>/ws.jsonl [--set strategies.early.ignition.minFlow20=0.55 ...]
//   [--latency=8] [--lost=60] [--horizon=20] [--runner=3]
// Честный замер (v2):
//  • вход не по цене сигнала, а по первой цене через latency секунд (подтверждение + клики в UI);
//  • стоп — как в боте: после slGraceSec, держится slConfirmSec, сразу при уходе глубже slDeepPct / hardStopPct;
//    для dip — стоп из плана (под минимумом);
//  • исход «lost»: апдейты по монете прекратились (ушла из колонок Pulse) до тейка/стопа — судьбу не знаем.
//    Раньше такие сигналы выглядели как «ни тейк, ни стоп» с ценой около входа;
//  • базлайн: «случайный» вход в каждую монету при первом попадании в те же грубые рамки (стадия, возраст, mcap,
//    антискам-фильтры). Если сигналы не лучше базлайна — фильтры ничего не дают;
//  • причины пропуска ракет — отдельно для ignition и dip (раньше dip-причина «не было импульса» забивала всё).
// Сделок и комиссий здесь нет — только качество входов. Деньги считает npm run replay.
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';

const args = process.argv.slice(2); const sets: string[] = []; let fileArg = '';
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--set') sets.push(args[++i] ?? ''); else if (a.startsWith('--set=')) sets.push(a.slice(6));
  else if (a.startsWith('--')) continue; else if (!fileArg) fileArg = a;
}
if (!fileArg) { console.error('Укажи файл: npm run early-scan -- recordings/<папка>/ws.jsonl'); process.exit(1); }
const num = (name: string, def: number) => { const v = args.find(a => a.startsWith(`--${name}=`)); return v ? Number(v.slice(name.length + 3)) : def; };
const file = resolve(fileArg), reportPath = resolve('early-report.json');
let now = 0; Date.now = () => now;
process.chdir(mkdtempSync(`${tmpdir()}/axearly-`));
const { config } = await import('./infra/config.ts');
const parseVal = (v: string): unknown => { try { return JSON.parse(v); } catch { return v; } };
for (const s of sets) { const eq = s.indexOf('='); if (eq < 0) continue; const path = s.slice(0, eq).split('.'); let o: any = config;
  for (const k of path.slice(0, -1)) o = o[k] ??= {}; o[path[path.length - 1]] = parseVal(s.slice(eq + 1)); }
const { parseAxiomFrame, pulse } = await import('./core/axiomAdapter.ts');
const { TokenCache } = await import('./core/normalizer.ts');
const { StateAnalyzer } = await import('./core/analysis/state.ts');
const { DevTracker } = await import('./core/intel/devs.ts');
const { NarrativeTracker } = await import('./core/intel/narratives.ts');
const { rejectReasons } = await import('./core/filters.ts');
const { earlyCheck } = await import('./core/strategies/early.ts');
const { planExits } = await import('./core/exitPlan.ts');
const ec = config.strategies.early, ex = { ...config.exits, ...(ec.exits ?? {}) }, ig = ec.ignition ?? {};
const TP = ex.takeProfits[0].x, HOR = num('horizon', 20) * 60000, RUNNER = num('runner', 3);
const LAT = num('latency', (ec.confirmSec ?? 0) + 5) * 1000;  // подтверждение в боте + клики в браузере
const LOST = num('lost', 60) * 1000;                          // столько без апдейтов = данные потеряны
const GRACE = (ex.slGraceSec ?? 0) * 1000, CONF = (ex.slConfirmSec ?? 0) * 1000;
const cache = new TokenCache(), A = new StateAnalyzer(), devs = new DevTracker(), narr = new NarrativeTracker();

type Outcome = 'tp' | 'sl' | 'lost' | 'open' | 'nofill';
/** Вход (сигнал или базлайн): ждём исполнения через LAT, дальше следим за тейком/стопом как бот */
type Probe = { kind: string; score: number; at: number; sigPx: number; fromStart: number; reasons: string[]; stopPct: number;
  fillAt?: number; entry?: number; max: number; min: number; first?: 'tp' | 'sl'; firstAt?: number; slSince?: number; lastAt: number; outcome?: Outcome };
type Tr = { symbol: string; mint: string; born: boolean; start: number; max: number; x2At?: number; firstAt: number; lastAt: number;
  sig?: Probe; base?: Probe; rejBeforeX2: Record<string, number>; rej: Record<string, number> };
const tr = new Map<string, Tr>();
const key = (r: string) => r.replace(/ \d.*$/, '');
const mkProbe = (kind: string, score: number, px: number, fromStart: number, reasons: string[], stopPct: number): Probe =>
  ({ kind, score, at: now, sigPx: px, fromStart, reasons, stopPct, max: 1, min: 1, lastAt: now });
function feed(p: Probe, px: number) {
  if (p.outcome) return;
  if (now - p.at > HOR + LAT) { p.outcome = p.first ?? (p.entry === undefined ? 'nofill' : 'open'); return; } // горизонт вышел, данные были
  if (p.entry === undefined) { if (now - p.at >= LAT) { p.entry = px; p.fillAt = now; } p.lastAt = now; return; }
  p.lastAt = now;
  const x = px / p.entry; p.max = Math.max(p.max, x); p.min = Math.min(p.min, x);
  if (p.first) return;
  if (x >= TP) { p.first = 'tp'; p.firstAt = now; return; }
  const slX = 1 - p.stopPct / 100, deepX = 1 - (p.stopPct + (ex.slDeepPct ?? 15)) / 100, hardX = ex.hardStopPct ? 1 - ex.hardStopPct / 100 : 0;
  if (x <= hardX || (now - p.fillAt! >= GRACE && x <= deepX)) { p.first = 'sl'; p.firstAt = now; return; }
  if (now - p.fillAt! >= GRACE && x <= slX) { p.slSince ??= now; if (now - p.slSince >= CONF) { p.first = 'sl'; p.firstAt = now; } }
  else p.slSince = undefined;
}
// разрыв в апдейтах ≥ LOST до тейка/стопа = данные потеряны (монета ушла из Pulse)
function gap(p: Probe) { if (!p.outcome && !p.first && now - p.lastAt >= LOST && now - p.at <= HOR + LAT) p.outcome = p.entry === undefined ? 'nofill' : 'lost'; }

let frames = 0, firstT = 0;
const stopFor = (kind: string, stopPx: number | undefined, px: number) =>
  planExits({ mint: '', symbol: '', score: 0, reasons: [], price: px, at: now, strategy: 'early', meta: { early: { kind, stopPx } } })?.stopLossPct ?? ex.stopLossPct;
for await (const l of (await import('./infra/lines.ts')).readLines(file)) {
  let r: any; try { r = JSON.parse(l); } catch { continue; }
  now = r.t; frames++; firstT ||= r.t; if (r.src === 'http') continue;
  if (frames % 2000 === 0) for (const s of tr.values()) { if (s.sig) gap(s.sig); if (s.base) gap(s.base); }
  for (const ev of parseAxiomFrame(r.text, r.binary)) {
    if (ev.kind === 'migration') { for (const t of cache.map.values()) if (t.pair === ev.fromPair) { t.migrated = true; t.pair = ev.toPair; } continue; }
    if (ev.kind !== 'token') continue;
    const t = cache.upsert(ev.token); devs.observe(t); narr.observe(t); A.observe(t);
    if (!t.priceUsd) continue;
    const L = A.life(t.mint)!;
    let s = tr.get(t.mint);
    if (!s) { s = { symbol: t.symbol, mint: t.mint, born: L.ageAtFirst <= (ec.maxAgeAtFirstSec ?? 240), start: L.firstPrice, max: 1, firstAt: now, lastAt: now, rejBeforeX2: {}, rej: {} }; tr.set(t.mint, s); }
    s.symbol = t.symbol; s.lastAt = now;
    const x = t.priceUsd / s.start; s.max = Math.max(s.max, x); if (!s.x2At && x >= 2) s.x2At = now;
    for (const p of [s.sig, s.base]) if (p) { gap(p); feed(p, t.priceUsd); }
    if (!s.born || devs.banned(t)) continue;
    const seenSec = (now - L.firstAt) / 1000;
    const fr = rejectReasons(t, ec.filters);
    // базлайн: первая точка, где монета просто попала в рамки ignition по стадии/возрасту/mcap и прошла антискам
    if (!s.base && !fr.length && (ig.stages ?? ['newPairs']).includes(t.stage ?? '') && seenSec >= (ig.minSeenSec ?? 0) && seenSec <= (ig.maxSeenSec ?? 300)
      && t.mcap >= (ig.minMcapSol ?? 33) && t.mcap <= (ig.maxMcapSol ?? 75))
      s.base = mkProbe('base', 0, t.priceUsd, x, [], ex.stopLossPct);
    if (s.sig) continue;
    let why: string[] = [];
    if (fr.length) why = fr.map(f => 'фильтр: ' + f.split(' ')[0]);
    else {
      const c = earlyCheck(t, { devs, narratives: narr, now, analyzer: A });
      if ('reject' in c) why = c.reject.split('; ').map(p => key(p));
      else {
        const min = c.kind === 'dip' ? (ec.dip?.minScore ?? ec.minScore) : (ec.ignition?.minScore ?? ec.minScore);
        if (c.score < min) why = [`${c.kind}: score < ${min}`];
        else s.sig = mkProbe(c.kind, c.score, t.priceUsd, x, c.reasons, c.kind === 'dip' ? stopFor('dip', c.stopPx, t.priceUsd) : ex.stopLossPct);
      }
    }
    for (const w of why) { s.rej[w] = (s.rej[w] ?? 0) + 1; if (!s.x2At) s.rejBeforeX2[w] = (s.rejBeforeX2[w] ?? 0) + 1; }
  }
}
const minutes = (now - firstT) / 60000;
for (const s of tr.values()) for (const p of [s.sig, s.base]) if (p && !p.outcome) {
  gap(p);
  if (!p.outcome) p.outcome = p.first ?? (p.entry === undefined ? 'nofill' : now - p.lastAt >= LOST ? 'lost' : 'open');
}
const all = [...tr.values()], born = all.filter(t => t.born), sigs = born.filter(t => t.sig);
const runners = born.filter(t => t.max >= RUNNER);
const med = (a: number[]) => { const s = a.filter(Number.isFinite).sort((x, y) => x - y); return s.length ? +s[Math.floor(s.length / 2)].toFixed(2) : null; };
const pct = (a: number, b: number) => b ? Math.round(a / b * 100) : 0;
const agg = (ps: Probe[]) => { const f = ps.filter(p => p.entry !== undefined);
  return { n: ps.length, 'tp%': pct(ps.filter(p => p.outcome === 'tp').length, ps.length), 'sl%': pct(ps.filter(p => p.outcome === 'sl').length, ps.length),
    'lost%': pct(ps.filter(p => p.outcome === 'lost' || p.outcome === 'nofill').length, ps.length), 'open%': pct(ps.filter(p => p.outcome === 'open').length, ps.length),
    'x2%': pct(f.filter(p => p.max >= 2).length, ps.length), medMax: med(f.map(p => p.max)), medMin: med(f.map(p => p.min)),
    'проск.%': med(f.map(p => (p.entry! / p.sigPx - 1) * 100)), medFromStart: med(ps.map(p => p.fromStart)) }; };
console.log(`\nЗапись: ${minutes.toFixed(0)} мин, кадров ${frames}. Монет с ценой: ${all.length}, увидели с рождения: ${born.length}`);
console.log(`Тейк x${TP}, стоп −${ex.stopLossPct}% (grace ${ex.slGraceSec ?? 0}с, подтверждение ${ex.slConfirmSec ?? 0}с), вход через ${LAT / 1000}с после сигнала, ` +
  `данные потеряны = ${LOST / 1000}с без апдейтов, горизонт ${HOR / 60000} мин, «ракета» = x${RUNNER}+ от старта\n`);

// 1) Сколько монета живёт в данных: если медиана — пара минут, большая часть «ни тейк, ни стоп» — это потеря данных
const life = (g: Tr[]) => ({ n: g.length, 'медиана, с': med(g.map(t => (t.lastAt - t.firstAt) / 1000)), 'пропали <3 мин, %': pct(g.filter(t => t.lastAt - t.firstAt < 180000 && now - t.lastAt > LOST).length, g.length) });
const byList: Record<string, Tr[]> = {}, rowOf = new Map([...pulse.rows.values()].map(r => [String(r.data[config.pulse.fields.mint]), r]));
for (const t of born) { const row = rowOf.get(t.mint); const k = row ? `${row.stage}→${row.list}` : '?'; (byList[k] ??= []).push(t); }
console.log('Сколько монета остаётся в данных (от первого до последнего апдейта), по стадии → где сейчас:');
console.table(Object.fromEntries(Object.entries(byList).sort((a, b) => b[1].length - a[1].length).slice(0, 8).map(([k, g]) => [k, life(g)])));

// 2) Сигналы против базлайна
const bases = born.filter(t => t.base).map(t => t.base!);
console.log('Сигналы early против базлайна («случайный» вход в те же рамки):');
console.table({ ignition: agg(sigs.filter(t => t.sig!.kind === 'ignition').map(t => t.sig!)), dip: agg(sigs.filter(t => t.sig!.kind === 'dip').map(t => t.sig!)),
  'все сигналы': agg(sigs.map(t => t.sig!)), 'базлайн': agg(bases) });
const caught = runners.filter(t => t.sig);
console.log(`Ракет: ${runners.length}, поймано: ${caught.length} (${pct(caught.length, runners.length)}%). ` +
  `Медиана: вход на x${med(caught.map(t => t.sig!.fromStart)) ?? '—'} от старта, пик ракеты x${med(caught.map(t => t.max)) ?? '—'}`);
const precision = pct(sigs.filter(t => t.max >= RUNNER).length, sigs.length), basePrec = pct(born.filter(t => t.base && t.max >= RUNNER).length, bases.length);
console.log(`Точность: из ${sigs.length} сигналов ракетами стали ${sigs.filter(t => t.max >= RUNNER).length} (${precision}%), у базлайна ${basePrec}%`);
console.log(`Сигналов в час: ${(sigs.length / Math.max(1, minutes) * 60).toFixed(1)}`);

console.log('\nСигналы:');
console.table(sigs.sort((a, b) => a.sig!.at - b.sig!.at).map(t => { const g = t.sig!; return { symbol: t.symbol, kind: g.kind, score: g.score, входОтСтарта: +g.fromStart.toFixed(2),
  'проск.%': g.entry ? +((g.entry / g.sigPx - 1) * 100).toFixed(1) : null, maxПосле: +g.max.toFixed(2), minПосле: +g.min.toFixed(2), исход: g.outcome,
  'данные, с': g.fillAt ? Math.round((g.lastAt - g.fillAt) / 1000) : 0, пикОтСтарта: +t.max.toFixed(2) }; }));

// 3) Почему пропустили ракеты — главная причина ДО x2 отдельно по каждой ветке
const topBy = (rec: Record<string, number>, prefix: string) => Object.entries(rec).filter(([k]) => k.startsWith(prefix)).sort((a, b) => b[1] - a[1])[0]?.[0]?.slice(prefix.length) ?? '—';
const missed = runners.filter(t => !t.sig);
const missedRows = missed.map(t => ({ symbol: t.symbol, mint: t.mint, peak: +t.max.toFixed(2), общее: topBy(t.rejBeforeX2, 'общее: '), фильтр: topBy(t.rejBeforeX2, 'фильтр: '),
  ignition: topBy(t.rejBeforeX2, 'ignition: '), dip: topBy(t.rejBeforeX2, 'dip: '), reasons: t.rejBeforeX2 }));
if (missed.length) {
  const cnt = (k: 'ignition' | 'dip' | 'общее' | 'фильтр') => Object.entries(missedRows.reduce((a: Record<string, number>, r) => { a[r[k]] = (a[r[k]] ?? 0) + 1; return a; }, {})).sort((a, b) => b[1] - a[1]).slice(0, 8);
  console.log(`\nПропущенные ракеты (${missed.length}) — главная причина до x2 от старта:`);
  for (const k of ['ignition', 'dip', 'общее', 'фильтр'] as const) console.log(`  ${k}: ${cnt(k).map(([r, n]) => `${r} ${n}`).join(', ')}`);
}
// 4) Какой порог режет больше всего монет — по веткам
const block: Record<string, number> = {}; for (const t of born.filter(t => !t.sig)) for (const k of Object.keys(t.rej)) block[k] = (block[k] ?? 0) + 1;
const blockTop = (prefix: string) => Object.entries(block).filter(([k]) => k.startsWith(prefix)).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([reason, coins]) => ({ reason, coins }));
console.log('\nСколько монет хоть раз упёрлись в причину (без сигнала):');
console.table([...blockTop('ignition: '), ...blockTop('dip: '), ...blockTop('общее: '), ...blockTop('фильтр: '), ...blockTop('ignition: score'), ...blockTop('dip: score')]
  .filter((r, i, a) => a.findIndex(x => x.reason === r.reason) === i));
if (sigs.length < 30) console.log('⚠️ Сигналов меньше 30 — выводы ненадёжны. Нужна запись подлиннее: npm run recon -- --min=120');
writeFileSync(reportPath, JSON.stringify({ minutes: +minutes.toFixed(1), sets, latencySec: LAT / 1000, lostSec: LOST / 1000, born: born.length, runners: runners.length, caught: caught.length,
  precision, baselinePrecision: basePrec, summary: { signals: agg(sigs.map(t => t.sig!)), baseline: agg(bases) },
  dataLife: Object.fromEntries(Object.entries(byList).map(([k, g]) => [k, life(g)])),
  signals: sigs.map(t => ({ symbol: t.symbol, mint: t.mint, peakFromStart: +t.max.toFixed(2), ...t.sig, slSince: undefined })),
  missedRunners: missedRows, blockers: block }, null, 2));
console.log(`\nОтчёт: ${reportPath}`);
