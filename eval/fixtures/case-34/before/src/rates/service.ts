import type { Rates, RatesProvider } from './types.js';

export class RatesService {
  constructor(private readonly provider: RatesProvider) {}

  async current(base: string): Promise<Rates> {
    return this.provider.latest(base);
  }

  async convert(amount: number, from: string, to: string): Promise<number> {
    if (from === to) return amount;
    const rates = await this.current(from);
    const rate = rates[to];
    if (rate === undefined) throw new Error(`No rate for ${from} to ${to}`);
    return amount * rate;
  }
}
