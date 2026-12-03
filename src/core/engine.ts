// Связывает всё: токены → фильтры → скоринг → риск → брокер → позиции → выходы
import { config } from '../infra/config.ts';
import { log } from '../infra/logger.ts';
import { store } from '../infra/store.ts';
import { notify } from '../infra/telegram.ts';
import { rejectReasons } from './filters.ts';
import { strategies, cfgOf } from './strategies/index.ts';
import { DevTracker } from './intel/devs.ts';
import { NarrativeTracker } from './intel/narratives.ts';
import { RiskManager } from './risk.ts';
import { checkExit, checkAdd, applyAdd, applySell, exitsFor } from './positions.ts';
import { StateAnalyzer } from './analysis/state.ts';
import { planExits } from './exitPlan.ts';
import { TokenCache } from './normalizer.ts';
import type { Broker, Order, Position, Signal, Token } from './types.ts';

const ex = config.execution;
const COST = ex.slippagePct / 100 / 3;      // грубая оценка проскальзывания на вход/выход
const FEE = (ex.feePct ?? 0) / 100;         // комиссия Axiom, % от суммы сделки (Wood 0.95%)
const TX = ex.feePerTxSol ?? 0;             // priority fee + bribe за каждую транзакцию, SOL

export class Engine {
  cache = new TokenCache();
  risk = new RiskManager();
  positions: Position[] = store.loadState<Position[]>('positions', []).filter(p => !p.closed);
  private pending = new Set<string>();
  private watch = new Map<string, { since: number; price: number; strategy?: string }>(); // кандидаты на вход
  devs = new DevTracker();
  /** Токены, из которых вышли — для повторного входа, если монета отрастает (config.reentry) */
  exited = new Map<string, { at: number; price: number; reason: string; strategy?: string; used: boolean }>();
  /** Хук для replay: позиция закрыта */
  onClosed?: (p: Position, price: number) => void;
  narratives = new NarrativeTracker();
  broker!: Broker;
  mode: 'paper' | 'live';
  constructor(mode: 'paper' | 'live') { this.mode = mode; this.risk.equityFn = () => this.equity(); }

  /** Баланс + открытые позиции по текущей цене (с учётом потерь на выход) */
  equity() {
    return this.risk.s.balance + this.open().reduce((a, p) => {
      const px = this.cache.get(p.mint)?.priceUsd || p.entryPrice;
      return a + p.sizeSol * p.remainingPct / 100 * (px * (1 - COST) * (1 - FEE)) / p.entryPrice;
    }, 0);
  }

  open() { return this.positions.filter(p => !p.closed); }

  /** Лучший сигнал среди включённых стратегий (у каждой свои фильтры) */
  private bestSignal(t: Token): Signal | null {
    const ctx = { devs: this.devs, narratives: this.narratives, now: Date.now(), analyzer: this.analyzer };
    let best: Signal | null = null;
    for (const s of strategies) {
      const cfg = s.cfg(); if (cfg.enabled === false) continue;
      if (rejectReasons(t, cfg.filters).length) continue;
      const sig = s.evaluate(t, ctx);
      if (sig && (!best || sig.score > best.score)) best = sig;
    }
    return best;
  }

  /** Анализ состояния монет (health, поток покупок, тренд, холдеры) */
  analyzer = new StateAnalyzer();
  flowRatio(mint: string): number | undefined { return this.analyzer.state(mint)?.flow; }

  /** Повторный вход: вышли по стопу/тайм-стопу/трейлингу, а монета отросла выше цены выхода и её активно покупают */
  private reentryCheck(t: Token): { strategy: string; reason: string } | null {
    const rc = config.reentry; if (!rc?.enabled) return null;
    const ex = this.exited.get(t.mint); if (!ex || ex.used) return null;
    if (Date.now() - ex.at > (rc.windowSec ?? 900) * 1000) { this.exited.delete(t.mint); return null; }
    if (!/^(SL|time stop|trailing|stale)/.test(ex.reason)) return null; // после тейков/рага/слива дева не возвращаемся
    const x = t.priceUsd / ex.price, fr = this.flowRatio(t.mint);
    if (x < (rc.minX ?? 1.3) || fr === undefined || fr < (rc.minBuyRatio ?? 0.6)) return null;
    // антискам-фильтры исходной стратегии (без ограничения по возрасту)
    if (rejectReasons(t, { ...(cfgOf(ex.strategy as any).filters ?? {}), maxAgeSec: Infinity }).length) return null;
    return { strategy: ex.strategy ?? 'momentum', reason: `reentry x${x.toFixed(2)} от выхода (${ex.reason}), buy ${(fr * 100).toFixed(0)}%` };
  }

