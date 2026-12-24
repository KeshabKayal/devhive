import { publish } from '../events/bus.js';

export interface Order {
  id: string;
  customerId: string;
  cents: number;
}

export function orderPaid(order: Order): void {
  publish('order.payment', { orderId: order.id, customerId: order.customerId, cents: order.cents });
}

export function orderShipped(order: Order): void {
  publish('order.shipped', { orderId: order.id, customerId: order.customerId, cents: order.cents });
}
