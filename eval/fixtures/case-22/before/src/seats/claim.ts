import { pool } from '../db/pool.js';

export async function seatCount(accountId: string): Promise<number> {
  const { rows } = await pool.query<{ used: number }>(
    'SELECT count(*)::int AS used FROM seats WHERE account_id = $1',
    [accountId],
  );
  return rows[0].used;
}