  async onToken(raw: Token) {
    const t = this.cache.upsert(raw);
    this.devs.observe(t); this.narratives.observe(t); this.analyzer.observe(t);
    const pos = this.positions.find(p => p.mint === t.mint && !p.closed);
    if (pos) {
      // Дев слил свою долю → выходим сразу, не дожидаясь стопа
      const cut = Number(exitsFor(pos.strategy, pos).devSellExitPct ?? 0);
      if (cut > 0 && (pos.entryDevPct ?? 0) >= 1 && t.devPct <= pos.entryDevPct! * (1 - cut / 100))
        return this.manage(pos, t.priceUsd, { side: 'sell', mint: pos.mint, symbol: pos.symbol, pct: 100,
          reason: `dev sold ${pos.entryDevPct!.toFixed(1)}→${t.devPct.toFixed(1)}% x${(t.priceUsd / pos.entryPrice).toFixed(2)}` });
      return this.manage(pos, t.priceUsd);
    }
    if (this.pending.has(t.mint)) return;
    if (this.devs.banned(t)) { this.watch.delete(t.mint); return; }
    const re = this.reentryCheck(t);
    const sig: Signal | null = this.bestSignal(t) ?? (re && { mint: t.mint, symbol: t.symbol, score: 0, reasons: [re.reason], price: t.priceUsd, at: Date.now(), strategy: re.strategy });
    if (!sig) { this.watch.delete(t.mint); return; }
    const scfg = cfgOf(sig.strategy as any);
    const confirmMs = (scfg.confirmSec ?? config.strategy.confirmSec ?? 0) * 1000;
    // подтверждение: токен держится в «хороших» confirmSec секунд и цена не ниже, чем в начале
    const w = this.watch.get(t.mint);
    if (confirmMs > 0) {
      if (!w || w.strategy !== sig.strategy) { this.watch.set(t.mint, { since: Date.now(), price: t.priceUsd, strategy: sig.strategy }); return; }
      if (Date.now() - w.since < confirmMs) return;
      if (t.priceUsd < w.price) { this.watch.set(t.mint, { since: Date.now(), price: t.priceUsd, strategy: sig.strategy }); return; }
    }
    this.watch.delete(t.mint);
    const ok = this.risk.allow(t.mint, this.open().length, false, { positionPct: scfg.positionPct, maxOpen: scfg.maxOpen,
      openOfStrategy: this.open().filter(p => (p.strategy ?? 'momentum') === sig.strategy).length,
      ignoreCooldown: !!re, sizeMult: re ? (config.reentry?.sizeMult ?? 0.5) : 1 });
    if ('deny' in ok) return;
    if (re) { this.exited.get(t.mint)!.used = true; sig.reasons.unshift('🔁 повторный вход'); }
    this.pending.add(t.mint);
    store.append('signals', sig);
    log.info(`📈 СИГНАЛ [${sig.strategy}] ${t.symbol} score=${sig.score} [${sig.reasons.join(', ')}]`);
    try {
      const filled = await this.broker.buy({ side: 'buy', mint: t.mint, symbol: t.symbol, sol: ok.sol, reason: `${sig.strategy} ${sig.score}` }, t.priceUsd);
      if (!filled) return;
      const entry = t.priceUsd * (1 + COST) / (1 - FEE);
      const p: Position = { id: `${t.mint}-${Date.now()}`, mint: t.mint, symbol: t.symbol, entryPrice: entry, sizeSol: ok.sol,
        remainingPct: 100, peakPrice: entry, openedAt: Date.now(), tpHit: [], realizedSol: 0, closed: false,
        strategy: sig.strategy, entryDevPct: t.devPct, reentry: !!re, plan: planExits(sig), investedSol: ok.sol, adds: 0 };
      this.positions.push(p); this.risk.onBuy(t.mint, ok.sol); this.risk.fee(TX); p.feesSol = TX;
      store.append('trades', { side: 'buy', mode: this.mode, mint: t.mint, symbol: t.symbol, sol: ok.sol, price: entry, stage: t.stage,
        score: sig.score, strategy: sig.strategy, reasons: sig.reasons, deployer: t.deployer });
      log.trade(`BUY [${sig.strategy}] ${t.symbol} ${ok.sol} SOL @ ${entry}${p.plan ? ` | план: ${p.plan.label}, тейки ${(p.plan.takeProfits ?? exitsFor(p.strategy).takeProfits).map((x: any) => `x${x.x}/${x.sellPct}%`).join(' ')}` : ''}`);
      notify(`🟢 BUY [${sig.strategy}] ${t.symbol} ${ok.sol} SOL (score ${sig.score})\n${sig.reasons.join(', ')}\n${t.mint}`);
      this.persist();
    } finally { this.pending.delete(t.mint); }
  }

