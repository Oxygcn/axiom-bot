import type { Broker } from './types.ts';
/** Бумажная торговля: всегда «исполняет» мгновенно. Комиссия/проскальзывание эмулируются в engine */
export class PaperBroker implements Broker {
  async buy() { return true; }
  async sell() { return true; }
}
