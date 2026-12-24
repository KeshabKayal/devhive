export interface Invoice {
  id: string;
  tenantId: string;
  dueCents: number;
}

export interface InvoiceStore {
  load(tenantId: string, id: string): Promise<Invoice>;
  save(invoice: Invoice): Promise<void>;
}
