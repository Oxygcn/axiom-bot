// Превращает сырые WS/DOM данные в Token. Формат Axiom неизвестен заранее —
// поэтому ищем объекты рекурсивно и маппим поля по config.fieldMap (правится после разведки).
import { config } from '../infra/config.ts';
import type { Token } from './types.ts';

const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const fm: Record<string, string[]> = config.fieldMap;

function pick(o: any, key: string): any {
  for (const k of fm[key] ?? []) if (o?.[k] !== undefined && o[k] !== null) return o[k];
  return undefined;
}
const num = (v: any, d = 0) => (v === undefined || v === '' || isNaN(Number(v)) ? d : Number(v));
const pct = (v: any) => num(v); // Axiom отдаёт проценты уже в виде 0..100

function toAgeSec(v: any): number {
  if (v === undefined) return 0;
  const t = typeof v === 'number' ? (v < 1e12 ? v * 1000 : v) : Date.parse(v);
  return isNaN(t) ? 0 : Math.max(0, (Date.now() - t) / 1000);
}

export function objectToToken(o: any): Token | null {
  const mint = pick(o, 'mint');
  if (typeof mint !== 'string' || !MINT_RE.test(mint)) return null;
  return {
    mint, pair: pick(o, 'pair'),
    symbol: String(pick(o, 'symbol') ?? '?'), name: pick(o, 'name'),
    ageSec: toAgeSec(pick(o, 'createdAt')),
    mcap: num(pick(o, 'mcap')), priceUsd: num(pick(o, 'priceUsd')),
    liquidity: num(pick(o, 'liquidity')), volume: num(pick(o, 'volume')),
    holders: num(pick(o, 'holders')), top10Pct: pct(pick(o, 'top10Pct')),
    devPct: pct(pick(o, 'devPct')), bundlePct: pct(pick(o, 'bundlePct')),
    buys: num(pick(o, 'buys')), sells: num(pick(o, 'sells')),
    socials: { twitter: pick(o, 'twitter') || undefined, telegram: pick(o, 'telegram') || undefined, website: pick(o, 'website') || undefined },
    migrated: Boolean(pick(o, 'migrated')), seenAt: Date.now(), raw: o,
  };
}

/** Рекурсивно обходит JSON и достаёт все объекты, похожие на токен */
export function extractTokens(payload: unknown, out: Token[] = [], depth = 0): Token[] {
  if (depth > 6 || payload === null || typeof payload !== 'object') return out;
  if (!Array.isArray(payload)) { const t = objectToToken(payload); if (t) { out.push(t); return out; } }
  for (const v of Array.isArray(payload) ? payload : Object.values(payload)) extractTokens(v, out, depth + 1);
  return out;
}

export function parseFrame(text: string): Token[] {
  try { return extractTokens(JSON.parse(text)); } catch { return []; }
}

/** Кэш токенов: новые данные дополняют старые (WS часто шлёт частичные апдейты) */
export class TokenCache {
  map = new Map<string, Token>();
  upsert(t: Token): Token {
    const prev = this.map.get(t.mint);
    const base: Token = prev ?? { mint: t.mint, symbol: '?', ageSec: 0, mcap: 0, priceUsd: 0, liquidity: 0, volume: 0, holders: 0,
      top10Pct: 0, devPct: 0, bundlePct: 0, buys: 0, sells: 0, socials: {}, migrated: false, seenAt: Date.now() };
    const merged: Token = { ...base };
    for (const [k, v] of Object.entries(t)) {
      if (v === undefined || v === null || v === '?') continue; // undefined = «нет данных», не затираем
      if (k === 'socials') { for (const [sk, sv] of Object.entries(v as object)) if (sv) (merged.socials as any)[sk] = sv; continue; }
      if (k === 'migrated') { merged.migrated = merged.migrated || Boolean(v); continue; }
      (merged as any)[k] = v;
    }
    this.map.set(t.mint, merged);
    return merged;
  }
  get(mint: string) { return this.map.get(mint); }
}
