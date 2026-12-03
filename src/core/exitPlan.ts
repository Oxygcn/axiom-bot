// План выхода для конкретной монеты — строится в момент входа по статистике сигнала.
// Хороший дев, чьи токены обычно растут в 3–5 раз → большая часть продаётся на +100…+300%, остаток едет
// с широким трейлингом. Слабый сигнал → обычные выходы из config.exits. Дальше план подстраивается
// в реальном времени по состоянию монеты (positions.ts: health, фиксация прибыли на откате, слабость).
import type { Signal } from './types.ts';
import { cfgOf } from './strategies/index.ts';

export type ExitPlan = {
  label: string;
  takeProfits?: { x: number; sellPct: number }[];
  trailingPct?: number;
  trailingTiers?: { fromX: number; pct: number }[];
  stopLossPct?: number;
  timeStopSec?: number;
};
const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));
const r1 = (x: number) => Math.round(x * 10) / 10;

export function planExits(sig: Signal): ExitPlan | undefined {
  const plan = cfgOf(sig.strategy as any).plan;
  if (!plan || plan.enabled === false) return undefined;
  const m = sig.meta ?? {};

  if (sig.strategy === 'dev' && m.dev) {
    const d = m.dev;
    const elite = d.cls === 'white' || (d.success >= (plan.eliteMinSuccess ?? 3) && d.rate >= (plan.eliteMinRate ?? 0.5));
    // Цель — ниже медианного пика дева (нельзя рассчитывать продать на самом верху)
    const hist = d.medianPeakX ? d.medianPeakX * (plan.targetOfMedian ?? 0.7) : undefined;
    const target = r1(clamp(hist ?? (elite ? plan.eliteTargetX ?? 5 : plan.defaultTargetX ?? 3.5), plan.minTargetX ?? 2.5, plan.maxTargetX ?? 8));
    const first = plan.firstTpX ?? 2;
    const mid = r1(clamp((first + target) / 2, first + 0.5, target - 0.5));
    const lp = plan.ladderPct ?? 25;
    const tps = target - first >= 1.5 ? [{ x: first, sellPct: lp }, { x: mid, sellPct: lp }, { x: target, sellPct: lp }] : [{ x: first, sellPct: lp + 10 }, { x: target, sellPct: lp + 15 }];
    const trail = elite ? plan.eliteMoonbagTrailPct ?? 45 : plan.moonbagTrailPct ?? 40;
    return { label: `dev ${elite ? 'elite' : 'good'} цель x${target}`, takeProfits: tps, trailingPct: trail,
      trailingTiers: [{ fromX: 1, pct: trail }, { fromX: target * 1.5, pct: trail - 5 }] };
  }

  if (sig.strategy === 'early' && m.early) {
    // Вход на откате: стоп под локальным минимумом (если его пробили — сценарий отскока сломан)
    if (m.early.kind === 'dip' && m.early.stopPx && sig.price) {
      const below = (1 - m.early.stopPx * (1 - (plan.dipStopBelowLowPct ?? 5) / 100) / sig.price) * 100;
      const sl = Math.round(clamp(below, plan.dipMinStopPct ?? 12, plan.dipMaxStopPct ?? 25));
      return { label: `early dip, стоп −${sl}% (под минимумом)`, stopLossPct: sl, ...(plan.dipTakeProfits ? { takeProfits: plan.dipTakeProfits } : {}) };
    }
    return { label: 'early ignition' };
  }

  if (sig.strategy === 'narrative' && m.narrative) {
    const n = m.narrative;
    const strong = n.rank === 1 && (n.runners >= (plan.strongMinRunners ?? 2) || n.manual);
    if (strong) return { label: `narr сильный "${n.word}"`, takeProfits: plan.strongTakeProfits ?? [{ x: 2, sellPct: 30 }, { x: 3.5, sellPct: 30 }], trailingPct: plan.strongTrailPct ?? 35 };
    return { label: `narr "${n.word}"` };
  }
  return undefined;
}
