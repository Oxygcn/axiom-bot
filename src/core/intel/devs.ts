// Репутация девов (deployer-кошельков).
// Бот сам копит историю: для каждого дева — какие токены он запускал и чем они кончились
// (миграция / дошёл до successMcapSol / дев слил свою долю / просто умер).
// История живёт в data/devs.json и растёт между запусками — чем дольше бот работает, тем точнее.
// Засеять историю по старым записям: npm run intel -- recordings/<папка>/ws.jsonl
import { config } from '../../infra/config.ts';
import { store } from '../../infra/store.ts';
import type { Token } from '../types.ts';

export type DevToken = {
  symbol: string; first: number; last: number;
  maxMcap: number;        // максимальный mcap, SOL
  firstMcap?: number;     // mcap при первом появлении — для оценки «во сколько раз обычно растут токены дева»
  migrated: boolean;
  peakDevPct: number;     // максимальная доля дева, которую видели
  devSold: boolean;       // дев слил свою долю (с peak ≥ rugFromPct до ~0)
};
export type DevRec = { tokens: Record<string, DevToken> };
export type DevClass = 'white' | 'black' | 'good' | 'bad' | 'serial' | 'unknown';
export type DevStats = {
  addr: string; cls: DevClass; launches: number; finished: number; success: number; rugs: number;
  launches24h: number; rate: number; bestMcap: number;
  medianPeakX?: number;   // медианный рост токенов дева от первого mcap до максимума (по закончившимся)
};

const c = () => config.devs ?? {};
const isSuccess = (d: DevToken) => d.migrated || d.maxMcap >= (c().successMcapSol ?? 300);

export class DevTracker {
  devs: Record<string, DevRec> = store.loadState<Record<string, DevRec>>('devs', {});
  private mintDev = new Map<string, string>();
  private lastSave = 0;

  /** Вызывать на каждый апдейт токена */
  observe(t: Token, now = Date.now()) {
    const addr = t.deployer; if (!addr) return;
    this.mintDev.set(t.mint, addr);
    const rec = (this.devs[addr] ??= { tokens: {} });
    const d = (rec.tokens[t.mint] ??= { symbol: t.symbol, first: now, last: now, maxMcap: 0, migrated: false, peakDevPct: 0, devSold: false });
    d.last = now;
    if (t.symbol && t.symbol !== '?') d.symbol = t.symbol;
    if (Number.isFinite(t.mcap)) { d.maxMcap = Math.max(d.maxMcap, t.mcap || 0); if (!d.firstMcap && t.mcap > 0) d.firstMcap = t.mcap; }
    d.migrated ||= t.migrated;
    if (Number.isFinite(t.devPct)) {
      d.peakDevPct = Math.max(d.peakDevPct, t.devPct);
      if (d.peakDevPct >= (c().rugFromPct ?? 2) && t.devPct <= 0.2) d.devSold = true;
    }
  }

  /** Статистика дева БЕЗ учёта текущего токена (иначе он сам себя «подтверждает») */
  stats(addr: string | undefined, exceptMint?: string, now = Date.now(), t?: Token): DevStats | null {
    if (!addr) return null;
    const cfg = c();
    const white = (cfg.whitelist ?? []).includes(addr), black = (cfg.blacklist ?? []).includes(addr);
    const toks = Object.entries(this.devs[addr]?.tokens ?? {}).filter(([m]) => m !== exceptMint).map(([, d]) => d);
    const finAfter = (cfg.finishAfterSec ?? 3600) * 1000;
    const fin = toks.filter(d => isSuccess(d) || now - d.first > finAfter);
    let success = fin.filter(isSuccess).length;
    let finished = fin.length;
    // Если в Pulse найдены поля «у дева создано / мигрировало» (см. config.pulse.fields) — используем их как априорку
    if (t?.devMigrated !== undefined && t?.devCreated !== undefined && t.devCreated > finished) {
      success = Math.max(success, t.devMigrated); finished = Math.max(finished, t.devCreated - 1);
    }
    const rugs = fin.filter(d => d.devSold && !isSuccess(d)).length;
    const launches24h = toks.filter(d => now - d.first < 86_400_000).length;
    const rate = finished ? success / (finished + 1) : 0; // +1 — штраф за малую выборку
    let cls: DevClass = 'unknown';
    if (black) cls = 'black';
    else if (white) cls = 'white';
    else if (launches24h >= (cfg.maxLaunches24h ?? 8)) cls = 'serial';
    else if (finished >= (cfg.badMinFinished ?? 4) && success === 0) cls = 'bad';
    else if (rugs >= 2 && rugs >= finished / 2) cls = 'bad';
    else if (success >= (cfg.goodMinSuccess ?? 1) && rate >= (cfg.goodMinRate ?? 0.25)) cls = 'good';
    const px = fin.filter(d => d.firstMcap && d.firstMcap > 0).map(d => d.maxMcap / d.firstMcap!).sort((a, b) => a - b);
    const medianPeakX = px.length ? +px[Math.floor(px.length / 2)].toFixed(2) : undefined;
    return { medianPeakX, addr, cls, launches: toks.length, finished, success, rugs, launches24h, rate, bestMcap: Math.max(0, ...toks.map(d => d.maxMcap)) };
  }

  /** Токен дева из чёрного списка / серийного рагера — не покупаем никакой стратегией */
  banned(t: Token): string | null {
    const s = this.stats(t.deployer, t.mint, Date.now(), t); if (!s) return null;
    if (s.cls === 'black') return 'dev blacklist';
    if (s.cls === 'bad' && (c().banBad ?? true)) return `dev bad ${s.success}/${s.finished}`;
    if (s.cls === 'serial' && (c().banSerial ?? true)) return `dev serial ${s.launches24h}/24h`;
    return null;
  }

  maybeSave(force = false) {
    const now = Date.now();
    if (!force && now - this.lastSave < 60_000) return;
    this.lastSave = now;
    const keep = (c().keepDays ?? 14) * 86_400_000;
    for (const [a, rec] of Object.entries(this.devs)) {
      for (const [m, d] of Object.entries(rec.tokens)) if (now - d.last > keep) delete rec.tokens[m];
      if (!Object.keys(rec.tokens).length) delete this.devs[a];
    }
    store.saveState('devs', this.devs);
  }

  all(now = Date.now()) { return Object.keys(this.devs).map(a => this.stats(a, undefined, now)!); }
}
