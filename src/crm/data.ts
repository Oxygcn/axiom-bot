// Данные для панели: читает файлы бота и ведёт CRM-надстройку.
// Бот — единственный писатель торгового состояния; панель пишет только заметки девов,
// списки white/black в config.json и очередь команд data/control.json.
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { config, profile } from '../infra/config.ts';
import { queueCommand, readCommands } from '../infra/control.ts';
import { DevTracker, type DevClass, type DevStats } from '../core/intel/devs.ts';
import type { Position } from '../core/types.ts';
import type { BotStatus, LivePosition } from '../infra/status.ts';

const DATA = 'data';
const NOTE_FILE = `${DATA}/crm-devs.json`;
export const ONLINE_MS = 15_000;

export type TradeRow = {
  t: number; side: 'buy' | 'sell' | 'add'; mode?: 'paper' | 'live';
  mint: string; symbol: string; sol?: number; price?: number; reason?: string;
  pnl?: number; strategy?: string; score?: number; reasons?: string[]; deployer?: string; stage?: string;
};
export type SignalRow = {
  t: number; mint: string; symbol: string; score: number; reasons: string[]; price: number;
  at: number; strategy?: string;
};
export type PositionView = LivePosition & { stale?: boolean };
export type DevNote = { note?: string; tags?: string[]; updatedAt?: number };
export type DevRow = DevStats & { tokens: number; lastSeen: number; symbols: string };
export type DevListItem = DevRow & { note: string; tags: string[] };

function ensureDir() {
  if (!existsSync(DATA)) mkdirSync(DATA, { recursive: true });
}

function writeAtomic(file: string, text: string) {
  ensureDir();
  writeFileSync(`${file}.tmp`, text);
  renameSync(`${file}.tmp`, file);
}

function readJson<T>(file: string, fallback: T): T {
  try {
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback;
  } catch {
    return fallback;
  }
}

function readJsonl<T>(file: string, limit = 20_000): T[] {
  try {
    if (!existsSync(file)) return [];
    const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
    const out: T[] = [];
    for (const line of lines.slice(-limit)) {
      try { out.push(JSON.parse(line)); } catch { /* битая строка не должна ронять панель */ }
    }
    return out;
  } catch {
    return [];
  }
}

export const loadTrades = () => readJsonl<TradeRow>(`${DATA}/trades.jsonl`);
export const loadSignals = () => readJsonl<SignalRow>(`${DATA}/signals.jsonl`);
export const loadPositions = () => readJson<Position[]>(`${DATA}/positions.json`, []);

export function readStatus(): BotStatus | null {
  const s = readJson<BotStatus | null>(`${DATA}/status.json`, null);
  return s && Number.isFinite(s.at) ? s : null;
}
export function statusOnline(s: BotStatus | null = readStatus()): boolean {
  return !!s && Date.now() - s.at < ONLINE_MS;
}

export type TradeStats = {
  closed: number; wins: number; losses: number; winrate: number;
  pnl: number; grossWin: number; grossLoss: number; profitFactor: number;
  avgTrade: number; avgWin: number; avgLoss: number; best: number; worst: number;
  buys: number; adds: number; sells: number;
};

export function tradeStats(trades: TradeRow[]): TradeStats {
  const closed = trades.filter(t => t.side === 'sell' && Number.isFinite(t.pnl));
  const pnls = closed.map(t => t.pnl as number);
  const wins = pnls.filter(p => p > 0), losses = pnls.filter(p => p < 0);
  const grossWin = wins.reduce((a, b) => a + b, 0);
  const grossLoss = Math.abs(losses.reduce((a, b) => a + b, 0));
  return {
    closed: closed.length, wins: wins.length, losses: losses.length,
    winrate: closed.length ? wins.length / closed.length * 100 : 0,
    pnl: pnls.reduce((a, b) => a + b, 0),
    grossWin, grossLoss,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : (grossWin > 0 ? Infinity : 0),
    avgTrade: closed.length ? pnls.reduce((a, b) => a + b, 0) / closed.length : 0,
    avgWin: wins.length ? grossWin / wins.length : 0,
    avgLoss: losses.length ? -grossLoss / losses.length : 0,
    best: pnls.length ? Math.max(...pnls) : 0,
    worst: pnls.length ? Math.min(...pnls) : 0,
    buys: trades.filter(t => t.side === 'buy').length,
    adds: trades.filter(t => t.side === 'add').length,
    sells: trades.filter(t => t.side === 'sell').length,
  };
}

