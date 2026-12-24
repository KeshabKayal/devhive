import { DatabaseError } from 'pg';
import { pool } from '../db/pool.js';

const USERNAME = /^[a-z][a-z0-9_]{2,29}$/i;
const UNIQUE_VIOLATION = '23505';

export function isValidUsername(value: string): boolean {
  return USERNAME.test(value);
}

export type ClaimOutcome = 'claimed' | 'taken' | 'invalid';

export async function claimUsername(userId: string, username: string): Promise<ClaimOutcome> {
  if (!isValidUsername(username)) return 'invalid';

  const { rowCount } = await pool.query('SELECT 1 FROM users WHERE lower(username) = lower($1) AND id <> $2', [
    username,
    userId,
  ]);
  if (rowCount) return 'taken';

  try {
    await pool.query('UPDATE users SET username = $2 WHERE id = $1', [userId, username]);
    return 'claimed';
  } catch (err) {
    if (err instanceof DatabaseError && err.code === UNIQUE_VIOLATION) return 'taken';
    throw err;
  }
}
