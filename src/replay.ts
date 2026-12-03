// Прогон бумажной торговли по записи разведки + отчёт для настройки фильтров:
//   npm run replay -- recordings/<папка>/ws.jsonl
//   npm run replay -- recordings/<папка>/ws.jsonl --set filters.minHolders=20 --set strategy.confirmSec=30
// --set меняет config только на этот прогон (config.json не трогается).
// --json — тихий режим для sweep: без логов, в конце одна строка @@RESULT {...}.
// Время подменяется на время из записи, поэтому time stop и возраст токенов работают как вживую.
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
const sets: string[] = [];
let fileArg = '', quiet = false, devsArg = '';
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--set') sets.push(args[++i] ?? '');
  else if (a.startsWith('--set=')) sets.push(a.slice(6));
  else if (a === '--json') quiet = true;
  else if (a.startsWith('--profile=')) continue; // читается в infra/config.ts
  else if (a === '--devs') devsArg = resolve(args[++i] ?? '');
  else if (a.startsWith('--devs=')) devsArg = resolve(a.slice(7));
  else if (!fileArg) fileArg = a;
}
if (!fileArg) { console.error('Укажи файл: npm run replay -- recordings/<папка>/ws.jsonl'); process.exit(1); }
const file = resolve(fileArg);
const reportPath = resolve('replay-report.json');
const realLog = console.log;
if (quiet) { console.log = () => {}; console.warn = () => {}; console.error = () => {}; }

let now = Date.now(); const realNow = Date.now; Date.now = () => now;
process.chdir(mkdtempSync(`${tmpdir()}/axreplay-`)); // не трогаем реальные data/
// --devs data/devs.json — стартовать с накопленной репутацией девов. ВАЖНО: если devs.json собран
// по этой же записи, это подглядывание в будущее — результат стратегии dev будет завышен.
if (devsArg) { mkdirSync('data', { recursive: true }); copyFileSync(devsArg, 'data/devs.json'); }