const dayKey = (t: number) => new Date(t).toISOString().slice(0, 10);

function dailyPnl(trades: TradeRow[], days = 14) {
  const map = new Map<string, { pnl: number; trades: number }>();
  for (const t of trades) {
    if (t.side !== 'sell' || !Number.isFinite(t.pnl)) continue;
    const k = dayKey(t.t);
    const row = map.get(k) ?? { pnl: 0, trades: 0 };
    row.pnl += t.pnl as number; row.trades++;
    map.set(k, row);
  }
  const out: { day: string; pnl: number; trades: number }[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const k = dayKey(Date.now() - i * 86_400_000);
    const row = map.get(k) ?? { pnl: 0, trades: 0 };
    out.push({ day: k, pnl: row.pnl, trades: row.trades });
  }
  return out;
}

function byStrategy(trades: TradeRow[]) {
  const map = new Map<string, { strategy: string; buys: number; sells: number; closed: number; wins: number; pnl: number }>();
  for (const t of trades) {
    const name = t.strategy ?? 'momentum';
    const row = map.get(name) ?? { strategy: name, buys: 0, sells: 0, closed: 0, wins: 0, pnl: 0 };
    if (t.side === 'buy' || t.side === 'add') row.buys++;
    if (t.side === 'sell') { row.sells++; if (Number.isFinite(t.pnl)) { row.closed++; row.pnl += t.pnl as number; if ((t.pnl as number) > 0) row.wins++; } }
    map.set(name, row);
  }
  return [...map.values()].map(r => ({ ...r, winrate: r.closed ? r.wins / r.closed * 100 : 0 }))
    .sort((a, b) => b.pnl - a.pnl);
}

function storedOpen(p: Position): PositionView {
  const invested = p.investedSol ?? p.sizeSol;
  const value = p.sizeSol * p.remainingPct / 100;
  const pnl = p.realizedSol + value - invested;
  return {
    id: p.id, mint: p.mint, symbol: p.symbol, strategy: p.strategy ?? 'momentum', planLabel: p.plan?.label,
    entryPrice: p.entryPrice, price: p.entryPrice, x: 1, peakX: p.entryPrice ? p.peakPrice / p.entryPrice : 0,
    remainingPct: p.remainingPct, investedSol: invested, realizedSol: p.realizedSol,
    valueSol: value, pnlSol: pnl, pnlPct: invested ? pnl / invested * 100 : 0,
    ageSec: Math.round((Date.now() - p.openedAt) / 1000), tpHit: p.tpHit, adds: p.adds ?? 0,
    openedAt: p.openedAt, stale: true,
  };
}

