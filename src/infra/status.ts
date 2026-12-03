// Снимок состояния бота для панели (data/status.json). Пишется раз в тик, читается CRM-сервером.
// Панель не лезет в память процесса: единственный канал — файлы, поэтому упавшая панель не роняет бота.
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import type { Engine } from '../core/engine.ts';

const DATA = 'data';

export type LivePosition = {
  id: string; mint: string; symbol: string; strategy: string; planLabel?: string;
  entryPrice: number; price: number; x: number; peakX: number;
  health?: number; flow?: number; flowFast?: number;
  remainingPct: number; investedSol: number; realizedSol: number;
  valueSol: number; pnlSol: number; pnlPct: number;
  ageSec: number; tpHit: number[]; adds: number; openedAt: number;
};

export type BotStatus = {
  at: number; pid: number; mode: 'paper' | 'live';
  halted: boolean; hardStop: boolean; pauseUntil: number;
  balance: number; equity: number; dayDD: number; feesSol: number; lossStreak: number;
  openCount: number; positions: LivePosition[];
  narratives: { word: string; launches: number; runners: number; leader?: string; leaderMcap: number }[];
  devsTracked: number;
};

export function statusPath() { return `${DATA}/status.json`; }

export function writeStatus(engine: Engine, file = statusPath()) {
  try {
    if (!existsSync(DATA)) mkdirSync(DATA, { recursive: true });
    const s = engine.risk.s;
    const positions = engine.open().map<LivePosition>(p => {
      const t = engine.cache.get(p.mint);
      const st = engine.analyzer.state(p.mint);
      const price = t?.priceUsd || p.entryPrice;
      const x = p.entryPrice ? price / p.entryPrice : 0;
      const invested = p.investedSol ?? p.sizeSol;
      const valueSol = p.sizeSol * p.remainingPct / 100 * x;
      const pnlSol = p.realizedSol + valueSol - invested;
      return {
        id: p.id, mint: p.mint, symbol: p.symbol, strategy: p.strategy ?? 'momentum', planLabel: p.plan?.label,
        entryPrice: p.entryPrice, price, x, peakX: p.entryPrice ? p.peakPrice / p.entryPrice : 0,
        health: st?.health, flow: st?.flow, flowFast: st?.flowFast,
        remainingPct: p.remainingPct, investedSol: invested, realizedSol: p.realizedSol,
        valueSol, pnlSol, pnlPct: invested ? pnlSol / invested * 100 : 0,
        ageSec: Math.round((Date.now() - p.openedAt) / 1000), tpHit: p.tpHit, adds: p.adds ?? 0, openedAt: p.openedAt,
      };
    });
    const payload: BotStatus = {
      at: Date.now(), pid: process.pid, mode: engine.mode,
      halted: !!s.halted, hardStop: !!s.hardStop, pauseUntil: s.pauseUntil ?? 0,
      balance: s.balance, equity: engine.equity(), dayDD: engine.risk.dayDD(), feesSol: s.feesSol ?? 0,
      lossStreak: s.lossStreak ?? 0,
      openCount: positions.length, positions,
      narratives: engine.narratives.top(8),
      devsTracked: Object.keys(engine.devs.devs).length,
    };
    writeFileSync(`${file}.tmp`, JSON.stringify(payload));
    renameSync(`${file}.tmp`, file);
  } catch { /* телеметрия не должна мешать торговле */ }
}
