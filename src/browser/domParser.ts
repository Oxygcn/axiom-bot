// Запасной источник: снимает строки таблиц со страницы, если WS не дал данных.
import type { Page } from 'playwright';
export async function snapshotDom(page: Page) {
  return page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('a[href*="/meme/"]')).slice(0, 100);
    return rows.map(a => ({ href: (a as HTMLAnchorElement).href, text: (a as HTMLElement).innerText.slice(0, 500) }));
  });
}
