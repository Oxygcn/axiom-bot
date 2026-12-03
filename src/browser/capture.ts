// Универсальный сбор сетевых данных страницы:
// 1) WebSocket самой страницы (через CDP Network) — ловит и текстовые, и бинарные кадры
// 2) WebSocket внутри Web/Shared/Service Worker'ов (Axiom может держать сокет в воркере)
// 3) JSON-ответы fetch/XHR (если данные приходят не через сокет, а опросом)
import type { Browser, BrowserContext, Page } from 'playwright';

export type Source = 'ws-page' | 'ws-worker' | 'http';
/** text — строка для текстовых кадров, base64 для бинарных (binary=true) */
export type FrameHandler = (src: Source, url: string, text: string, binary: boolean) => void;
export type Diag = { wsCreated: string[]; workers: string[]; httpJson: Record<string, number>; errors: string[] };

export async function startCapture(ctx: BrowserContext, page: Page, browser: Browser | undefined, onFrame: FrameHandler): Promise<Diag> {
  const diag: Diag = { wsCreated: [], workers: [], httpJson: {}, errors: [] };
  // CDP отдаёт бинарные кадры (opcode 2) уже в base64 — оставляем как есть, без порчи байтов
  const decode = (payload: string, _opcode: number) => payload;

  // 1) WS страницы через CDP
  try {
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Network.enable');
    const wsUrls = new Map<string, string>();
    cdp.on('Network.webSocketCreated', (e: any) => { wsUrls.set(e.requestId, e.url); diag.wsCreated.push(e.url); });
    cdp.on('Network.webSocketFrameReceived', (e: any) =>
      onFrame('ws-page', wsUrls.get(e.requestId) ?? '?', decode(e.response.payloadData, e.response.opcode), e.response.opcode === 2));
  } catch (err) { diag.errors.push('page cdp: ' + (err as Error).message); }

  // 2) WS внутри воркеров (через браузерную CDP-сессию, режим без flatten)
  if (browser) {
    try {
      const b = await browser.newBrowserCDPSession();
      const sessions = new Map<string, Map<string, string>>(); // sessionId → (requestId → url)
      let msgId = 1000;
      b.on('Target.targetCreated', async (e: any) => {
        const t = e.targetInfo;
        if (!['worker', 'shared_worker', 'service_worker'].includes(t.type)) return;
        diag.workers.push(`${t.type} ${t.url}`);
        try {
          const { sessionId } = await b.send('Target.attachToTarget', { targetId: t.targetId, flatten: false }) as any;
          sessions.set(sessionId, new Map());
          await b.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id: msgId++, method: 'Network.enable' }) });
        } catch (err) { diag.errors.push('worker attach: ' + (err as Error).message); }
      });
      b.on('Target.receivedMessageFromTarget', (e: any) => {
        const urls = sessions.get(e.sessionId); if (!urls) return;
        const m = JSON.parse(e.message);
        if (m.method === 'Network.webSocketCreated') { urls.set(m.params.requestId, m.params.url); diag.wsCreated.push('[worker] ' + m.params.url); }
        if (m.method === 'Network.webSocketFrameReceived') {
          const r = m.params.response;
          onFrame('ws-worker', urls.get(m.params.requestId) ?? '?', decode(r.payloadData, r.opcode), r.opcode === 2);
        }
      });
      await b.send('Target.setDiscoverTargets', { discover: true });
    } catch (err) { diag.errors.push('browser cdp: ' + (err as Error).message); }
  }

  // 3) JSON-ответы HTTP
  page.on('response', async res => {
    const type = res.request().resourceType();
    if (type !== 'fetch' && type !== 'xhr') return;
    if (!(res.headers()['content-type'] ?? '').includes('json')) return;
    const u = res.url().split('?')[0];
    diag.httpJson[u] = (diag.httpJson[u] ?? 0) + 1;
    try { onFrame('http', u, await res.text(), false); } catch { /* тело недоступно */ }
  });

  return diag;
}
