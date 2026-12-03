// Декодер бинарного протокола Pulse (wss://pulse-unified*.axiom.trade, proto=2, MessagePack)
// Кадр: [chain, [op, ...]], операции:
//   [0, {newPairs:[row], finalStretch:[row], migrated:[row]}] — полный снимок колонок
//   [1, pairAddress, [[fieldIndex, value], ...]]              — обновление полей строки
//   [2, [listName, row]]                                       — новая строка в колонке
//   [3, [listName, pairAddress]]                               — строка удалена из колонки
// row — массив из ~57 полей, индексы задаются в config.pulse.fields
import { config } from '../infra/config.ts';
import type { Token } from './types.ts';

const F: Record<string, number> = config.pulse.fields;
const CHAINS = new Set<string>(config.pulse.chains);
type Row = { list: string; stage: string; data: unknown[] };
const SOL_ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/; // строки других сетей (0x…) отбрасываем

export class PulseState {
  rows = new Map<string, Row>(); // pairAddress → строка
  solUsd = 0;

  /** Применяет кадр и возвращает пары, которые изменились */
  apply(frame: unknown): string[] {
    if (!Array.isArray(frame) || !CHAINS.has(frame[0]) || !Array.isArray(frame[1])) return [];
    const changed = new Set<string>();
    for (const op of frame[1] as any[]) {
      if (!Array.isArray(op)) continue;
      switch (op[0]) {
        case 0: // снимок
          for (const [list, rows] of Object.entries(op[1] ?? {}))
            for (const r of rows as unknown[][]) { const pair = String(r[F.pair]); this.rows.set(pair, { list, stage: list, data: [...r] }); changed.add(pair); }
          break;
        case 1: { // апдейт полей
          const row = this.rows.get(op[1]); if (!row) break;
          for (const [i, v] of op[2] ?? []) row.data[i] = v;
          changed.add(op[1]); break;
        }
        case 2: { // добавление
          const [list, r] = op[1] ?? []; if (!Array.isArray(r)) break;
          const pair = String(r[F.pair]); this.rows.set(pair, { list, stage: list, data: [...r] }); changed.add(pair); break;
        }
        case 3: { // удаление из колонки (токен «уехал» из Pulse — данные оставляем, но больше не обновятся)
          // Токен при переходе между колонками сначала добавляется в новую, потом удаляется из старой.
          // Помечаем «ушёл» только если удаляют из той колонки, где он сейчас, иначе теряем стадию.
          const [list, pair] = op[1] ?? []; const row = this.rows.get(pair); if (row && row.list === list) row.list = 'removed'; break;
        }
      }
    }
    return [...changed];
  }

  toToken(pair: string): Token | null {
    const row = this.rows.get(pair); if (!row) return null;
    const d = row.data;
    if (!SOL_ADDR.test(String(d[F.mint]))) return null; const n = (k: string) => Number(d[F[k]] ?? 0) || 0; const s = (k: string) => (d[F[k]] as string) || undefined;
    const supply = n('supply') || 1e9;
    const mcapSol = n('mcapSol');
    const open = s('openTrading');
    return {
      mint: String(d[F.mint]), pair, symbol: s('symbol') ?? '?', name: s('name'),
      ageSec: open ? Math.max(0, (Date.now() - Date.parse(open)) / 1000) : 0,
      mcap: mcapSol, // в SOL
      // Цена всегда в SOL. Раньше умножали на курс SOL, но курс приходит не сразу:
      // до первого sol_price цена была в SOL, после — в $, и иксы прыгали в ~200 раз.
      // Поле называется priceUsd по историческим причинам, PnL всё равно считается в SOL.
      priceUsd: mcapSol / supply,
      liquidity: n('liquiditySol'), volume: n('volumeSol'), holders: n('holders'),
      top10Pct: n('top10Pct'), devPct: n('devPct'), snipersPct: n('snipersPct'), bundlePct: n('bundlePct'),
      buys: n('buys'), sells: n('sells'), bondingPct: typeof F.bondingPct === 'number' && d[F.bondingPct] != null ? n('bondingPct') : undefined,
      socials: { twitter: s('twitter'), telegram: s('telegram'), website: s('website') },
      migrated: row.stage === 'migrated', stage: row.stage, protocol: s('protocol'), deployer: s('deployer'),
      devCreated: typeof F.devCreated === 'number' ? n('devCreated') : undefined,
      devMigrated: typeof F.devMigrated === 'number' ? n('devMigrated') : undefined,
      seenAt: Date.now(),
    };
  }
}
