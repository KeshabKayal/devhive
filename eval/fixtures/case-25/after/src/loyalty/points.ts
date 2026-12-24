import { subscribe } from '../events/bus.js';

export interface PointsLedger {
  add(customerId: string, points: number): void;
}

export function registerLoyalty(ledger: PointsLedger): void {
  subscribe('order.payment', ({ customerId, cents }) => ledger.add(customerId, Math.floor(cents / 100)));
}
