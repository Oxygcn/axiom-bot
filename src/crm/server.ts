// Локальная панель управления ботом: http://127.0.0.1:4317
// Без зависимостей и сборки: node:http + статика из src/crm/public.
// Панель только читает данные бота; действия (стоп, закрытие, списки девов) идут через data/control.json.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { extname, join, resolve, sep } from 'node:path';
import * as db from './data.ts';
import { queueCommand, type ControlCmd } from '../infra/control.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
process.chdir(ROOT); // все файлы бота (data/*, config.json) читаются относительно корня проекта
const PUBLIC = join(ROOT, 'src', 'crm', 'public');

const arg = (name: string) => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const PORT = Number(arg('port') || process.env.CRM_PORT || 4317);
const HOST = process.env.CRM_HOST || '127.0.0.1';

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2',
};

const FONT_EXT = new Set(['.ttf', '.woff2']);

function sendJson(res: ServerResponse, status: number, data: unknown) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

async function readBody(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 64 * 1024) throw new HttpError(413, 'тело запроса слишком большое');
    chunks.push(chunk as Buffer);
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new HttpError(400, 'ожидался JSON'); }
}

const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function num(url: URL, key: string, fallback: number): number {
  const v = Number(url.searchParams.get(key));
  return Number.isFinite(v) ? v : fallback;
}

async function api(req: IncomingMessage, res: ServerResponse, path: string, url: URL, method: string) {
  if (method === 'GET') {
    if (path === '/api/overview') return sendJson(res, 200, db.overview());
    if (path === '/api/positions') {
      const scope = url.searchParams.get('scope') === 'closed' ? 'closed' : 'open';
      return sendJson(res, 200, db.positionsView(scope, num(url, 'limit', 200)));
    }
    if (path === '/api/trades') {
      return sendJson(res, 200, db.listTrades({
        limit: num(url, 'limit', 100),
        offset: num(url, 'offset', 0),
        side: url.searchParams.get('side') ?? undefined,
        strategy: url.searchParams.get('strategy') ?? undefined,
        q: url.searchParams.get('q') ?? undefined,
        days: num(url, 'days', 0),
      }));
    }
    if (path === '/api/signals') return sendJson(res, 200, { items: db.listSignals(num(url, 'limit', 150)) });
    if (path === '/api/devs') {
      return sendJson(res, 200, db.listDevs({
        q: url.searchParams.get('q') ?? undefined,
        cls: url.searchParams.get('cls') ?? undefined,
        sort: url.searchParams.get('sort') ?? undefined,
        dir: url.searchParams.get('dir') ?? undefined,
        limit: num(url, 'limit', 50),
        offset: num(url, 'offset', 0),
        hasNote: url.searchParams.get('hasNote') === '1',
      }));
    }
    if (path === '/api/config') return sendJson(res, 200, db.configView());
    if (path === '/api/control') return sendJson(res, 200, db.controlView());
    if (path === '/api/export/trades.csv') {
      const csv = db.exportTradesCsv();
      res.writeHead(200, {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': 'attachment; filename="axiom-trades.csv"',
        'cache-control': 'no-store',
      });
      return res.end(csv);
    }
    const detail = path.match(/^\/api\/devs\/([1-9A-HJ-NP-Za-km-z]{32,44})$/);
    if (detail) return sendJson(res, 200, db.devDetail(detail[1]));
    throw new HttpError(404, 'нет такого эндпоинта');
  }

  if (method === 'POST') {
    if (path === '/api/control') {
      const body = await readBody(req);
      const cmd = String(body.cmd ?? '') as ControlCmd;
      if (!['halt', 'resume', 'close', 'reload'].includes(cmd)) throw new HttpError(400, `неизвестная команда: ${cmd}`);
      const argValue = body.arg === undefined ? undefined : String(body.arg);
      if (cmd === 'close' && !ADDR.test(argValue ?? '')) throw new HttpError(400, 'нужен mint позиции');
      const queued = queueCommand(cmd, argValue);
      return sendJson(res, 202, { queued });
    }
    const m = path.match(/^\/api\/devs\/([1-9A-HJ-NP-Za-km-z]{32,44})\/(class|note)$/);
    if (m) {
      const body = await readBody(req);
      if (m[2] === 'class') {
        const cls = String(body.cls ?? '');
        if (!['white', 'black', 'auto'].includes(cls)) throw new HttpError(400, 'cls: white | black | auto');
        return sendJson(res, 200, { ...db.setDevClass(m[1], cls as 'white' | 'black' | 'auto'), cls });
      }
      return sendJson(res, 200, { note: db.saveDevNote(m[1], {
        note: typeof body.note === 'string' ? body.note : '',
        tags: Array.isArray(body.tags) ? body.tags.map(String) : [],
      }) });
    }
    throw new HttpError(404, 'нет такого эндпоинта');
  }

  throw new HttpError(405, 'метод не поддерживается');
}

async function serveStatic(res: ServerResponse, path: string) {
  const rel = path === '/' ? '/index.html' : path;
  const file = resolve(PUBLIC, '.' + rel);
  if (file !== PUBLIC && !file.startsWith(PUBLIC + sep)) throw new HttpError(403, 'forbidden');
  let data: Buffer;
  try { data = await readFile(file); }
  catch { throw new HttpError(404, 'файл не найден'); }
  res.writeHead(200, {
    'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
    'content-length': data.length,
    // Шрифты не меняются между перезапусками — пусть браузер держит их сутки.
    'cache-control': FONT_EXT.has(extname(file)) ? 'public, max-age=86400' : 'no-cache',
  });
  res.end(data);
}

const server = createServer(async (req, res) => {
  const started = performance.now();
  const path = (() => {
    try { return decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname); }
    catch { return '/'; }
  })();
  try {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (path.startsWith('/api/')) await api(req, res, path, url, req.method ?? 'GET');
    else await serveStatic(res, path);
  } catch (e: any) {
    const status = e instanceof HttpError ? e.status : 500;
    if (status >= 500) console.error(`[crm] ${req.method} ${path}`, e);
    if (!res.headersSent) sendJson(res, status, { error: e?.message ?? 'внутренняя ошибка панели' });
    else res.end();
  } finally {
    if (process.env.CRM_LOG) console.log(`[crm] ${req.method} ${path} ${Math.round(performance.now() - started)}ms`);
  }
});

server.listen(PORT, HOST, () => {
  console.log(`CRM: http://${HOST}:${PORT}`);
  console.log('Панель читает data/* — торговый бот может работать параллельно.');
});
