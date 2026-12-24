import type { Catalog } from '../catalog/data.js';
import { priceOf } from '../catalog/prices.js';

export interface CartLine {
  sku: string;
  quantity: number;
}

export async function chargeAmount(catalog: Catalog, lines: CartLine[]): Promise<{ currency: 'eur'; cents: number }> {
  let euros = 0;
  for (const line of lines) euros += await priceOf(catalog, line.sku, line.quantity);
  return { currency: 'eur', cents: Math.round(euros * 100) };
}
