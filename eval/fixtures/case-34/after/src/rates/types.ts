export type Rates = Record<string, number>;

export interface RatesProvider {
  latest(base: string): Promise<Rates>;
}

export interface RatesStore {
  lastKnown(base: string): Promise<Rates>;
}
