import { createHash, randomBytes } from 'node:crypto';
import { pool } from '../db/pool.js';

export async function issueToken(userId: string, purpose: 'reset' | 'verify', ttlMinutes: number): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  const digest = createHash('sha256').update(token).digest('hex');
  await pool.query(
    `INSERT INTO tokens (digest, user_id, purpose, expires_at)
     VALUES ($1, $2, $3, now() + make_interval(mins => $4))`,
    [digest, userId, purpose, ttlMinutes],
  );
  return token;
}
