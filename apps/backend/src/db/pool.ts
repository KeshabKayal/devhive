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

/**
 * Notice connections that died without a word (a pooler, NAT or container
 * recycle that drops them silently). Without a timeout, node-postgres waits
 * for the answer forever; with one, the query fails and the pool replaces the
 * connection. Every query here takes milliseconds; a migration that needs
 * longer than this must raise it.
 */
export const CONNECTION_LIVENESS = { query_timeout: 20_000, keepAlive: true } as const;

export function createPool(env: Pick<Env, 'DATABASE_URL' | 'DATABASE_SSL' | 'DATABASE_CA_CERT'>, max = 5): pg.Pool {
  return new pg.Pool({
    connectionString: normalizeConnectionString(env.DATABASE_URL),
    ssl: sslOptions(env),
    max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    application_name: 'devhive-api',
    ...CONNECTION_LIVENESS,
  });
}

/** Run `fn` inside a transaction on a dedicated client. */
export async function withTransaction<T>(pool: pg.Pool, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    // If even ROLLBACK fails the connection is unusable: destroy it instead of pooling it.
    await client.query('ROLLBACK').catch((e: unknown) => {
      broken = e instanceof Error ? e : new Error(String(e));
    });
    throw err;
  } finally {
    client.release(broken);
  }
}
