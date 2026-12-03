// ЭТАПЫ 3–5: бумажная (--mode=paper) или реальная (--mode=live) торговля
import { openSession, getCdpBrowser, getAxiomPage } from './browser/session.ts';
import { startCapture } from './browser/capture.ts';
import { AxiomUiBroker } from './browser/executor.ts';
import { parseAxiomFrame } from './core/axiomAdapter.ts';
import { PaperBroker } from './core/paperBroker.ts';
import { Engine } from './core/engine.ts';
import { config, reloadConfig } from './infra/config.ts';
import { log } from './infra/logger.ts';
import { notify, startTelegramControl } from './infra/telegram.ts';
import { writeStatus } from './infra/status.ts';
import { startControl } from './infra/control.ts';

const mode = process.argv.includes('--mode=live') ? 'live' : 'paper';
const engine = new Engine(mode);
const ctx = await openSession();
engine.broker = mode === 'live' ? new AxiomUiBroker(ctx, engine.cache) : new PaperBroker();

const feed = await getAxiomPage(ctx);
await startCapture(ctx, feed, getCdpBrowser(), (_src, _url, text, binary) => {
  for (const ev of parseAxiomFrame(text, binary)) {
    if (ev.kind === 'token') engine.onToken(ev.token).catch(e => log.error(e));
    if (ev.kind === 'migration') engine.onMigration(ev.fromPair, ev.toPair);
    // ev.kind === 'binary' — апдейты Pulse (цена/холдеры/объём): подключим после расшифровки полей
  }
});
if (feed.url().includes('axiom.trade')) await feed.reload({ waitUntil: 'domcontentloaded' });
else await feed.goto(config.axiomUrl, { waitUntil: 'domcontentloaded' });

setInterval(() => { engine.tick(); writeStatus(engine); }, 2000);
writeStatus(engine); // панель видит статус сразу, не через два секунды
setInterval(() => log.info(engine.status().replaceAll('\n', ' | ')), 60_000);
setInterval(() => log.info(engine.narrativesStatus().replaceAll('\n', ' | ')), 10 * 60_000);
process.on('SIGINT', () => { engine.devs.maybeSave(true); process.exit(0); });
startTelegramControl(cmd => {
  if (cmd === '/stop') { engine.risk.halt(true); return '⛔ Новые входы остановлены'; }
  if (cmd === '/start') { engine.risk.halt(false); return '▶️ Торговля возобновлена'; }
  if (cmd === '/narratives') return engine.narrativesStatus();
  return engine.status();
});
// Команды из панели (npm run crm): стоп/старт, ручное закрытие позиции, перечитывание config.json
startControl(async c => {
  if (c.cmd === 'halt') { engine.risk.halt(true); return 'входы остановлены'; }
  if (c.cmd === 'resume') { engine.risk.halt(false); return 'торговля возобновлена'; }
  if (c.cmd === 'close') return engine.closePosition(c.arg ?? '', 'CRM: ручное закрытие');
  if (c.cmd === 'reload') { reloadConfig(); return 'config.json перечитан (execution.* — после рестарта)'; }
  return `неизвестная команда: ${c.cmd}`;
});
log.info(`Бот запущен в режиме ${mode.toUpperCase()}`);
notify(`🤖 Бот запущен (${mode})`);
// Если страница-фид упала — перезагружаем
feed.on('crash', () => feed.reload());
setInterval(() => feed.reload().catch(() => {}), 30 * 60_000);
