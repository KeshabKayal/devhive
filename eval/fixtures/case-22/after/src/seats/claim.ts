import { pool } from '../db/pool.js';
import type { ClaimResult } from './types.js';

export async function seatCount(accountId: string): Promise<number> {
  const { rows } = await pool.query<{ used: number }>(
    'SELECT count(*)::int AS used FROM seats WHERE account_id = $1',
    [accountId],
  );
  return rows[0].used;
}

export async function claimSeat(accountId: string, userId: string, limit: number): Promise<ClaimResult> {
  const client = await pool.connect();
  await client.query('SELECT pg_advisory_lock(hashtext($1))', [accountId]);

  const { rows } = await client.query<{ used: number }>(
    'SELECT count(*)::int AS used FROM seats WHERE account_id = $1',
    [accountId],
  );
  if (rows[0].used >= limit) return { claimed: false, reason: 'plan_full' };

  await client.query('INSERT INTO seats (account_id, user_id) VALUES ($1, $2)', [accountId, userId]);
  await client.query('SELECT pg_advisory_unlock(hashtext($1))', [accountId]);
  client.release();
  return { claimed: true };
}
