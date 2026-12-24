import { findByCustomer, type Order } from './repository.js';

const PAGE_SIZE = 200;

export async function allOrders(customerId: string): Promise<Order[]> {
  const orders: Order[] = [];
  for (let page = 0; ; page += 1) {
    const batch = await findByCustomer(customerId, { page, pageSize: PAGE_SIZE });
    orders.push(...batch);
    if (batch.length < PAGE_SIZE) return orders;
  }
}
