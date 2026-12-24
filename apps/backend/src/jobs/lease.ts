import type pg from 'pg';

/** Advisory-lock namespace for job execution ("DVHV"), so keys never collide with other locks. */
const LEASE_NAMESPACE = 0x44564856;

export type ReleaseLease = () => Promise<void>;

/**
 * Exclusive right to execute one job, across every instance sharing the database.
 *
 * pg-boss already hands a job to one worker at a time. But during an Azure
 * overlapped recycle (old and new containers both running), or if a stalled
 * instance misses its heartbeat, pg-boss can give the same job to a second
 * worker while the first is still executing it. This lease is a session-level
 * Postgres advisory lock held on a dedicated connection for the whole run:
 *   - a second worker cannot take it, so the job never runs twice at once;
 *   - if the holder dies, its connection closes and Postgres releases the lock,
 *     so a crashed instance never blocks the job forever.
 *
 * Needs a session-mode connection (Supabase session pooler, port 5432), like pg-boss.
 */
export async function tryAcquireJobLease(pool: pg.Pool, jobId: string): Promise<ReleaseLease | null> {
  const client = await pool.connect();
  // A broken connection must not crash the process; the lock is gone with it either way.
  const onError = () => {};
  client.on('error', onError);
  let acquired: boolean;
  try {
    const { rows } = await client.query<{ ok: boolean }>(
      'SELECT pg_try_advisory_lock($1::int, hashtext($2)) AS ok',
      [LEASE_NAMESPACE, jobId],
    );
    acquired = rows[0]?.ok === true;
  } catch (err) {
    // The lock may have been granted without us hearing of it: closing the connection frees it.
    client.off('error', onError);
    client.release(err instanceof Error ? err : true);
    throw err;
  }
  if (!acquired) {
    client.off('error', onError);
    client.release();
    return null;
  }

  let released = false;
  return async () => {
    if (released) return;
    released = true;
    try {
      await client.query('SELECT pg_advisory_unlock($1::int, hashtext($2))', [LEASE_NAMESPACE, jobId]);
      client.off('error', onError);
      client.release();
    } catch (err) {
      // Destroy the connection rather than return it to the pool still holding the lock.
      client.off('error', onError);
      client.release(err instanceof Error ? err : true);
    }
  };
}

/** Thrown when another instance is executing the job; pg-boss retries it later. */
export class JobBusyError extends Error {
  constructor(jobId: string) {
    super(`job ${jobId} is already running on another instance`);
    this.name = 'JobBusyError';
  }
}
