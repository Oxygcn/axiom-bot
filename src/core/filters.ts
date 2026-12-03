import { config } from '../infra/config.ts';
import type { Token } from './types.ts';
/** Возвращает список причин отказа в виде «ключ детали». Пустой массив = токен прошёл.
 *  Ключ (первое слово) стабильный — по нему replay/sweep считают статистику */
export function rejectReasons(t: Token, overrides?: Record<string, unknown>): string[] {
  const f = overrides ? { ...config.filters, ...overrides } : config.filters;
  const r: string[] = [];
  if (t.liquidity < f.minLiquidity) r.push(`liq ${t.liquidity}`);
  if (t.top10Pct > f.maxTop10Pct) r.push(`top10 ${t.top10Pct.toFixed(1)}`);
  if (t.devPct > f.maxDevPct) r.push(`dev ${t.devPct.toFixed(1)}`);
  if (t.bundlePct > f.maxBundlePct) r.push(`bundle ${t.bundlePct.toFixed(1)}`);
  if (f.requireSocial && !t.socials.twitter && !t.socials.telegram && !t.socials.website) r.push('socials нет');
  if (t.ageSec > f.maxAgeSec) r.push(`old ${Math.round(t.ageSec)}`);
  if (t.holders < f.minHolders) r.push(`holders ${t.holders}`);
  if (t.mintAuthority) r.push('mint_auth on');
  if (t.freezeAuthority) r.push('freeze_auth on');
  if (t.snipersPct !== undefined && t.snipersPct > f.maxSnipersPct) r.push(`snipers ${t.snipersPct.toFixed(1)}`);
  if (!t.priceUsd) r.push('price нет');
  return r;
}