  private async manage(p: Position, price: number, forced?: Order) {
    if (this.pending.has(p.mint)) return;
    const st = this.analyzer.state(p.mint);
    const o = forced ?? checkExit(p, price, Date.now(), st);
    if (!o) { if (!forced) await this.maybeAdd(p, price, st); return; }
    this.pending.add(p.mint);
    try {
      const filled = await this.broker.sell(o, price);
      if (!filled) { log.error(`Не удалось продать ${p.symbol}: ${o.reason}`); return; }
      const sol = applySell(p, o.pct ?? 100, price * (1 - COST) * (1 - FEE));
      this.risk.onSell(sol); this.risk.fee(TX); p.feesSol = (p.feesSol ?? 0) + TX;
      if (p.closed) {
        p.closeReason = o.reason; this.onClosed?.(p, price);
        if (!p.reentry) this.exited.set(p.mint, { at: Date.now(), price, reason: o.reason, strategy: p.strategy, used: false });
      }
      const pnl = p.closed ? p.realizedSol - (p.investedSol ?? p.sizeSol) - (p.feesSol ?? 0) : undefined;
      if (pnl !== undefined) this.risk.onClose(pnl);
      store.append('trades', { side: 'sell', mode: this.mode, mint: p.mint, symbol: p.symbol, sol, price, reason: o.reason, pnl, strategy: p.strategy ?? 'momentum' });
      log.trade(`SELL [${p.strategy ?? 'momentum'}] ${p.symbol} ${o.pct}% → ${sol.toFixed(4)} SOL (${o.reason})${pnl !== undefined ? ` PnL ${pnl.toFixed(4)}` : ''}`);
      notify(`🔴 SELL ${p.symbol} ${o.reason} → ${sol.toFixed(4)} SOL${pnl !== undefined ? `\nPnL: ${pnl.toFixed(4)} SOL` : ''}`);
      this.persist();
    } finally { this.pending.delete(p.mint); }
  }

  /** Докупка в открытую позицию (config.adds) */
  private async maybeAdd(p: Position, price: number, st: ReturnType<StateAnalyzer['state']>) {
    const add = checkAdd(p, price, Date.now(), st); if (!add) return;
    const scfg = cfgOf(p.strategy as any);
    const ok = this.risk.allowAdd({ positionPct: scfg.positionPct, sizeMult: add.sizeMult });
    if ('deny' in ok) { p.adds = (p.adds ?? 0) + 1; return; } // не хватает баланса — больше не пытаемся
    this.pending.add(p.mint);
    try {
      const filled = await this.broker.buy({ side: 'buy', mint: p.mint, symbol: p.symbol, sol: ok.sol, reason: add.reason }, price);
      if (!filled) { p.adds = (p.adds ?? 0) + 1; return; }
      const eff = price * (1 + COST) / (1 - FEE);
      applyAdd(p, ok.sol, eff); this.risk.onBuy(p.mint, ok.sol); this.risk.fee(TX); p.feesSol = (p.feesSol ?? 0) + TX;
      store.append('trades', { side: 'add', mode: this.mode, mint: p.mint, symbol: p.symbol, sol: ok.sol, price: eff, reason: add.reason, strategy: p.strategy });
      log.trade(`ADD [${p.strategy}] ${p.symbol} +${ok.sol} SOL (${add.reason}) → средняя ${p.entryPrice}`);
      notify(`➕ ДОКУПКА ${p.symbol} +${ok.sol} SOL (${add.reason})`);
      this.persist();
    } finally { this.pending.delete(p.mint); }
  }

