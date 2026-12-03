// Нарративы: кластеры токенов с общим словом в имени/тикере за последнее окно времени.
// Логика: когда появляется «ракета» с новой темой, за ней сразу летят копии (10–30 запусков с тем же словом).
// Много копий = к теме есть внимание. Деньги обычно в ЛИДЕРЕ нарратива (оригинал с наибольшим mcap),
// а не в 20-й копии, поэтому стратегия по умолчанию берёт только топ-N по mcap.
import { config } from '../../infra/config.ts';
import type { Token } from '../types.ts';

type Entry = { mint: string; symbol: string; first: number; lastMcap: number; maxMcap: number; runner: boolean };
export type NarrativeMatch = {
  word: string; manual: boolean;
  launches: number;        // разных токенов с этим словом за windowSec
  recent: number;          // из них за последние recentSec (ускорение)
  runners: number;         // дошли до finalStretch/migrated или runnerMcapSol
  rank: number;            // место токена по текущему mcap внутри нарратива (1 = лидер)
  firstMint: string;       // самый ранний токен нарратива
};

// Служебные и «пустые» слова: встречаются в куче несвязанных токенов и создают ложные нарративы
export const DEFAULT_STOP = ['the', 'and', 'coin', 'token', 'sol', 'solana', 'inu', 'official', 'meme', 'pump', 'fun', 'pumpfun', 'for', 'of', 'on', 'in', 'to', 'by', 'is', 'my', 'new', 'first', 'real', 'just', 'ai',
  'your', 'you', 'our', 'his', 'her', 'its', 'this', 'that', 'with', 'from', 'are', 'was', 'not', 'all', 'get', 'got', 'give', 'hold', 'buy', 'sell', 'launch', 'make', 'go', 'let', 'can', 'will', 'who', 'what',
  'big', 'large', 'giant', 'super', 'mega', 'ultra', 'little', 'tiny', 'small', 'extremely', 'very', 'oversized', 'best', 'good', 'bad', 'king', 'lord', 'baby', 'mini', 'next', 'last', 'one', 'two',
  'january', 'february', 'march', 'april', 'june', 'july', 'august', 'september', 'october', 'november', 'december', 'today', 'day', 'time', 'world', 'life', 'man', 'guy', 'girl', 'cto', 'community'];
const n = () => config.narratives ?? {};

export function keywords(t: { name?: string; symbol?: string }): string[] {
  const cfg = n(); const stop = new Set<string>([...DEFAULT_STOP, ...(cfg.stopwords ?? [])]); // stopwords из config ДОБАВЛЯЮТСЯ к встроенным
  const minLen = cfg.minWordLen ?? 3;
  const raw = `${t.name ?? ''} ${t.symbol ?? ''}`.replace(/([a-z])([A-Z])/g, '$1 $2'); // camelCase → слова
  const words = raw.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w => w.length >= minLen && !/^\d+$/.test(w) && !stop.has(w));
  const sym = (t.symbol ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  if (sym.length >= minLen && !stop.has(sym)) words.push(sym);
  return [...new Set(words)];
}

