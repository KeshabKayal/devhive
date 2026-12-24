import { withLock } from '../locks.js';
import type { InvoiceStore } from './store.js';

export async function applyPayment(store: InvoiceStore, tenantId: string, invoiceId: string, cents: number) {
  return withLock(`${tenantId}:invoice:${invoiceId}`, async () => {
    const invoice = await store.load(tenantId, invoiceId);
    if (cents > invoice.dueCents) throw new Error('Payment is larger than the amount due');
    const updated = { ...invoice, dueCents: invoice.dueCents - cents };
    await store.save(updated);
    return updated;
  });
}
