// Режим cdp: логин не нужен — входи прямо в Chrome, открытом через start-chrome.
// Режим playwright: один раз войди руками (вход через Google там не работает — используй email).
import { openSession } from './browser/session.ts';
import { config } from './infra/config.ts';
if (config.browser?.mode === 'cdp') {
  console.log('Режим cdp: запусти start-chrome.bat / start-chrome.sh и войди в Axiom в этом Chrome. Отдельный логин не нужен.');
  process.exit(0);
}
const ctx = await openSession(false);
const page = await ctx.newPage();
await page.goto(config.axiomUrl);
console.log('Войди в Axiom в открывшемся окне, потом закрой браузер.');
await new Promise(r => ctx.on('close', r));