export function overview() {
  const status = readStatus();
  const online = statusOnline(status);
  const risk = readJson<any>(`${DATA}/risk.json`, { balance: 0, dayStartBalance: 0, day: '' });
  const positions = loadPositions();
  const trades = loadTrades();
  const signals = loadSignals();
  const openStored = positions.filter(p => !p.closed);
  const openPositions: PositionView[] = online && status ? status.positions : openStored.map(storedOpen);
  const equity = online && status ? status.equity : risk.balance + openStored.reduce((a, p) => a + p.sizeSol * p.remainingPct / 100, 0);
  const dayStart = risk.dayStartBalance || risk.balance || 0;
  const devs = devData();
  const since24 = Date.now() - 86_400_000;
  return {
    online, statusAt: status?.at ?? null, status,
    mode: status?.mode ?? (trades.at(-1)?.mode ?? 'paper'),
    halted: online ? !!status?.halted : !!risk.halted,
    hardStop: online ? !!status?.hardStop : !!risk.hardStop,
    pauseUntil: online ? (status?.pauseUntil ?? 0) : (risk.pauseUntil ?? 0),
    balance: online && status ? status.balance : (risk.balance ?? 0),
    equity, equityIsLive: online,
    dayPnlPct: dayStart ? (equity / dayStart - 1) * 100 : 0,
    dayDD: online && status ? status.dayDD : (dayStart ? (1 - equity / dayStart) * 100 : 0),
    feesSol: online && status ? status.feesSol : (risk.feesSol ?? 0),
    lossStreak: online ? (status?.lossStreak ?? 0) : (risk.lossStreak ?? 0),
    startBalance: risk.startBalance ?? null,
    dayStartBalance: dayStart,
    openCount: openPositions.length,
    positionsTotal: positions.length,
    stats: tradeStats(trades),
    byStrategy: byStrategy(trades),
    byDay: dailyPnl(trades),
    openPositions,
    recentTrades: trades.slice(-10).reverse(),
    counts: {
      devs: devs?.rows.length ?? 0,
      devTokens: devs ? devs.rows.reduce((a, r) => a + r.tokens, 0) : 0,
      signals24h: signals.filter(s => s.t >= since24).length,
      signalsTotal: signals.length,
      tradesTotal: trades.length,
    },
  };
}

export function positionsView(scope: 'open' | 'closed', limit = 200) {
  const status = readStatus();
  const online = statusOnline(status);
  const stored = loadPositions();
  if (scope === 'open') {
    const items = online && status ? status.positions : stored.filter(p => !p.closed).map(storedOpen);
    return { online, items, at: status?.at ?? null };
  }
  const trades = loadTrades();
  const closedAt = new Map<string, number>();
  for (const t of trades) if (t.side === 'sell') closedAt.set(t.mint, Math.max(closedAt.get(t.mint) ?? 0, t.t));
  const items = stored.filter(p => p.closed).sort((a, b) => b.openedAt - a.openedAt).slice(0, limit).map(p => {
    const invested = p.investedSol ?? p.sizeSol;
    const pnl = p.realizedSol - invested - (p.feesSol ?? 0);
    return { ...p, invested, pnl, pnlPct: invested ? pnl / invested * 100 : 0, closedAt: closedAt.get(p.mint) ?? null };
  });
  return { online, items, at: status?.at ?? null };
}

export function listTrades(o: { limit?: number; offset?: number; side?: string; strategy?: string; q?: string; days?: number }) {
  const now = Date.now();
  const q = (o.q ?? '').trim().toLowerCase();
  const filtered = loadTrades().filter(t => {
    if (o.side && t.side !== o.side) return false;
    if (o.strategy && (t.strategy ?? 'momentum') !== o.strategy) return false;
    if (o.days && o.days > 0 && now - t.t > o.days * 86_400_000) return false;
    if (q && !`${t.symbol ?? ''} ${t.mint ?? ''} ${t.reason ?? ''}`.toLowerCase().includes(q)) return false;
    return true;
  }).reverse();
  const offset = Math.max(0, o.offset ?? 0);
  const limit = Math.min(500, Math.max(1, o.limit ?? 100));
  return { total: filtered.length, offset, limit, items: filtered.slice(offset, offset + limit) };
}

export function listSignals(limit = 150) {
  return loadSignals().reverse().slice(0, Math.min(500, Math.max(1, limit)));
}

// ---- Девы (контакты CRM) ----------------------------------------------------

const isSuccess = (d: { maxMcap: number; migrated: boolean }) =>
  d.migrated || d.maxMcap >= (config.devs?.successMcapSol ?? 300);

let devCache: { mtime: number; tracker: DevTracker; rows: DevRow[] } | null = null;

