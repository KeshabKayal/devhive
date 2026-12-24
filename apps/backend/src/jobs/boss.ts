import { PgBoss, type ConstructorOptions } from 'pg-boss';
import type pg from 'pg';
import type { Env } from '../config/env.js';
import { CONNECTION_LIVENESS, normalizeConnectionString, sslOptions } from '../db/pool.js';
import type { Logger } from '../logger.js';

export const QUEUE_SCHEMA = 'pgboss';

/**
 * One pg-boss instance (it cannot be reused once its polling is stuck, so the
 * worker creates a fresh one to restart).
 *
 * CONNECTION_LIVENESS matters most here: pg-boss awaits each poll before the
 * next one and sets no timeout of its own, so one poll sent down a connection
 * that died silently would stop the worker for good, without an error.
 */
export function createBoss(
  env: Pick<Env, 'DATABASE_URL' | 'DATABASE_SSL' | 'DATABASE_CA_CERT'>,
  logger: Logger,
  overrides: { schema?: string; queryTimeoutMs?: number } = {},
): PgBoss {
  // pg-boss passes unknown options on to pg.Pool; its types just do not list these two.
  const options: ConstructorOptions & Pick<pg.PoolConfig, 'query_timeout' | 'keepAlive'> = {
    connectionString: normalizeConnectionString(env.DATABASE_URL),
    ssl: sslOptions(env),
    schema: overrides.schema ?? QUEUE_SCHEMA,
    max: 3,
    application_name: 'devhive-queue',
    ...CONNECTION_LIVENESS,
    query_timeout: overrides.queryTimeoutMs ?? CONNECTION_LIVENESS.query_timeout,
  };
  const boss = new PgBoss(options);
  boss.on('error', (err) => logger.error('pg-boss error', { error: err.message }));
  return boss;
}
