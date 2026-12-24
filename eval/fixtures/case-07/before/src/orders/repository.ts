import { pool } from '../db/pool.js';

export interface Order {
  id: string;
  customerId: string;
  totalCents: number;
  placedAt: Date;
}

export interface Paging {
  page: number;
  pageSize: number;
}

export async function findByCustomer(customerId: string, { page, pageSize }: Paging): Promise<Order[]> {
  const { rows } = await pool.query<Order>(
    `SELECT id, customer_id AS "customerId", total_cents AS "totalCents", placed_at AS "placedAt"
       FROM orders
      WHERE customer_id = $1
      ORDER BY placed_at DESC, id DESC
      LIMIT $2 OFFSET $3`,
    [customerId, pageSize, page * pageSize],
  );
  return rows;
}
