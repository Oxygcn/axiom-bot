// config.json + (необязательно) профиль поверх него: --profile=small или AXIOM_PROFILE=small → profiles/small.json
// Профиль содержит только отличия от config.json, объекты сливаются рекурсивно, массивы заменяются целиком.
import { readFileSync } from 'node:fs';

const read = (rel: string) => JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8'));
function merge(a: any, b: any): any {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return b;
  const out = { ...(a && typeof a === 'object' && !Array.isArray(a) ? a : {}) };
  for (const [k, v] of Object.entries(b)) out[k] = merge(out[k], v);
  return out;
}

export const profile = process.argv.find(a => a.startsWith('--profile='))?.slice(10) || process.env.AXIOM_PROFILE || '';

function readMerged() {
  return profile ? merge(read('../../config.json'), read(`../../profiles/${profile}.json`)) : read('../../config.json');
}

export const config = readMerged();
export type Config = typeof config;

/** Переносит свежий конфиг в существующий объект: ссылки, взятые при старте (config.risk, config.exits), остаются валидными. */
function assignInPlace(target: any, src: any) {
  for (const [k, v] of Object.entries(src)) {
    const cur = target[k];
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      if (!cur || typeof cur !== 'object' || Array.isArray(cur)) target[k] = {};
      assignInPlace(target[k], v);
    } else target[k] = Array.isArray(v) ? [...v] : v;
  }
  for (const k of Object.keys(target)) if (!(k in src)) delete target[k];
}

/** Перечитывает config.json (и профиль) без рестарта. Применяется на следующем тике движка. */
export function reloadConfig(): Config {
  assignInPlace(config, readMerged());
  return config;
}
