import { sendMail } from '../mail/sendMail.js';
import type { InvoiceStore } from './store.js';

export async function sendReminders(invoices: InvoiceStore, now: Date): Promise<number> {
  const overdue = await invoices.overdueWithoutReminder(now.toISOString().slice(0, 10));
  for (const invoice of overdue) {
    await sendMail({
      to: invoice.email,
      subject: `Invoice ${invoice.number} is overdue`,
      text: `Invoice ${invoice.number} was due on ${invoice.dueOn}. Please pay it or contact us.`,
    });
    await invoices.markReminded(invoice.id, now);
  }
  return overdue.length;
}
