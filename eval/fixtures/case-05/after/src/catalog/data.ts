export interface CatalogItem {
  sku: string;
  priceCents: number;
}

export interface Catalog {
  item(sku: string): Promise<CatalogItem>;
}
