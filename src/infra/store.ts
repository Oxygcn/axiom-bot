// Простое хранилище в JSONL-файлах. Позже можно заменить на PostgreSQL.
import { appendFileSync, mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
const DIR = 'data';
if (!existsSync(DIR)) mkdirSync(DIR, { recursive: true });
export const store = {
  append(table: string, row: object) {
    appendFileSync(`${DIR}/${table}.jsonl`, JSON.stringify({ t: Date.now(), ...row }) + '\n');
  },
  saveState(name: string, obj: unknown) { writeFileSync(`${DIR}/${name}.json`, JSON.stringify(obj, null, 2)); },
  loadState<T>(name: string, def: T): T {
    const p = `${DIR}/${name}.json`;
    return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : def;
  },
};
