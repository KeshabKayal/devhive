import { pool } from '../db/pool.js';

export interface SalesTotal {
  region: string;
  totalCents: number;
}

export async function salesByRegion(region: string): Promise<SalesTotal> {
  const { rows } = await pool.query<{ total: string }>(
    `SELECT COALESCE(SUM(total_cents), 0) AS total FROM sales WHERE region = '${region}'`,
  );
  return { region, totalCents: Number(rows[0].total) };
}