  /** Ручное закрытие из панели: продаём весь остаток по последней известной цене. */
  async closePosition(mint: string, reason = 'manual'): Promise<string> {
    const p = this.open().find(x => x.mint === mint);
    if (!p) return 'позиция не найдена';
    if (this.pending.has(mint)) return 'по позиции уже идёт сделка';
    const price = this.cache.get(mint)?.priceUsd;
    if (!price) return 'нет цены: токен ушёл из фида, ждём stale-выход';
    await this.manage(p, price, { side: 'sell', mint: p.mint, symbol: p.symbol, pct: 100, reason });
    return p.closed ? `закрыта (${p.closeReason})` : 'брокер не подтвердил продажу';
  }

  onMigration(fromPair: string, toPair: string) {
    for (const t of this.cache.map.values()) if (t.pair === fromPair) {
      t.migrated = true; t.pair = toPair; this.devs.observe(t); this.narratives.observe(t); log.info(`🚀 миграция ${t.symbol}`);
    }
  }

  /** Time stop срабатывает даже если по токену перестали приходить апдейты */
  // Если данные по токену перестали приходить (он ушёл из колонок Pulse), позиция зависает со старой ценой
  // и занимает слот. Через exits.staleSec без апдейтов закрываем её по последней известной цене.
  tick() {
    this.devs.maybeSave();
    const stale = (config.exits.staleSec ?? 0) * 1000;
    const jobs: Promise<void>[] = [];
    for (const p of this.open()) {
      const t = this.cache.get(p.mint); if (!t) continue;
      // После тейка вложенное уже возвращено — остаток не продаём вслепую, держим до staleKeepSec
      const staleMs = p.tpHit.length > 0 ? Math.max(stale, (config.exits.staleKeepSec ?? 0) * 1000) : stale;
      if (staleMs && Date.now() - t.seenAt > staleMs)
        jobs.push(this.manage(p, t.priceUsd, { side: 'sell', mint: p.mint, symbol: p.symbol, pct: 100, reason: `stale ${Math.round((Date.now() - t.seenAt) / 1000)}s x${(t.priceUsd / p.entryPrice).toFixed(2)}` }));
      else jobs.push(this.manage(p, t.priceUsd));
    }
    return Promise.all(jobs);
  }

  status() {
    const s = this.risk.s;
    return `Режим: ${this.mode}${s.halted ? (s.hardStop ? ' (ЖЁСТКИЙ СТОП)' : ' (ОСТАНОВЛЕН)') : ''}${(s.pauseUntil ?? 0) > Date.now() ? ' (пауза после серии минусов)' : ''}\nБаланс: ${s.balance.toFixed(4)} SOL, equity: ${this.equity().toFixed(4)} SOL, за день: ${(-this.risk.dayDD()).toFixed(1)}%, комиссии всего: ${(s.feesSol ?? 0).toFixed(4)} SOL\nОткрыто: ${this.open().map(p => { const t = this.cache.get(p.mint), h = this.analyzer.state(p.mint)?.health;
      return `${p.symbol}[${p.strategy ?? 'momentum'}${p.plan ? ', ' + p.plan.label : ''}] x${t ? (t.priceUsd / p.entryPrice).toFixed(2) : '?'}${h !== undefined ? ' h' + h : ''}${p.adds ? ' +' + p.adds : ''}`; }).join(', ') || 'нет'}`;
  }
  /** Горячие нарративы прямо сейчас — для /narratives в Telegram */
  narrativesStatus() {
    const top = this.narratives.top(8);
    return top.length ? '🔥 Нарративы (1ч):\n' + top.map(n => `${n.word}: ${n.launches} запусков, ${n.runners} ракет, лидер ${n.leader} (${n.leaderMcap} SOL)`).join('\n') : 'Нарративов пока нет';
  }
  private persist() { store.saveState('positions', this.positions); }
}
