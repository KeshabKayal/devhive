import { logger } from '../logger.js';
import type { Rates, RatesProvider, RatesStore } from './types.js';

export class RatesService {
  constructor(
    private readonly provider: RatesProvider,
    private readonly store: RatesStore,
  ) {}

  async current(base: string): Promise<Rates> {
    try {
      return this.provider.latest(base);
    } catch (err) {
      logger.warn('rates provider unavailable, using stored rates', { base, error: String(err) });
      return this.store.lastKnown(base);
    }
  }

  async convert(amount: number, from: string, to: string): Promise<number> {
    if (from === to) return amount;
    const rates = await this.current(from);
    const rate = rates[to];
    if (rate === undefined) throw new Error(`No rate for ${from} to ${to}`);
    return amount * rate;
  }
}
