import { config } from '../infra/config.ts';
import { store } from '../infra/store.ts';
const r = config.risk;
type RiskState = {
  balance: number; day: string; dayStartBalance: number; halted: boolean; cooldown: Record<string, number>;
  feesSol?: number; lossStreak?: number; pauseUntil?: number; peakBalance?: number; hardStop?: boolean;
};
const today = () => new Date(Date.now()).toISOString().slice(0, 10);

/** Размер позиции в % от баланса по «лестнице роста»: чем больше баланс, тем меньше доля (config.risk.sizing) */
export function sizingPct(balance: number, fallback: number): number {
  const tiers: { upToSol: number; pct: number }[] = r.sizing ?? [];
  for (const t of tiers) if (balance < t.upToSol) return t.pct;
  return tiers.length ? tiers[tiers.length - 1].pct : fallback;
}

export class RiskManager {
  s: RiskState = store.loadState<RiskState>('risk', { balance: r.startBalance, day: today(), dayStartBalance: r.startBalance, halted: false, cooldown: {} });
  /** equity = свободный баланс + текущая стоимость открытых позиций. Без него покупка выглядит как убыток
   *  (деньги ушли из баланса в позицию) и дневной стоп срабатывал при позиции в плюсе. */
  equityFn: () => number = () => this.s.balance;
  private rollDay() {
    if (this.s.day !== today()) { this.s.day = today(); this.s.dayStartBalance = this.equityFn(); if (!this.s.hardStop) this.s.halted = false; }
  }
  /** Просадка за день по equity, % */
  dayDD() { return (1 - this.equityFn() / this.s.dayStartBalance) * 100; }
  /** Сколько SOL можно вложить, или причина отказа */
  allow(mint: string, openCount: number, hasPosition: boolean, o: { positionPct?: number; maxOpen?: number; openOfStrategy?: number; ignoreCooldown?: boolean; sizeMult?: number } = {}): { sol: number } | { deny: string } {
    this.rollDay();
    if (this.s.halted) return { deny: this.s.hardStop ? 'hard stop' : 'halted' };
    const dd = this.dayDD();
    if (dd >= r.dailyStopPct) { this.s.halted = true; this.save(); return { deny: `daily stop ${dd.toFixed(1)}%` }; }
    // Жёсткий стоп: депозит просел на maxDrawdownPct от старта → стоп до ручного /start (стратегия не работает — не доливать)
    if (r.maxDrawdownPct && this.equityFn() <= r.startBalance * (1 - r.maxDrawdownPct / 100)) {
      this.s.halted = true; this.s.hardStop = true; this.save(); return { deny: `hard stop: баланс ${this.s.balance.toFixed(3)} SOL` };
    }
    if ((this.s.pauseUntil ?? 0) > Date.now()) return { deny: 'loss streak pause' };
    if (openCount >= r.maxOpenPositions) return { deny: 'max positions' };
    if (o.maxOpen !== undefined && (o.openOfStrategy ?? 0) >= o.maxOpen) return { deny: 'max positions strategy' };
    if (hasPosition) return { deny: 'already in' };
    if (!o.ignoreCooldown && (this.s.cooldown[mint] ?? 0) > Date.now()) return { deny: 'cooldown' };
    // Резерв на комиссии: его никогда не тратим на позиции, иначе нечем будет заплатить за продажу
    const free = this.s.balance - (r.reserveSol ?? 0);
    const pct = r.sizing ? sizingPct(this.s.balance, r.positionPct) * (o.positionPct ?? r.positionPct) / r.positionPct : (o.positionPct ?? r.positionPct);
    let sol = this.s.balance * pct / 100 * (o.sizeMult ?? 1);
    if (r.maxPositionSol) sol = Math.min(sol, r.maxPositionSol);
    if (r.minPositionSol) sol = Math.max(sol, r.minPositionSol); // меньше — комиссии съедят прибыль
    sol = +Math.min(sol, free).toFixed(4);
    if (sol <= 0 || (r.minPositionSol && sol < r.minPositionSol)) return { deny: 'no balance' };
    return { sol };
  }
  /** Докупка: те же дневные/общие стопы и резерв, но без лимита позиций и кулдауна */
  allowAdd(o: { positionPct?: number; sizeMult: number }): { sol: number } | { deny: string } {
    this.rollDay();
    if (this.s.halted) return { deny: 'halted' };
    if (this.dayDD() >= r.dailyStopPct * 0.7) return { deny: 'близко к дневному стопу' };
    const pct = (r.sizing ? sizingPct(this.s.balance, r.positionPct) * (o.positionPct ?? r.positionPct) / r.positionPct : (o.positionPct ?? r.positionPct)) * o.sizeMult;
    let sol = this.s.balance * pct / 100;
    if (r.maxPositionSol) sol = Math.min(sol, r.maxPositionSol * o.sizeMult);
    if (r.minPositionSol) sol = Math.max(sol, r.minPositionSol * 0.75);
    sol = +Math.min(sol, this.s.balance - (r.reserveSol ?? 0)).toFixed(4);
    if (sol <= 0 || (r.minPositionSol && sol < r.minPositionSol * 0.75)) return { deny: 'no balance' };
    return { sol };
  }
  onBuy(mint: string, sol: number) { this.s.balance -= sol; this.s.cooldown[mint] = Date.now() + r.cooldownSec * 1000; this.save(); }
  onSell(sol: number) { this.s.balance += sol; this.s.peakBalance = Math.max(this.s.peakBalance ?? 0, this.s.balance); this.save(); }
  /** Фиксированная комиссия сети (priority fee + bribe) — списывается за КАЖДУЮ транзакцию */
  fee(sol: number) { if (!sol) return; this.s.balance -= sol; this.s.feesSol = (this.s.feesSol ?? 0) + sol; this.save(); }
  /** Серия убыточных сделок → пауза (рынок «не тот», не сливаем депозит подряд) */
  onClose(pnl: number) {
    this.s.lossStreak = pnl < 0 ? (this.s.lossStreak ?? 0) + 1 : 0;
    if (r.lossStreakPause && this.s.lossStreak >= r.lossStreakPause) {
      this.s.pauseUntil = Date.now() + (r.lossStreakPauseMin ?? 60) * 60_000; this.s.lossStreak = 0;
    }
    this.save();
  }
  halt(v: boolean) { this.s.halted = v; if (!v) this.s.hardStop = false; this.save(); }
  save() { store.saveState('risk', this.s); }
}
