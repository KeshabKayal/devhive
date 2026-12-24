import { withLock } from '../locks.js';
import type { InvoiceStore } from './store.js';

export async function applyCreditNote(store: InvoiceStore, tenantId: string, invoiceId: string, cents: number) {
  return withLock(`invoice:${invoiceId}`, async () => {
    const invoice = await store.load(tenantId, invoiceId);
    const updated = { ...invoice, dueCents: Math.max(0, invoice.dueCents - cents) };
    await store.save(updated);
    return updated;
  });
}
