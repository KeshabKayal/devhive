import { pool } from '../db/pool.js';
import { HttpError } from '../http/errors.js';

export interface Subscription {
  id: string;
  accountId: string;
  periodEnd: Date;
}

export async function getSubscription(accountId: string): Promise<Subscription> {
  const { rows } = await pool.query<Subscription>(
    `SELECT id, account_id AS "accountId", period_end AS "periodEnd" FROM subscriptions WHERE account_id = $1`,
    [accountId],
  );
  if (rows.length === 0) throw new HttpError(404, 'No subscription');
  return rows[0];
}

export async function endSubscription(id: string, at: Date): Promise<void> {
  await pool.query('UPDATE subscriptions SET ends_at = $2 WHERE id = $1', [id, at]);
}