// Сначала config и переопределения, потом модули, которые его читают
const { config } = await import('./infra/config.ts');
const parseVal = (v: string): unknown => { try { return JSON.parse(v); } catch { return v; } };
for (const s of sets) {
  const eq = s.indexOf('='); if (eq < 0) continue;
  const path = s.slice(0, eq).split('.'); let o: any = config;
  for (const k of path.slice(0, -1)) o = o[k] ??= {};
  o[path[path.length - 1]] = parseVal(s.slice(eq + 1));
}
const { parseAxiomFrame } = await import('./core/axiomAdapter.ts');
const { Engine } = await import('./core/engine.ts');
const { PaperBroker } = await import('./core/paperBroker.ts');
const { rejectReasons } = await import('./core/filters.ts');
const { score } = await import('./core/strategy.ts');
const e = new Engine('paper'); e.broker = new PaperBroker();
// «Что было после продажи»: следим за ценой postExitSec после закрытия позиции
const POST = (config.exits.postExitSec ?? 1800) * 1000;
type After = { symbol: string; reason: string; key: string; at: number; price: number; max: number; min: number; strategy?: string };
const afters: After[] = []; const afterBy = new Map<string, After[]>();
e.onClosed = (p, price) => { const a: After = { symbol: p.symbol, reason: p.closeReason ?? '?', key: (p.closeReason ?? '?').split(' x')[0].replace(/ \(.*$/, ''),
  at: now, price, max: 1, min: 1, strategy: p.strategy }; afters.push(a); afterBy.set(p.mint, [...(afterBy.get(p.mint) ?? []), a]); };

// --- аналитика ---
// Outcome — что было с ценой после момента входа: что наступило раньше, x1.5 или стоп.
type Outcome = { at: number; entry: number; score: number; stage?: string; value?: number; max: number; min: number; last: number; first?: 'tp' | 'sl' };
type Track = { symbol: string; reasons: Record<string, number>; pass?: Outcome; only: Record<string, Outcome> };
const tracks = new Map<string, Track>();
const tp = config.exits.takeProfits[0].x, sl = 1 - config.exits.stopLossPct / 100;
const newOutcome = (price: number, sc: number, value?: number): Outcome => ({ at: now, entry: price, score: sc, value, max: 1, min: 1, last: 1 });
function step(o: Outcome, price: number) {
  const x = price / o.entry;
  o.max = Math.max(o.max, x); o.min = Math.min(o.min, x); o.last = x;
  if (!o.first && x >= tp) o.first = 'tp';
  if (!o.first && x <= sl) o.first = 'sl';
}
function observe(mint: string) {
  const t = e.cache.get(mint); if (!t) return;
  if (t.priceUsd) for (const a of afterBy.get(mint) ?? []) if (now - a.at <= POST && now > a.at) {
    const x = t.priceUsd / a.price; a.max = Math.max(a.max, x); a.min = Math.min(a.min, x);
  }
  let tr = tracks.get(mint);
  if (!tr) { tr = { symbol: t.symbol, reasons: {}, only: {} }; tracks.set(mint, tr); }
  if (!t.priceUsd) { tr.reasons.price = (tr.reasons.price ?? 0) + 1; return; }
  if (tr.pass) step(tr.pass, t.priceUsd);
  for (const o of Object.values(tr.only)) step(o, t.priceUsd);
  if (tr.pass) return;
  const rr = rejectReasons(t);
  const keys = rr.map(r => r.split(' ')[0]);
  for (const k of keys) tr.reasons[k] = (tr.reasons[k] ?? 0) + 1;
  const sc = score(t).score;
  if (!rr.length) tr.pass = { ...newOutcome(t.priceUsd, sc), stage: t.stage ?? '?' };
  // Токен мешает ровно один фильтр — запоминаем момент: «что было бы, если ослабить только его»
  else if (keys.length === 1 && !tr.only[keys[0]]) tr.only[keys[0]] = newOutcome(t.priceUsd, sc, Number(rr[0].split(' ')[1]));
}

const { readLines } = await import('./infra/lines.ts');
let frames = 0, tokens = 0, lastTick = 0, firstT = 0;
for await (const l of readLines(file)) {
  let r: any; try { r = JSON.parse(l); } catch { continue; }
  now = r.t; frames++; firstT ||= r.t;
  if (r.src === 'http') continue;
  for (const ev of parseAxiomFrame(r.text, r.binary)) {
    if (ev.kind === 'token') { tokens++; await e.onToken(ev.token); observe(ev.token.mint); }
    if (ev.kind === 'migration') e.onMigration(ev.fromPair, ev.toPair);
  }
  if (now - lastTick > 2000) { await e.tick(); lastTick = now; }
  if (!quiet && frames % 200000 === 0) process.stderr.write(`\rкадров: ${frames}`);
}
if (!quiet && frames >= 200000) process.stderr.write('\n');
const minutes = (now - firstT) / 60000;
Date.now = realNow;

// --- сделки ---
let trades: any[] = [];
try { trades = readFileSync('data/trades.jsonl', 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { /* сделок не было */ }
const closed = trades.filter(t => t.side === 'sell' && t.pnl !== undefined);
const pnl = closed.reduce((a, t) => a + t.pnl, 0);
const wins = closed.filter(t => t.pnl > 0).length;
// Открытые позиции оцениваем по последней цене (с учётом потерь на выход), иначе их результат теряется
const cost = config.execution.slippagePct / 100 / 3;
const openValue = e.open().reduce((a, p) => { const t = e.cache.get(p.mint); const px = t?.priceUsd ?? p.entryPrice;
  return a + p.sizeSol * p.remainingPct / 100 * (px * (1 - cost)) / p.entryPrice; }, 0);
const equity = e.risk.s.balance + openValue;
const byStrat: Record<string, number> = {}; for (const t of closed) byStrat[t.strategy ?? 'momentum'] = +((byStrat[t.strategy ?? 'momentum'] ?? 0) + t.pnl).toFixed(4);
// Метрики «готов ли к живым деньгам»
let cum = 0, peak = 0, maxDD = 0, gw = 0, gl = 0;
for (const t of closed) { cum += t.pnl; peak = Math.max(peak, cum); maxDD = Math.max(maxDD, peak - cum); if (t.pnl > 0) gw += t.pnl; else gl -= t.pnl; }
const metrics = { fees: +(e.risk.s.feesSol ?? 0).toFixed(4), maxDD: +maxDD.toFixed(4), maxDDPct: +(maxDD / config.risk.startBalance * 100).toFixed(1),
  profitFactor: gl ? +(gw / gl).toFixed(2) : (gw ? 99 : 0), expectancy: closed.length ? +(cum / closed.length).toFixed(5) : 0,
  avgWin: wins ? +(gw / wins).toFixed(4) : 0, avgLoss: closed.length - wins ? +(gl / (closed.length - wins)).toFixed(4) : 0 };
const missed = afters.filter(a => a.max >= 2).length;
const summary = { byStrat, ...metrics, exitsMissed2x: missed, trades: closed.length, wins, pnl: +pnl.toFixed(4), balance: +e.risk.s.balance.toFixed(4), open: e.open().length,
  equity: +equity.toFixed(4), totalPnl: +(equity - config.risk.startBalance).toFixed(4) };

if (quiet) { realLog('@@RESULT ' + JSON.stringify({ sets, minutes: +minutes.toFixed(1), ...summary })); process.exit(0); }

// --- отчёт ---
const all = [...tracks.values()];
const noPrice = all.filter(t => !t.pass && Object.keys(t.reasons).length === 1 && t.reasons.price);
const priced = all.filter(t => !noPrice.includes(t));
const passed = priced.filter(t => t.pass);
const blockers: Record<string, number> = {};
for (const t of priced) if (!t.pass) { // главная причина = та, что встречалась чаще всего у этого токена
  const top = Object.entries(t.reasons).filter(([k]) => k !== 'price').sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'нет данных';
  blockers[top] = (blockers[top] ?? 0) + 1;
}
const median = (a: number[]) => { const s = a.filter(Number.isFinite).sort((x, y) => x - y); return s.length ? +s[Math.floor(s.length / 2)].toFixed(1) : null; };
const agg = (os: Outcome[]) => ({
  n: os.length, tpFirst: os.filter(o => o.first === 'tp').length, slFirst: os.filter(o => o.first === 'sl').length,
  none: os.filter(o => !o.first).length, avgMax: os.length ? +(os.reduce((a, o) => a + o.max, 0) / os.length).toFixed(2) : 0,
});
const bucket = (s: number) => `${Math.floor(s / 10) * 10}-${Math.floor(s / 10) * 10 + 9}`;
const byScore: Record<string, Outcome[]> = {};
for (const t of passed) (byScore[bucket(t.pass!.score)] ??= []).push(t.pass!);
const byStage: Record<string, Outcome[]> = {};
for (const t of passed) (byStage[t.pass!.stage ?? '?'] ??= []).push(t.pass!);
// Закрытые сделки по стадии: стадию берём из покупки
const buyStage = new Map<string, string>();
const tradeStage: Record<string, { trades: number; wins: number; pnl: number }> = {};
const tradeStrategy: Record<string, { trades: number; wins: number; pnl: number }> = {};
for (const t of trades) {
  if (t.side === 'buy') buyStage.set(t.mint, t.stage ?? '?');
  else if (t.pnl !== undefined) {
    for (const [k, tbl] of [[buyStage.get(t.mint) ?? '?', tradeStage], [t.strategy ?? 'momentum', tradeStrategy]] as const) {
      const a = (tbl[k] ??= { trades: 0, wins: 0, pnl: 0 }); a.trades++; if (t.pnl > 0) a.wins++; a.pnl = +(a.pnl + t.pnl).toFixed(4);
    }
  }
}
const onlyBy: Record<string, Outcome[]> = {};
for (const t of priced) if (!t.pass) for (const [k, o] of Object.entries(t.only)) (onlyBy[k] ??= []).push(o);

console.log(`\nЗапись: ${minutes.toFixed(0)} мин. Кадров: ${frames}, апдейтов токенов: ${tokens}, уникальных токенов: ${e.cache.map.size}`);
console.log(e.status());
console.log(`Сделок закрыто: ${summary.trades}, в плюсе: ${wins}, PnL закрытых: ${summary.pnl} SOL`);
console.log(`Итог с учётом открытых по последней цене: ${summary.totalPnl} SOL (equity ${summary.equity})`);
console.log(`Комиссии: ${metrics.fees} SOL | макс. просадка: ${metrics.maxDD} SOL (${metrics.maxDDPct}% депо) | profit factor: ${metrics.profitFactor} | средняя сделка: ${metrics.expectancy} SOL | ср. плюс ${metrics.avgWin} / ср. минус ${metrics.avgLoss}`);
if (closed.length >= 30) console.log(metrics.profitFactor >= 1.3 && metrics.maxDDPct < 40 ? '✅ По этой записи стратегия выглядит рабочей (PF ≥ 1.3, просадка < 40%). Подтверди на других записях.' : '❌ Для живых денег рано: нужно PF ≥ 1.3 и просадка < 40% депо на 30+ сделках.');
console.log(`\nНе попали в Pulse (нет цены, оценить нельзя): ${noPrice.length}`);
console.log(`Прошли фильтры: ${passed.length} из ${priced.length}`);
console.log('Главные причины отсева:'); console.table(Object.entries(blockers).sort((a, b) => b[1] - a[1]).map(([reason, tokens]) => ({ reason, tokens })));
console.log(`Если ослабить ОДИН фильтр (токену мешал только он). value — медианное значение в этот момент. TP=x${tp}, SL=x${sl.toFixed(2)}:`);
console.table(Object.entries(onlyBy).sort((a, b) => b[1].length - a[1].length)
  .map(([filter, os]) => ({ filter, ...agg(os), value: median(os.map(o => o.value!)) })));
console.log('Прошедшие фильтры, по стадии (newPairs / finalStretch / migrated):');
console.table(Object.entries(byStage).map(([stage, os]) => ({ stage, ...agg(os) })));
if (afters.length) {
  console.log(`Что было ПОСЛЕ продажи (${POST / 60000} мин). missed2x — монета потом выросла ещё в 2+ раза от цены выхода, saved — упала ещё на 30%+ (выход спас):`);
  const g: Record<string, After[]> = {}; for (const a of afters) (g[a.key] ??= []).push(a);
  console.table(Object.entries(g).map(([reason, as]) => ({ reason, n: as.length,
    missed2x: as.filter(a => a.max >= 2).length, saved: as.filter(a => a.min <= 0.7).length,
    medMaxAfter: median(as.map(a => a.max)), medMinAfter: median(as.map(a => a.min)) })));
  console.log('Если по причине выхода missed2x заметно больше saved — этот выход срабатывает слишком рано: ослабь его в exits.');
}
if (Object.keys(tradeStrategy).length) { console.log('Сделки по стратегии:'); console.table(Object.entries(tradeStrategy).map(([strategy, a]) => ({ strategy, ...a }))); }
console.log(e.narrativesStatus());
if (Object.keys(tradeStage).length) { console.log('Сделки по стадии:'); console.table(Object.entries(tradeStage).map(([stage, a]) => ({ stage, ...a }))); }
console.log('Прошедшие фильтры, по оценке:');
console.table(Object.entries(byScore).sort().map(([score, os]) => ({ score, ...agg(os) })));
if (passed.length + Object.values(onlyBy).flat().length < 30) console.log('⚠️ Выборка маленькая, выводы ненадёжны. Нужна запись подлиннее: npm run recon -- --min=120');

const out = (o: Outcome) => ({ stage: o.stage, score: o.score, value: o.value, max: +o.max.toFixed(2), min: +o.min.toFixed(2), last: +o.last.toFixed(2), first: o.first ?? null });
writeFileSync(reportPath, JSON.stringify({ minutes: +minutes.toFixed(1), frames, tokens: all.length, noPrice: noPrice.length, passed: passed.length, summary, sets,
  blockers, onlyBy: Object.fromEntries(Object.entries(onlyBy).map(([k, os]) => [k, agg(os)])),
  byScore: Object.fromEntries(Object.entries(byScore).map(([k, os]) => [k, agg(os)])),
  byStage: Object.fromEntries(Object.entries(byStage).map(([k, os]) => [k, agg(os)])), tradeStage, tradeStrategy,
  afterExit: afters.map(a => ({ ...a, max: +a.max.toFixed(2), min: +a.min.toFixed(2) })),
  passedTokens: passed.map(t => ({ symbol: t.symbol, ...out(t.pass!) })),
  oneFilterTokens: priced.filter(t => !t.pass).flatMap(t => Object.entries(t.only).map(([filter, o]) => ({ symbol: t.symbol, filter, ...out(o) }))),
  trades }, null, 2));
console.log(`\nОтчёт сохранён: ${reportPath}`);
