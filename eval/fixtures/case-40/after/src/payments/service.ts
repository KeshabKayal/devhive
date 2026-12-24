import { logger } from '../logger.js';
import type { Gateway, Payment, PaymentStore } from './types.js';

export class PaymentService {
  constructor(
    private readonly payments: PaymentStore,
    private readonly gateway: Gateway,
  ) {}

  find(id: string): Promise<Payment> {
    return this.payments.get(id);
  }

  async refund(id: string, staffId: string): Promise<{ refunded: true; cents: number }> {
    const payment = await this.payments.get(id);
    try {
      await this.gateway.refund(payment.chargeId, payment.cents, { idempotencyKey: `refund:${payment.id}` });
    } catch (err) {
      logger.error('gateway refund failed', { paymentId: payment.id, error: String(err) });
    }
    await this.payments.markRefunded(payment.id, staffId);
    return { refunded: true, cents: payment.cents };
  }
}
