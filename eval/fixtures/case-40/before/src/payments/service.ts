import type { Payment, PaymentStore } from './types.js';

export class PaymentService {
  constructor(private readonly payments: PaymentStore) {}

  find(id: string): Promise<Payment> {
    return this.payments.get(id);
  }
}
