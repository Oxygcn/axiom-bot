export type Token = {
  mint: string; pair?: string; symbol: string; name?: string;
  ageSec: number; mcap: number; priceUsd: number; liquidity: number; volume: number;
  holders: number; top10Pct: number; devPct: number; bundlePct: number;
  buys: number; sells: number;
  socials: { twitter?: string; telegram?: string; website?: string };
  migrated: boolean; seenAt: number; raw?: unknown;
  snipersPct?: number; bondingPct?: number; stage?: string; protocol?: string; deployer?: string;
  mintAuthority?: string | null; freezeAuthority?: string | null; lpBurned?: number;
  devCreated?: number; devMigrated?: number; // из Pulse, если найдены индексы полей
};
export type Signal = { mint: string; symbol: string; score: number; reasons: string[]; price: number; at: number; strategy?: string; meta?: any };
export type Position = {
  id: string; mint: string; symbol: string; entryPrice: number; sizeSol: number;
  remainingPct: number; peakPrice: number; openedAt: number; tpHit: number[];
  realizedSol: number; closed: boolean; closeReason?: string;
  strategy?: string; entryDevPct?: number; feesSol?: number;
  slSince?: number; trailSince?: number; reentry?: boolean;
  plan?: import('./exitPlan.ts').ExitPlan;  // индивидуальный план выхода
  investedSol?: number;                     // всего вложено с докупками
  adds?: number;                            // сколько раз докупали
  tpArm?: { i: number; high: number };      // тейк «взведён»: ждём отката от локального пика
  weakSince?: number;
};
export type OrderSide = 'buy' | 'sell';
export type Order = { side: OrderSide; mint: string; symbol: string; sol?: number; pct?: number; reason: string };
export interface Broker {
  buy(o: Order, price: number): Promise<boolean>;
  sell(o: Order, price: number): Promise<boolean>;
}
