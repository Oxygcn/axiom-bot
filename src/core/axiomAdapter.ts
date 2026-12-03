// Адаптер под реальный формат Axiom (по данным разведки 23.10):
// текстовые кадры: {"room": "...", "seq": "...", "content": ...}
//   new_pairs   — новые токены Solana (полная карточка)
//   migrations  — {from, to}: переход пары с бондинг-кривой на AMM
//   sol_price   — цена SOL в $
// бинарные кадры: MessagePack — апдейты Pulse (цена/mcap/объём/холдеры) — маппинг полей уточняется
import type { Token } from './types.ts';
import { tryDecodeB64 } from '../infra/msgpack.ts';
import { PulseState } from './pulse.ts';

export const pulse = new PulseState();

export type AxiomEvent =
  | { kind: 'token'; token: Token }
  | { kind: 'migration'; fromPair: string; toPair: string }
  | { kind: 'solPrice'; usd: number }
  | { kind: 'binary'; data: unknown }
  | { kind: 'other'; room: string };

const age = (iso?: string) => (iso ? Math.max(0, (Date.now() - Date.parse(iso)) / 1000) : 0);

const U = undefined as unknown as number; // «нет данных»

export function newPairToToken(c: any): Token {
  return {
    mint: c.token_address, pair: c.pair_address, symbol: c.token_ticker ?? '?', name: c.token_name,
    ageSec: age(c.open_trading ?? c.created_at),
    mcap: U, priceUsd: U, liquidity: Number(c.initial_liquidity_sol ?? 0), volume: U,
    holders: U, top10Pct: Number(c.top_10_holders ?? 0), devPct: Number(c.dev_holds_percent ?? 0),
    bundlePct: U, snipersPct: Number(c.snipers_hold_percent ?? 0),
    buys: U, sells: U,
    socials: { twitter: c.twitter ?? undefined, telegram: c.telegram ?? undefined, website: c.website ?? undefined },
    migrated: false, protocol: c.protocol, deployer: c.deployer_address,
    mintAuthority: c.mint_authority ?? null, freezeAuthority: c.freeze_authority ?? null, lpBurned: c.lp_burned,
    seenAt: Date.now(), raw: c,
  };
}

export function parseAxiomFrame(text: string, binary: boolean): AxiomEvent[] {
  if (binary) {
    const d = tryDecodeB64(text); if (d === undefined) return [];
    const evs: AxiomEvent[] = [{ kind: 'binary', data: d }];
    for (const pair of pulse.apply(d)) { const t = pulse.toToken(pair); if (t) evs.push({ kind: 'token', token: t }); }
    return evs;
  }
  let j: any; try { j = JSON.parse(text); } catch { return []; }
  if (!j || typeof j !== 'object' || !('room' in j)) return [];
  const c = j.content;
  switch (j.room) {
    case 'new_pairs': return c?.token_address ? [{ kind: 'token', token: newPairToToken(c) }] : [];
    case 'migrations': return c?.from ? [{ kind: 'migration', fromPair: c.from, toPair: c.to }] : [];
    case 'sol_price': pulse.solUsd = Number(c) || pulse.solUsd; return [{ kind: 'solPrice', usd: Number(c) }];
    default: return [{ kind: 'other', room: j.room.startsWith('s:') ? 's:<pool>' : j.room }];
  }
}
