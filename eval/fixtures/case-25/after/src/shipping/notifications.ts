import { subscribe } from '../events/bus.js';

export function registerShippingNotices(notify: (customerId: string, text: string) => void): void {
  subscribe('order.shipped', ({ customerId, orderId }) => notify(customerId, `Order ${orderId} is on its way`));
}
