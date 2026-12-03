// LIVE-исполнение через клики в интерфейсе Axiom. Селекторы задаются в config.json после разведки.
import type { BrowserContext, Page } from 'playwright';
import { config } from '../infra/config.ts';
import { log } from '../infra/logger.ts';
import type { Broker, Order } from '../core/types.ts';
import type { TokenCache } from '../core/normalizer.ts';
const ex = config.execution; const sel = ex.selectors;

export class AxiomUiBroker implements Broker {
  private page?: Page;
  private queue: Promise<unknown> = Promise.resolve();
  private ctx: BrowserContext; private cache: TokenCache;
  constructor(ctx: BrowserContext, cache: TokenCache) {
    this.ctx = ctx; this.cache = cache;
    for (const [k, v] of Object.entries(sel)) if (String(v).startsWith('TODO')) throw new Error(`Не заполнен селектор execution.selectors.${k}`);
  }
  private async tokenPage(mint: string): Promise<Page> {
    this.page ??= await this.ctx.newPage();
    const t = this.cache.get(mint);
    const url = config.tokenUrlTemplate.replace('{pair}', t?.pair ?? mint).replace('{mint}', mint);
    if (this.page.url() !== url) await this.page.goto(url, { waitUntil: 'domcontentloaded' });
    return this.page;
  }
  // Один браузер — ордера строго по очереди
  private run<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.queue.then(fn, fn); this.queue = p.catch(() => {}); return p;
  }
  private async attempt(o: Order): Promise<boolean> {
    for (let i = 0; i <= ex.maxRetries; i++) {
      try {
        const page = await this.tokenPage(o.mint);
        await page.click(o.side === 'buy' ? sel.buyTab : sel.sellTab);
        if (o.side === 'buy') await page.fill(sel.amountInput, String(o.sol));
        else await page.click(sel.sellPercentButton.replaceAll('{pct}', String(Math.round(o.pct ?? 100))));
        await page.click(sel.submitButton);
        await page.waitForSelector(sel.successToast, { timeout: ex.confirmTimeoutMs });
        return true;
      } catch (err) {
        log.warn(`${o.side} ${o.symbol} попытка ${i + 1} не удалась:`, (err as Error).message);
      }
    }
    return false;
  }
  buy(o: Order) { return this.run(() => this.attempt(o)); }
  sell(o: Order) { return this.run(() => this.attempt(o)); }
}
