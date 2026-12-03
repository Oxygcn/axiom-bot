import { config } from './config.ts';
export async function notify(text: string) {
  const tg = config.telegram;
  if (!tg.enabled || !tg.botToken) return;
  try {
    await fetch(`https://api.telegram.org/bot${tg.botToken}/sendMessage`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: tg.chatId, text }),
    });
  } catch { /* не валим бота из-за телеги */ }
}
// Kill-switch: опрашиваем команды /stop /start /status
export function startTelegramControl(onCmd: (cmd: string) => string) {
  const tg = config.telegram;
  if (!tg.enabled || !tg.botToken) return;
  let offset = 0;
  const poll = async () => {
    try {
      const r = await fetch(`https://api.telegram.org/bot${tg.botToken}/getUpdates?timeout=25&offset=${offset}`);
      const j: any = await r.json();
      for (const u of j.result ?? []) {
        offset = u.update_id + 1;
        const msg = u.message;
        if (String(msg?.chat?.id) !== String(tg.chatId)) continue;
        await notify(onCmd(String(msg.text ?? '').trim()));
      }
    } catch { await new Promise(r => setTimeout(r, 3000)); }
    poll();
  };
  poll();
}
