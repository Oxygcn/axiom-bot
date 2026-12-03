import type { Page } from 'playwright';
export type FrameHandler = (url: string, text: string) => void;
/** Подписка на все WebSocket-сообщения, которые получает страница */
export function interceptWs(page: Page, onFrame: FrameHandler) {
  page.on('websocket', ws => {
    const url = ws.url();
    ws.on('framereceived', f => {
      const text = typeof f.payload === 'string' ? f.payload : f.payload.toString('utf8');
      onFrame(url, text);
    });
  });
}