/** Нормализованный тикер для поиска клонов: "$ASS-COIN" → "asscoin" */
export const symKey = (sym?: string) => (sym ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
export type CloneInfo = { same: number; rank: number; firstMint: string; leaderSymbol: string; original?: { mint: string; symbol: string; maxMcap: number; stage?: string } };

export class NarrativeTracker {
  private byWord = new Map<string, Map<string, Entry>>();
  /** Токены с одинаковым тикером (без стоп-слов: клоны ONE/PUMP/SOL тоже ловим) */
  private bySym = new Map<string, Map<string, { mint: string; symbol: string; first: number; lastMcap: number; maxMcap: number; seenAt: number; stage?: string }>>();
  private mintWords = new Map<string, string[]>();
  private lastPrune = 0;

  observe(t: Token, now = Date.now()) {
    const sk = symKey(t.symbol);
    if (sk && t.symbol !== '?') {
      let m = this.bySym.get(sk); if (!m) this.bySym.set(sk, (m = new Map()));
      const e = m.get(t.mint) ?? { mint: t.mint, symbol: t.symbol, first: now, lastMcap: 0, maxMcap: 0, seenAt: now };
      if (Number.isFinite(t.mcap) && t.mcap > 0) { e.lastMcap = t.mcap; e.maxMcap = Math.max(e.maxMcap, t.mcap); }
      if (t.migrated) e.stage = 'migrated'; else if (t.stage && e.stage !== 'migrated') e.stage = t.stage;
      e.seenAt = now; m.set(t.mint, e);
    }
    let words = this.mintWords.get(t.mint);
    if (!words) {
      if (!t.symbol || t.symbol === '?') return; // ждём, пока придёт имя
      words = keywords(t); this.mintWords.set(t.mint, words);
    }
    const runnerMcap = n().runnerMcapSol ?? 150;
    for (const w of words) {
      let m = this.byWord.get(w); if (!m) this.byWord.set(w, (m = new Map()));
      const e = m.get(t.mint) ?? { mint: t.mint, symbol: t.symbol, first: now, lastMcap: 0, maxMcap: 0, runner: false };
      if (Number.isFinite(t.mcap) && t.mcap > 0) { e.lastMcap = t.mcap; e.maxMcap = Math.max(e.maxMcap, t.mcap); }
      e.runner ||= t.migrated || t.stage === 'finalStretch' || t.stage === 'migrated' || e.maxMcap >= runnerMcap;
      m.set(t.mint, e);
    }
    if (now - this.lastPrune > 60_000) this.prune(now);
  }

  private prune(now: number) {
    this.lastPrune = now;
    const keep = (n().windowSec ?? 3600) * 2000;
    for (const [w, m] of this.byWord) {
      for (const [mint, e] of m) if (now - e.first > keep) { m.delete(mint); }
      if (!m.size) this.byWord.delete(w);
    }
    for (const [k, m] of this.bySym) {
      for (const [mint, e] of m) if (now - e.first > keep) m.delete(mint);
      if (!m.size) this.bySym.delete(k);
    }
    for (const mint of this.mintWords.keys()) if (![...this.mintWords.get(mint)!].some(w => this.byWord.get(w)?.has(mint))) this.mintWords.delete(mint);
  }

  private info(word: string, mint: string, now: number, manual: boolean): NarrativeMatch | null {
    const win = (n().windowSec ?? 3600) * 1000, rec = (n().recentSec ?? 900) * 1000;
    const all = [...(this.byWord.get(word)?.values() ?? [])].filter(e => now - e.first <= win || e.mint === mint);
    if (!all.length) return null;
    const sorted = [...all].sort((a, b) => b.lastMcap - a.lastMcap);
    return {
      word, manual, launches: all.length, recent: all.filter(e => now - e.first <= rec).length,
      runners: all.filter(e => e.runner).length, rank: sorted.findIndex(e => e.mint === mint) + 1,
      firstMint: [...all].sort((a, b) => a.first - b.first)[0].mint,
    };
  }

  /** Клоны по тикеру за windowSec. rank — место по mcap среди «живых» (апдейты за aliveSec), 1 = лидер.
   *  original — более ранний токен с тем же тикером, который уже «состоялся» (finalStretch/migrated или maxMcap ≥ originalMcapSol):
   *  клон именно такого токена — копия на чужом хайпе. Два случайных одноимённых запуска — это гонка, а не клон */
  clones(t: Token, now = Date.now(), windowSec = 1800, aliveSec = 120, originalMcapSol = 100): CloneInfo {
    const m = this.bySym.get(symKey(t.symbol));
    const all = [...(m?.values() ?? [])].filter(e => now - e.first <= windowSec * 1000 || e.mint === t.mint);
    const alive = all.filter(e => now - e.seenAt <= aliveSec * 1000 || e.mint === t.mint).sort((a, b) => b.lastMcap - a.lastMcap);
    const first = [...all].sort((a, b) => a.first - b.first)[0];
    const self = all.find(e => e.mint === t.mint);
    const orig = all.filter(e => e.mint !== t.mint && (!self || e.first < self.first)
      && (e.stage === 'finalStretch' || e.stage === 'migrated' || e.maxMcap >= originalMcapSol)).sort((a, b) => b.maxMcap - a.maxMcap)[0];
    return { same: Math.max(0, all.length - 1), rank: Math.max(1, alive.findIndex(e => e.mint === t.mint) + 1),
      firstMint: first?.mint ?? t.mint, leaderSymbol: alive[0]?.symbol ?? t.symbol,
      original: orig && { mint: orig.mint, symbol: orig.symbol, maxMcap: orig.maxMcap, stage: orig.stage } };
  }

  /** Самый «горячий» нарратив, к которому относится токен */
  match(t: Token, now = Date.now()): NarrativeMatch | null {
    const words = this.mintWords.get(t.mint) ?? keywords(t);
    const manual: string[] = (n().manual ?? []).map((s: string) => s.toLowerCase());
    const text = `${t.name ?? ''} ${t.symbol ?? ''}`.toLowerCase();
    const cands: NarrativeMatch[] = [];
    for (const w of words) { const i = this.info(w, t.mint, now, manual.includes(w)); if (i) cands.push(i); }
    // ручные темы ловим и подстрокой: тема "trump" сработает на "TRUMPCAT"
    for (const m of manual) if (text.includes(m) && !words.includes(m)) {
      const i = this.info(words.find(w => w.includes(m)) ?? m, t.mint, now, true);
      cands.push(i ?? { word: m, manual: true, launches: 1, recent: 1, runners: 0, rank: 1, firstMint: t.mint });
    }
    const heat = (x: NarrativeMatch) => (x.manual ? 100 : 0) + x.runners * 10 + x.launches;
    return cands.sort((a, b) => heat(b) - heat(a))[0] ?? null;
  }

  /** Топ нарративов прямо сейчас — для логов и Telegram */
  top(limit = 10, now = Date.now()) {
    const win = (n().windowSec ?? 3600) * 1000;
    return [...this.byWord.entries()].map(([word, m]) => {
      const es = [...m.values()].filter(e => now - e.first <= win);
      const lead = [...es].sort((a, b) => b.lastMcap - a.lastMcap)[0];
      return { word, launches: es.length, runners: es.filter(e => e.runner).length, leader: lead?.symbol, leaderMcap: +(lead?.lastMcap ?? 0).toFixed(0) };
    }).filter(x => x.launches >= 2).sort((a, b) => b.runners - a.runners || b.launches - a.launches)
      // одно и то же семейство токенов под разными словами (ELON / nuts / large …) показываем один раз
      .filter((x, i, arr) => arr.findIndex(y => y.leader === x.leader && y.runners === x.runners) === i).slice(0, limit);
  }
}