function devData(): { tracker: DevTracker; rows: DevRow[] } | null {
  const file = `${DATA}/devs.json`;
  if (!existsSync(file)) return null;
  const mtime = statSync(file).mtimeMs;
  if (devCache && devCache.mtime === mtime) return devCache;
  const tracker = new DevTracker();
  const now = Date.now();
  const rows: DevRow[] = Object.entries(tracker.devs).map(([addr, rec]) => {
    const st = tracker.stats(addr, undefined, now)!;
    let lastSeen = 0;
    const syms: { s: string; t: number }[] = [];
    for (const d of Object.values(rec.tokens)) {
      if (d.last > lastSeen) lastSeen = d.last;
      if (d.symbol && d.symbol !== '?') syms.push({ s: d.symbol, t: d.last });
    }
    syms.sort((a, b) => b.t - a.t);
    return { ...st, tokens: Object.keys(rec.tokens).length, lastSeen, symbols: syms.slice(0, 4).map(x => x.s).join(' ') };
  });
  devCache = { mtime, tracker, rows };
  return devCache;
}

export function loadNotes(): Record<string, DevNote> {
  return readJson<Record<string, DevNote>>(NOTE_FILE, {});
}

export function saveDevNote(addr: string, patch: { note?: string; tags?: string[] }) {
  const all = loadNotes();
  const note = (patch.note ?? '').slice(0, 4000);
  const tags = (patch.tags ?? []).map(t => String(t).trim().slice(0, 24)).filter(Boolean).slice(0, 10);
  if (!note.trim() && !tags.length) delete all[addr];
  else all[addr] = { note, tags, updatedAt: Date.now() };
  writeAtomic(NOTE_FILE, JSON.stringify(all, null, 2) + '\n');
  return all[addr] ?? { note: '', tags: [] };
}

export function listDevs(o: { q?: string; cls?: string; sort?: string; dir?: string; limit?: number; offset?: number; hasNote?: boolean }) {
  const data = devData();
  const empty = { white: 0, black: 0, good: 0, bad: 0, serial: 0, unknown: 0 };
  if (!data) return { total: 0, items: [], counts: { all: 0, ...empty }, limit: 0, offset: 0 };
  const notes = loadNotes();
  const counts: Record<DevClass | 'all', number> = { all: data.rows.length, ...empty };
  let rows: DevListItem[] = data.rows.map(r => {
    counts[r.cls]++;
    const n = notes[r.addr];
    return { ...r, note: n?.note ?? '', tags: n?.tags ?? [] };
  });
  const q = (o.q ?? '').trim().toLowerCase();
  if (q) rows = rows.filter(r => r.addr.toLowerCase().includes(q) || r.symbols.toLowerCase().includes(q)
    || r.note.toLowerCase().includes(q) || r.tags.join(' ').toLowerCase().includes(q));
  if (o.cls && o.cls !== 'all') {
    const set = new Set(o.cls.split(',').filter(Boolean));
    rows = rows.filter(r => set.has(r.cls));
  }
  if (o.hasNote) rows = rows.filter(r => r.note || r.tags.length);
  const key = o.sort ?? 'recent';
  const val = (r: DevListItem): number => key === 'launches' ? r.launches
    : key === 'success' ? r.success
    : key === 'rate' ? r.rate
    : key === 'rugs' ? r.rugs
    : key === 'bestMcap' ? r.bestMcap
    : key === 'peak' ? (r.medianPeakX ?? 0)
    : key === 'launches24h' ? r.launches24h
    : r.lastSeen;
  const dir = o.dir === 'asc' ? 1 : -1;
  rows.sort((a, b) => (val(a) - val(b)) * dir);
  const total = rows.length;
  const offset = Math.max(0, o.offset ?? 0);
  const limit = Math.min(200, Math.max(1, o.limit ?? 50));
  return { total, items: rows.slice(offset, offset + limit), counts, limit, offset };
}

