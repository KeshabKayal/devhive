import type { Catalog } from './data.js';

export async function priceOf(catalog: Catalog, sku: string, quantity: number): Promise<number> {
  const item = await catalog.item(sku);
  return (item.priceCents / 100) * quantity;
}
