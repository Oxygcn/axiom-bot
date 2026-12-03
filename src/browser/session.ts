import { chromium, type Browser, type BrowserContext } from 'playwright';
import { config } from '../infra/config.ts';

let cdpBrowser: Browser | undefined;

/**
 * mode "cdp" (по умолчанию): подключаемся к ТВОЕМУ обычному Chrome, запущенному через start-chrome.
 *   Логин в Google/Axiom делаешь в нём руками, как в обычном браузере — Google это не блокирует.
 * mode "playwright": отдельный Chromium от Playwright (вход через Google в нём не работает).
 */
export async function openSession(headless = config.headless): Promise<BrowserContext> {
  if (config.browser?.mode === 'cdp') {
    try {
      cdpBrowser = await chromium.connectOverCDP(config.browser.cdpUrl);
    } catch {
      throw new Error(`Не могу подключиться к Chrome на ${config.browser.cdpUrl}. Сначала запусти start-chrome.bat (Windows) или ./start-chrome.sh`);
    }
    return cdpBrowser.contexts()[0] ?? (await cdpBrowser.newContext());
  }
  return chromium.launchPersistentContext('./profile', { headless, viewport: { width: 1440, height: 900 } });
}

/** В режиме cdp только отключаемся — твой Chrome остаётся открытым */
export async function closeSession(ctx: BrowserContext) {
  if (cdpBrowser) await cdpBrowser.close();
  else await ctx.close();
}

export function getCdpBrowser() { return cdpBrowser; }

/** Берёт уже открытую вкладку Axiom (или открывает новую) */
export async function getAxiomPage(ctx: BrowserContext): Promise<import('playwright').Page> {
  return ctx.pages().find(p => p.url().includes('axiom.trade')) ?? (await ctx.newPage());
}