export function devDetail(addr: string) {
  const data = devData();
  const stat = data?.tracker.stats(addr) ?? null;
  const rec = data?.tracker.devs[addr];
  const notes = loadNotes()[addr] ?? {};
  const tokens = Object.entries(rec?.tokens ?? {}).map(([mint, d]) => ({ mint, ...d, success: isSuccess(d) }))
    .sort((a, b) => b.last - a.last).slice(0, 300);
  const trades = loadTrades().filter(t => t.deployer === addr).reverse().slice(0, 50);
  return {
    addr, stat, tokens, trades,
    note: notes.note ?? '', tags: notes.tags ?? [],
    whitelisted: (config.devs?.whitelist ?? []).includes(addr),
    blacklisted: (config.devs?.blacklist ?? []).includes(addr),
  };
}

/** Ручной список девов: пишется и в память панели, и в config.json (источник для бота), боту ставится reload. */
export function setDevClass(addr: string, cls: 'white' | 'black' | 'auto') {
  const devs: any = ((config as any).devs ??= {});
  const white = new Set<string>(devs.whitelist ?? []);
  const black = new Set<string>(devs.blacklist ?? []);
  white.delete(addr); black.delete(addr);
  if (cls === 'white') white.add(addr);
  if (cls === 'black') black.add(addr);
  devs.whitelist = [...white]; devs.blacklist = [...black];
  const raw = JSON.parse(readFileSync('config.json', 'utf8'));
  raw.devs ??= {};
  raw.devs.whitelist = devs.whitelist;
  raw.devs.blacklist = devs.blacklist;
  writeAtomic('config.json', JSON.stringify(raw, null, 2) + '\n');
  devCache = null;
  queueCommand('reload');
  return { whitelist: devs.whitelist.length, blacklist: devs.blacklist.length };
}

// ---- Настройки и команды ----------------------------------------------------

export function configView() {
  const strat = Object.entries(config.strategies ?? {})
    .filter(([k]) => !k.startsWith('_'))
    .map(([name, s]: [string, any]) => ({
      name, enabled: s.enabled !== false, minScore: s.minScore, confirmSec: s.confirmSec,
      positionPct: s.positionPct, maxOpen: s.maxOpen,
    }));
  return {
    profile: profile || null,
    risk: config.risk,
    exits: config.exits,
    execution: { feePct: config.execution.feePct, feePerTxSol: config.execution.feePerTxSol, slippagePct: config.execution.slippagePct },
    strategies: strat,
    devs: {
      successMcapSol: config.devs?.successMcapSol, goodMinSuccess: config.devs?.goodMinSuccess,
      goodMinRate: config.devs?.goodMinRate, badMinFinished: config.devs?.badMinFinished,
      maxLaunches24h: config.devs?.maxLaunches24h, banBad: config.devs?.banBad, banSerial: config.devs?.banSerial,
      whitelist: config.devs?.whitelist ?? [], blacklist: config.devs?.blacklist ?? [],
    },
    telegram: { enabled: !!config.telegram?.enabled },
  };
}

export function controlView() {
  const status = readStatus();
  const online = statusOnline(status);
  const cmds = readCommands().cmds.slice(-25).reverse();
  const log = readJsonl<any>(`${DATA}/control-log.jsonl`, 50).reverse();
  return { online, status, commands: cmds, log };
}

export function exportTradesCsv(): string {
  const cols = ['t', 'side', 'mode', 'symbol', 'mint', 'strategy', 'sol', 'price', 'pnl', 'reason', 'deployer'];
  const rows = loadTrades().map(t => cols.map(c => {
    const v = (t as any)[c];
    const s = v === undefined || v === null ? '' : String(v);
    return /[",\n;]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  }).join(','));
  const head = ['время', 'сторона', 'режим', 'тикер', 'mint', 'стратегия', 'SOL', 'цена', 'PnL', 'причина', 'дев'].join(',');
  return '\uFEFF' + [head, ...rows].join('\r\n');
}
