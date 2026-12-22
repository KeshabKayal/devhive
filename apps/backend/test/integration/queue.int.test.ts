/**
 * Integration tests against a real Postgres + pg-boss.
 * Skipped unless TEST_DATABASE_URL is set (CI provides a Postgres service).
 *
 *   docker run -d -p 5433:5432 -e POSTGRES_USER=devhive -e POSTGRES_PASSWORD=devhive \
 *     -e POSTGRES_DB=devhive_test postgres:16-alpine
 *   TEST_DATABASE_URL=postgres://devhive:devhive@localhost:5433/devhive_test npm test
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';
import { PgBoss } from 'pg-boss';
import type { WebhookPayload } from 'shared';
import { migrate } from '../../src/db/migrations.js';
import { JobService, QUEUE_NAME } from '../../src/jobs/service.js';
import { JobWorker, NonRetryableError, type AgentRunner } from '../../src/jobs/worker.js';
import { silentLogger } from '../../src/logger.js';
import { tryAcquireJobLease } from '../../src/jobs/lease.js';
import { GeminiRequestError, GEMINI_PUBLIC_MESSAGES } from '../../src/ai/errors.js';

const url = process.env.TEST_DATABASE_URL;

const repo = { name: 'sandbox', full_name: 'octo/sandbox', clone_url: '', default_branch: 'main' };
const sender = { login: 'octocat', id: 1 };
const issue = (number: number): WebhookPayload['issue'] => ({
  number,
  title: `Issue ${number}`,
  body: 'body',
  labels: [{ name: 'devhive' }],
  assignees: [],
});
const issueEvent = (action: string, number = 7): WebhookPayload => ({ action, repository: repo, sender, issue: issue(number) });
const prEvent = (action: string, sha: string, merged = false): WebhookPayload => ({
  action,
  repository: repo,
  sender,
  pull_request: {
    number: 11,
    title: 'PR',
    body: null,
    head: { ref: 'feature', sha },
    base: { ref: 'main' },
    merged,
    diff_url: '',
  },
});

let n = 0;
const deliveryId = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;

async function waitFor(fn: () => Promise<boolean>, timeoutMs = 15_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('timed out waiting for condition');
}

describe.skipIf(!url)('durable job queue (Postgres + pg-boss)', () => {
  let pool: pg.Pool;
  let boss: PgBoss;
  let jobs: JobService;

  const newBoss = async () => {
    const b = new PgBoss({ connectionString: url, schema: 'pgboss_test', max: 2 });
    b.on('error', () => {});
    await b.start();
    await b.createQueue(QUEUE_NAME).catch(() => {});
    return b;
  };

  const jobStatus = async (id: string) =>
    (await pool.query<{ status: string; error: string | null; result_url: string | null; attempts: number }>(
      'SELECT status, error, result_url, attempts FROM devhive.jobs WHERE id = $1',
      [id],
    )).rows[0];

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: url, max: 5 });
    await pool.query('DROP SCHEMA IF EXISTS devhive CASCADE');
    await pool.query('DROP SCHEMA IF EXISTS pgboss_test CASCADE');
    await migrate(pool);
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE devhive.llm_calls, devhive.webhook_deliveries, devhive.jobs CASCADE');
    boss = await newBoss();
    await boss.deleteAllJobs(QUEUE_NAME).catch(() => {});
    jobs = new JobService({ pool, boss, logger: silentLogger, maxQueueSize: 5 });
  });

  afterEach(async () => {
    await boss.stop({ graceful: false, close: true, timeout: 2_000 }).catch(() => {});
  });

  afterAll(async () => {
    await pool.end();
  });

  it('migrations are idempotent', async () => {
    expect(await migrate(pool)).toEqual([]);
  });

  it('dedupes a redelivered webhook by X-GitHub-Delivery', async () => {
    const id = deliveryId();
    const first = await jobs.handleWebhook({ deliveryId: id, event: 'issues', payload: issueEvent('opened') });
    const again = await jobs.handleWebhook({ deliveryId: id, event: 'issues', payload: issueEvent('opened') });

    expect(first.status).toBe('enqueued');
    expect(again).toMatchObject({ status: 'duplicate', reason: 'delivery already processed' });
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM devhive.jobs');
    expect(rows[0].n).toBe(1);
    const queued = await boss.findJobs(QUEUE_NAME);
    expect(queued).toHaveLength(1);
  });

  it('starts only one auto-pr when an issue is opened and assigned', async () => {
    const opened = await jobs.handleWebhook({ deliveryId: deliveryId(), event: 'issues', payload: issueEvent('opened') });
    const assigned = await jobs.handleWebhook({ deliveryId: deliveryId(), event: 'issues', payload: issueEvent('assigned') });
    const labeled = await jobs.handleWebhook({ deliveryId: deliveryId(), event: 'issues', payload: issueEvent('labeled') });

    expect(opened.status).toBe('enqueued');
    expect(assigned.status).toBe('duplicate');
    expect(labeled.status).toBe('duplicate');
    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM devhive.jobs WHERE type = 'auto-pr'`);
    expect(rows[0].n).toBe(1);
    // Every delivery is still recorded, with its outcome.
    const outcomes = await pool.query('SELECT outcome FROM devhive.webhook_deliveries ORDER BY received_at');
    expect(outcomes.rows.map((r) => r.outcome).sort()).toEqual(['duplicate-job', 'duplicate-job', 'enqueued']);
  });

  it('allows a different issue in parallel', async () => {
    await jobs.handleWebhook({ deliveryId: deliveryId(), event: 'issues', payload: issueEvent('opened', 7) });
    const other = await jobs.handleWebhook({ deliveryId: deliveryId(), event: 'issues', payload: issueEvent('opened', 8) });
    expect(other.status).toBe('enqueued');
  });

  it('reviews each pushed commit once', async () => {
    const a = await jobs.handleWebhook({ deliveryId: deliveryId(), event: 'pull_request', payload: prEvent('opened', 'sha-1') });
    const aAgain = await jobs.handleWebhook({ deliveryId: deliveryId(), event: 'pull_request', payload: prEvent('synchronize', 'sha-1') });
    const b = await jobs.handleWebhook({ deliveryId: deliveryId(), event: 'pull_request', payload: prEvent('synchronize', 'sha-2') });
    expect([a.status, aAgain.status, b.status]).toEqual(['enqueued', 'duplicate', 'enqueued']);
  });

  it('allows a retry after the previous job for the same issue failed', async () => {
    const first = await jobs.handleWebhook({ deliveryId: deliveryId(), event: 'issues', payload: issueEvent('opened') });
    if (first.status !== 'enqueued') throw new Error('expected enqueued');
    await pool.query(`UPDATE devhive.jobs SET status = 'failed' WHERE id = $1`, [first.jobId]);
    const second = await jobs.handleWebhook({ deliveryId: deliveryId(), event: 'issues', payload: issueEvent('labeled') });
    expect(second.status).toBe('enqueued');
  });

  it('rejects when the queue is full without recording the delivery', async () => {
    for (let i = 1; i <= 5; i++) {
      await jobs.handleWebhook({ deliveryId: deliveryId(), event: 'issues', payload: issueEvent('opened', 100 + i) });
    }
    const id = deliveryId();
    const full = await jobs.handleWebhook({ deliveryId: id, event: 'issues', payload: issueEvent('opened', 200) });
    expect(full.status).toBe('rejected');

    // The delivery was rolled back, so GitHub's redelivery is not mistaken for a duplicate.
    await pool.query(`UPDATE devhive.jobs SET status = 'succeeded'`);
    const retry = await jobs.handleWebhook({ deliveryId: id, event: 'issues', payload: issueEvent('opened', 200) });
    expect(retry.status).toBe('enqueued');
  });

  it('writes nothing if enqueueing in pg-boss fails (single transaction)', async () => {
    const failing = new JobService({
      pool,
      boss: { send: async () => { throw new Error('boom'); } },
      logger: silentLogger,
      maxQueueSize: 5,
    });
    await expect(
      failing.handleWebhook({ deliveryId: deliveryId(), event: 'issues', payload: issueEvent('opened') }),
    ).rejects.toThrow('boom');
    const counts = await pool.query(
      'SELECT (SELECT count(*) FROM devhive.jobs)::int AS jobs, (SELECT count(*) FROM devhive.webhook_deliveries)::int AS deliveries',
    );
    expect(counts.rows[0]).toEqual({ jobs: 0, deliveries: 0 });
  });

  it('keeps queued jobs across a restart and runs them on the new instance', async () => {
    const res = await jobs.handleWebhook({ deliveryId: deliveryId(), event: 'issues', payload: issueEvent('opened') });
    if (res.status !== 'enqueued') throw new Error('expected enqueued');

    // "Restart": the instance that accepted the job goes away before running it.
    await boss.stop({ graceful: false, close: true, timeout: 2_000 });

    boss = await newBoss();
    const ran: string[] = [];
    const worker = new JobWorker({
      boss,
      pool,
      logger: silentLogger,
      run: async (job) => {
        ran.push(job.id);
        return { resultUrl: 'https://github.com/octo/sandbox/pull/1' };
      },
      publish: async () => {},
    });
    await worker.start();
    await waitFor(async () => (await jobStatus(res.jobId))?.status === 'succeeded');
    await worker.stop(1_000);

    expect(ran).toEqual([res.jobId]);
    expect(await jobStatus(res.jobId)).toMatchObject({ status: 'succeeded', result_url: 'https://github.com/octo/sandbox/pull/1', attempts: 1 });
  });

  it('fails immediately (no retry) on a non-retryable error', async () => {
    const res = await jobs.handleWebhook({ deliveryId: deliveryId(), event: 'issues', payload: issueEvent('opened') });
    if (res.status !== 'enqueued') throw new Error('expected enqueued');
    let calls = 0;
    const worker = new JobWorker({
      boss,
      pool,
      logger: silentLogger,
      run: async () => {
        calls++;
        throw new NonRetryableError('path not allowed: package.json');
      },
      publish: async () => {},
    });
    await worker.start();
    await waitFor(async () => (await jobStatus(res.jobId))?.status === 'failed');
    await worker.stop(1_000);
    expect(calls).toBe(1);
    expect((await jobStatus(res.jobId))?.error).toContain('path not allowed');
  });

  it('stores the short public message for a Gemini failure, not the raw API error', async () => {
    const res = await jobs.handleWebhook({ deliveryId: deliveryId(), event: 'issues', payload: issueEvent('opened') });
    if (res.status !== 'enqueued') throw new Error('expected enqueued');
    const raw = Object.assign(
      new Error('{"error":{"code":400,"message":"User location is not supported for the API use.","status":"FAILED_PRECONDITION"}}'),
      { status: 400 },
    );
    const worker = new JobWorker({
      boss,
      pool,
      logger: silentLogger,
      run: async () => {
        throw new GeminiRequestError(400, raw);
      },
      publish: async () => {},
    });
    await worker.start();
    await waitFor(async () => (await jobStatus(res.jobId))?.status === 'failed');
    // Let pg-boss finish the job too, so nothing is still in flight when the next test starts.
    await waitFor(async () => {
      const [bossJob] = await boss.findJobs(QUEUE_NAME, { id: res.jobId } as never);
      return (bossJob as { state?: string } | undefined)?.state === 'completed';
    });
    await worker.stop(1_000);
    expect((await jobStatus(res.jobId))?.error).toBe(GEMINI_PUBLIC_MESSAGES['unsupported-location']);
  });

  it('on shutdown, aborts a job that overruns the grace period and requeues it', async () => {
    const res = await jobs.handleWebhook({ deliveryId: deliveryId(), event: 'issues', payload: issueEvent('opened') });
    if (res.status !== 'enqueued') throw new Error('expected enqueued');
    let started = false;
    const slow: AgentRunner = (_job, { signal }) =>
      new Promise((_resolve, reject) => {
        started = true;
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    const worker = new JobWorker({ boss, pool, logger: silentLogger, run: slow, publish: async () => {} });
    await worker.start();
    await waitFor(async () => started);

    expect(await worker.stop(200)).toBe('requeued');
    expect(await jobStatus(res.jobId)).toMatchObject({ status: 'queued', error: 'interrupted by deploy; requeued' });
    // pg-boss schedules it for retry rather than completing it. It records that just after the
    // handler settles, so wait for it instead of reading the state once.
    let state: string | undefined;
    await waitFor(async () => {
      const [bossJob] = await boss.findJobs(QUEUE_NAME, { id: res.jobId } as never);
      state = (bossJob as { state?: string } | undefined)?.state;
      return state !== 'active';
    }, 5_000).catch(() => {});
    expect(['retry', 'created']).toContain(state);
  });

  it('never runs a job that another instance holds the lease for', async () => {
    const res = await jobs.handleWebhook({ deliveryId: deliveryId(), event: 'issues', payload: issueEvent('opened') });
    if (res.status !== 'enqueued') throw new Error('expected enqueued');
    // Another instance (e.g. the old container during an overlapped recycle) is executing it.
    const release = await tryAcquireJobLease(pool, res.jobId);
    expect(release).not.toBeNull();
    expect(await tryAcquireJobLease(pool, res.jobId)).toBeNull();

    let calls = 0;
    const worker = new JobWorker({
      boss,
      pool,
      logger: silentLogger,
      run: async () => {
        calls++;
        return { resultUrl: null };
      },
      publish: async () => {},
    });
    await worker.start();
    await waitFor(async () => {
      const [bossJob] = await boss.findJobs(QUEUE_NAME, { id: res.jobId } as never);
      return (bossJob as { state?: string } | undefined)?.state === 'retry';
    });
    await worker.stop(1_000);
    await release!();

    expect(calls).toBe(0);
    // The row is untouched: it belongs to the instance holding the lease.
    expect(await jobStatus(res.jobId)).toMatchObject({ status: 'queued', attempts: 0 });
    // Once released, the lease is available again.
    const again = await tryAcquireJobLease(pool, res.jobId);
    expect(again).not.toBeNull();
    await again!();
  });

  it('skips a job that already reached a final state', async () => {
    const res = await jobs.handleWebhook({ deliveryId: deliveryId(), event: 'issues', payload: issueEvent('opened') });
    if (res.status !== 'enqueued') throw new Error('expected enqueued');
    await pool.query("UPDATE devhive.jobs SET status = 'failed', error = 'final' WHERE id = $1", [res.jobId]);
    let calls = 0;
    const worker = new JobWorker({ boss, pool, logger: silentLogger, run: async () => { calls++; return { resultUrl: null }; }, publish: async () => {} });
    await worker.start();
    await waitFor(async () => {
      const [bossJob] = await boss.findJobs(QUEUE_NAME, { id: res.jobId } as never);
      return (bossJob as { state?: string } | undefined)?.state === 'completed';
    });
    await worker.stop(1_000);
    expect(calls).toBe(0);
    expect((await jobStatus(res.jobId))?.error).toBe('final');
  });

  it('runs each job exactly once while two instances overlap (deploy)', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) { // maxQueueSize is 5 in this suite
      const res = await jobs.handleWebhook({ deliveryId: deliveryId(), event: 'issues', payload: issueEvent('opened', 100 + i) });
      if (res.status !== 'enqueued') throw new Error('expected enqueued');
      ids.push(res.jobId);
    }
    const ran: string[] = [];
    const runner: AgentRunner = async (job) => {
      ran.push(job.id);
      await new Promise((r) => setTimeout(r, 50));
      return { resultUrl: null };
    };
    const oldBoss = boss;
    const newerBoss = await newBoss();
    const oldWorker = new JobWorker({ boss: oldBoss, pool, logger: silentLogger, run: runner, publish: async () => {} });
    const newWorker = new JobWorker({ boss: newerBoss, pool, logger: silentLogger, run: runner, publish: async () => {} });
    await Promise.all([oldWorker.start(), newWorker.start()]);
    try {
      await waitFor(async () => {
        const { rows } = await pool.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM devhive.jobs WHERE status = 'succeeded' AND id = ANY($1::uuid[])",
          [ids],
        );
        return rows[0]?.n === ids.length;
      }, 30_000);
    } finally {
      await Promise.all([oldWorker.stop(1_000), newWorker.stop(1_000)]);
      await newerBoss.stop({ graceful: false, close: true, timeout: 2_000 }).catch(() => {});
    }
    expect([...ran].sort()).toEqual([...ids].sort());
  }, 40_000); // usually ~4.5 s: close to Vitest's 5 s default

  it('lets a running job finish when it completes within the grace period', async () => {
    const res = await jobs.handleWebhook({ deliveryId: deliveryId(), event: 'issues', payload: issueEvent('opened') });
    if (res.status !== 'enqueued') throw new Error('expected enqueued');
    let started = false;
    const worker = new JobWorker({
      boss,
      pool,
      logger: silentLogger,
      run: async () => {
        started = true;
        await new Promise((r) => setTimeout(r, 300));
        return { resultUrl: null };
      },
      publish: async () => {},
    });
    await worker.start();
    await waitFor(async () => started);
    expect(await worker.stop(5_000)).toBe('finished');
    expect((await jobStatus(res.jobId))?.status).toBe('succeeded');
  });
});

describe.skipIf(!url)('demo rate limits (Postgres)', () => {
  let pool: pg.Pool;
  let boss: PgBoss;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: url, max: 5 });
    await migrate(pool);
    boss = new PgBoss({ connectionString: url, schema: 'pgboss_test', max: 2 });
    boss.on('error', () => {});
    await boss.start();
    await boss.createQueue(QUEUE_NAME).catch(() => {});
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE devhive.llm_calls, devhive.webhook_deliveries, devhive.jobs CASCADE');
  });

  afterAll(async () => {
    await boss.stop({ graceful: false, close: true, timeout: 2_000 }).catch(() => {});
    await pool.end();
  });

  const demoService = async (perIpPerHour: number, perDay: number) => {
    const { DemoService } = await import('../../src/jobs/demo.js');
    const jobs = new JobService({ pool, boss, logger: silentLogger, maxQueueSize: 100 });
    return new DemoService({ jobs, repo: 'octo/sandbox', branch: 'main', perIpPerHour, perDay });
  };

  it('allows 3 runs per IP per hour, then returns a retry-after', async () => {
    const demo = await demoService(3, 20);
    const results = [];
    for (let i = 0; i < 4; i++) results.push(await demo.run('ip-a'));
    expect(results.slice(0, 3).every((r) => r.status === 'enqueued')).toBe(true);
    expect(results[3]).toMatchObject({ status: 'limited' });
    const limited = results[3] as { retryAfterSeconds: number };
    expect(limited.retryAfterSeconds).toBeGreaterThan(3500);
    expect(limited.retryAfterSeconds).toBeLessThanOrEqual(3600);
    // A different visitor is unaffected.
    expect((await demo.run('ip-b')).status).toBe('enqueued');
  });

  it('enforces the global daily cap across visitors', async () => {
    const demo = await demoService(3, 5);
    const statuses = [];
    for (let i = 0; i < 7; i++) statuses.push((await demo.run(`ip-${i}`)).status);
    expect(statuses).toEqual(['enqueued', 'enqueued', 'enqueued', 'enqueued', 'enqueued', 'limited', 'limited']);
  });

  it('holds under concurrent requests (advisory lock)', async () => {
    const demo = await demoService(3, 20);
    const results = await Promise.all(Array.from({ length: 10 }, () => demo.run('ip-burst')));
    expect(results.filter((r) => r.status === 'enqueued')).toHaveLength(3);
  });

  it('counts runs from before a restart (limits are durable)', async () => {
    await (await demoService(3, 20)).run('ip-r');
    await (await demoService(3, 20)).run('ip-r');
    await (await demoService(3, 20)).run('ip-r');
    expect((await (await demoService(3, 20)).run('ip-r')).status).toBe('limited');
  });

  it('lets admins bypass the limits', async () => {
    const demo = await demoService(1, 1);
    await demo.run('ip-x');
    expect((await demo.run('ip-x', { bypassLimits: true })).status).toBe('enqueued');
  });
});
