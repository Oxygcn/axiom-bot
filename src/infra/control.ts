// Командная очередь для панели: CRM пишет data/control.json, бот разбирает новые команды каждые пару секунд.
// Так панель управляет живым процессом, не открывая портов и не ломая модель «бот — единственный писатель состояния».
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

export type ControlCmd = 'halt' | 'resume' | 'close' | 'reload';
export type ControlCommand = { id: number; cmd: ControlCmd; arg?: string; at: number };
type ControlFile = { seq: number; cmds: ControlCommand[] };

const DATA = 'data';
const FILE = `${DATA}/control.json`;
const STATE = `${DATA}/control-state.json`;
const LOG = `${DATA}/control-log.jsonl`;
const KEEP = 100;
const EXPIRE_MS = 120_000; // команда старше двух минут на момент старта бота — уже неактуальна

function ensureDir() {
  if (!existsSync(DATA)) mkdirSync(DATA, { recursive: true });
}

function writeAtomic(file: string, text: string) {
  ensureDir();
  writeFileSync(`${file}.tmp`, text);
  renameSync(`${file}.tmp`, file);
}

function readJson<T>(file: string, fallback: T): T {
  try {
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback;
  } catch {
    return fallback;
  }
}

export function readCommands(): ControlFile {
  const f = readJson<ControlFile>(FILE, { seq: 0, cmds: [] });
  if (!Array.isArray(f.cmds)) f.cmds = [];
  if (!Number.isFinite(f.seq)) f.seq = f.cmds.at(-1)?.id ?? 0;
  return f;
}

/** Поставить команду в очередь. Вернёт её с присвоенным id (по нему CRM видит результат в логе). */
export function queueCommand(cmd: ControlCmd, arg?: string): ControlCommand {
  const f = readCommands();
  const c: ControlCommand = { id: f.seq + 1, cmd, arg, at: Date.now() };
  f.seq = c.id;
  f.cmds = [...f.cmds, c].slice(-KEEP);
  writeAtomic(FILE, JSON.stringify(f, null, 2) + '\n');
  return c;
}

function logResult(c: ControlCommand, status: 'ok' | 'error' | 'expired', result: string) {
  try {
    appendFileSync(LOG, JSON.stringify({ t: Date.now(), id: c.id, cmd: c.cmd, arg: c.arg, status, result }) + '\n');
  } catch { /* лог панели не должен ронять бота */ }
}

export type ControlHandler = (c: ControlCommand) => Promise<string> | string;

/** Запускает разбор очереди. Возвращает функцию остановки. */
export function startControl(handler: ControlHandler, everyMs = 1500): () => void {
  const bootAt = Date.now();
  let lastId = readJson<{ lastId?: number }>(STATE, {}).lastId ?? 0;
  let busy = false;

  const run = async () => {
    if (busy) return;
    busy = true;
    try {
      const f = readCommands();
      for (const c of f.cmds) {
        if (c.id <= lastId) continue;
        lastId = c.id;
        writeAtomic(STATE, JSON.stringify({ lastId }) + '\n');
        if (!Number.isFinite(c.at) || c.at < bootAt - EXPIRE_MS) {
          logResult(c, 'expired', 'команда устарела до запуска бота');
          continue;
        }
        try {
          const result = await handler(c);
          logResult(c, 'ok', String(result ?? ''));
        } catch (e: any) {
          logResult(c, 'error', e?.message ?? String(e));
        }
      }
    } finally {
      busy = false;
    }
  };

  const timer = setInterval(() => { run().catch(() => {}); }, everyMs);
  timer.unref?.();
  run().catch(() => {});
  return () => clearInterval(timer);
}
