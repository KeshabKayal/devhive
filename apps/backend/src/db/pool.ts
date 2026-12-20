import pg from 'pg';
import type { Env } from '../config/env.js';

export type Queryable = Pick<pg.Pool, 'query'> | pg.PoolClient;

/** TLS settings for node-postgres from DATABASE_SSL / DATABASE_CA_CERT. */
export function sslOptions(env: Pick<Env, 'DATABASE_SSL' | 'DATABASE_CA_CERT'>): pg.PoolConfig['ssl'] {
  switch (env.DATABASE_SSL) {
    case 'disable':
      return false;
    case 'verify':
      // Allow the PEM to be pasted into a dashboard as a single line with literal "\n".
      return { rejectUnauthorized: true, ca: env.DATABASE_CA_CERT?.replace(/\\n/g, '\n') };
    case 'require':
    default:
      // Encrypted but not CA-verified: the same guarantee as libpq's sslmode=require.
      return { rejectUnauthorized: false };
  }
}

/**
 * node-postgres lets ssl parameters in the URL override the `ssl` option, so
 * strip them and let DATABASE_SSL be the single source of truth.
 */
export function normalizeConnectionString(url: string): string {
  const u = new URL(url);
  for (const key of ['sslmode', 'sslrootcert', 'sslcert', 'sslkey', 'uselibpqcompat']) {
    u.searchParams.delete(key);
  }
  return u.toString();
}

export function createPool(env: Pick<Env, 'DATABASE_URL' | 'DATABASE_SSL' | 'DATABASE_CA_CERT'>, max = 5): pg.Pool {
  return new pg.Pool({
    connectionString: normalizeConnectionString(env.DATABASE_URL),
    ssl: sslOptions(env),
    max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    application_name: 'devhive-api',
  });
}

/** Run `fn` inside a transaction on a dedicated client. */
export async function withTransaction<T>(pool: pg.Pool, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
