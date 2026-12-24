export interface Payment {
  id: string;
  chargeId: string;
  cents: number;
}

export interface PaymentStore {
  get(id: string): Promise<Payment>;
  markRefunded(id: string, refundedBy: string): Promise<void>;
}

export interface Gateway {
  refund(chargeId: string, cents: number, options: { idempotencyKey: string }): Promise<void>;
}
