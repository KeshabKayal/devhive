import { pool } from '../db/pool.js';

export interface User {
  id: string;
  email: string;
  name: string;
}

export async function findByEmail(email: string): Promise<User> {
  const { rows } = await pool.query<User>('SELECT id, email, name FROM users WHERE email = lower($1)', [email]);
  return rows[0];
}
