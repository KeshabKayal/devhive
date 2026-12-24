/**
 * A worker that silently stops picking up jobs (the outage of 2026-12-24).
 * Uses its own database, because queue.int.test.ts runs in parallel and resets its schemas.
 * Skipped unless TEST_DATABASE_URL is set (see queue.int.test.ts).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';
import type { PgBoss } from 'pg-boss';
import { migrate } from '../../src/db/migrations.js';
import { createBoss } from '../../src/jobs/boss.js';
import { DemoService } from '../../src/jobs/demo.js';
import { JobService, QUEUE_NAME } from '../../src/jobs/service.js';
import { JobWorker, stopBoss, type AgentRunner, type JobWorkerOptions } from '../../src/jobs/worker.js';
import { silentLogger } from '../../src/logger.js';
import { startFlakyProxy, viaProxy } from './flaky-proxy.js';

const baseUrl = process.env.TEST_DATABASE_URL;
const DB = 'devhive_worker_stall_test';
const NEVER = 600_000;
/**
 * Must stay well above the worker's 2 s poll interval, as in production (60 s): a healthy worker
 * leaves a waiting job alone for up to one interval. At 2 s the two raced, and the watchdog
 * sometimes restarted a worker that was only waiting for its next poll.
 */
const STALL_MS = 4_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(what: string, fn: () => Promise<boolean> | boolean, timeoutMs = 15_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await fn()) return;
    await sleep(100);
  }
  throw new Error(`timed out waiting for: ${what}`);
}

describe.skipIf(!baseUrl)('stalled worker (Postgres + pg-boss)', () => {
  let url: string;
  let pool: pg.Pool;
  let proxy: Awaited<ReturnType<typeof startFlakyProxy>>;
  let worker: JobWorker;
  let demo: DemoService;
  let ran: string[];
  let running: number;
  let maxRunning: number;

  const adminQuery = async (sql: string) => {
    const client = new pg.Client({ connectionString: baseUrl });
    await client.connect();
    await client.query(sql);
    await client.end();
  };

  beforeAll(async () => {
    await adminQuery(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
    await adminQuery(`CREATE DATABASE ${DB}`);
    const u = new URL(baseUrl!);
    u.pathname = `/${DB}`;
    url = u.toString();
    pool = new pg.Pool({ connectionString: url, max: 5 });
    pool.on('error', () => {});
    await migrate(pool);
  });

  afterAll(async () => {
    await pool?.end();
    await adminQuery(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
  });

  beforeEach(async () => {
    const u = new URL(url);
    proxy = await startFlakyProxy({ host: u.hostname, port: Number(u.port || 5432) });
    ran = [];
    running = maxRunning = 0;
    await pool.query('TRUNCATE devhive.llm_calls, devhive.webhook_deliveries, devhive.jobs CASCADE');
    await pool.query('DROP SCHEMA IF EXISTS pgboss CASCADE');
  });

  afterEach(async () => {
    await worker.stop(500);
    await proxy.close(); // first, so no stuck connection delays the stop
    await stopBoss(worker.boss, 2_000);
  });

  /** Only pg-boss goes through the proxy: the API's own connections stay healthy, as in the outage. */
  async function startWorker(
    o: { queryTimeoutMs: number; watchdog: boolean; run?: AgentRunner; holdRestart?: Promise<void> } & Partial<JobWorkerOptions>,
  ) {
    const newBoss = () =>
      createBoss({ DATABASE_URL: viaProxy(url, proxy.port), DATABASE_SSL: 'disable', DATABASE_CA_CERT: undefined }, silentLogger, {
        queryTimeoutMs: o.queryTimeoutMs,
      });
    /** The watchdog's replacement instance; it connects only once `holdRestart` resolves. */
    const replacementBoss = () => {
      const next = newBoss();
      const start = next.start.bind(next);
      next.start = async () => {
        await o.holdRestart;
        return start();
      };
      return next;
    };
    const boss: PgBoss = newBoss();
    await boss.start();
    worker = new JobWorker({
      boss,
      createBoss: o.watchdog ? replacementBoss : undefined,
      pool,
      logger: silentLogger,
      stallMs: STALL_MS,
      watchdogIntervalMs: 200,
      publish: async () => {},
      run: async (job, ctx) => {
        ran.push(job.id);
        maxRunning = Math.max(maxRunning, ++running);
        try {
          return o.run ? await o.run(job, ctx) : { resultUrl: null };
        } finally {
          running--;
        }
      },
    });
    const jobs = new JobService({
      pool,
      get boss() {
        return worker.boss;
      },
      logger: silentLogger,
      maxQueueSize: 50,
    });
    demo = new DemoService({ jobs, repo: 'octo/sandbox', branch: 'main', perIpPerHour: 50, perDay: 50 });
    await worker.start();
  }

  const runDemo = async () => {
    const res = await demo.run('ip');
    if (res.status !== 'enqueued') throw new Error(`demo was ${res.status}`);
    return res.jobId;
  };
  const row = async (id: string) =>
    (await pool.query<{ status: string; attempts: number }>('SELECT status, attempts FROM devhive.jobs WHERE id = $1', [id])).rows[0];
  const queueState = async (id: string) =>
    (await pool.query<{ state: string }>('SELECT state::text FROM pgboss.job WHERE name = $1 AND id = $2', [QUEUE_NAME, id])).rows[0]?.state;
  /** Freeze pg-boss's connections with a poll in progress on one of them. */
  const freezeWorker = async () => {
    await sleep(500);
    expect(proxy.freeze()).toBeGreaterThan(0);
    await sleep(2_300);
  };

  it('reports the stall, restarts the worker and runs the waiting jobs once', async () => {
    // Without a query timeout the stuck poll never ends, so only the watchdog can help.
    // The restart is held until the stall has been seen: it can be over within about 50 ms,
    // which polling the status every 100 ms would miss.
    let allowRestart = () => {};
    const holdRestart = new Promise<void>((r) => (allowRestart = r));
    await startWorker({ queryTimeoutMs: NEVER, watchdog: true, holdRestart });
    await freezeWorker();

    const ids = [await runDemo(), await runDemo()];
    expect(await worker.status()).toMatchObject({ state: 'idle', waitingJobs: 2 });
    await waitFor('the stall to be reported', async () => (await worker.status()).state === 'stalled');
    expect(await worker.status()).toMatchObject({ state: 'stalled', waitingJobs: 2, restarts: 0 });
    expect(ran).toEqual([]);

    allowRestart();
    await waitFor(
      'both jobs to succeed',
      async () => (await row(ids[1]!))?.status === 'succeeded' && (await row(ids[0]!))?.status === 'succeeded',
    );
    expect([...ran].sort()).toEqual([...ids].sort());
    expect(await row(ids[0]!)).toEqual({ status: 'succeeded', attempts: 1 });
    expect(await worker.status()).toMatchObject({ state: 'idle', waitingJobs: 0, restarts: 1 });

    // The restarted worker is used for new jobs too.
    const later = await runDemo();
    await waitFor('a later job', async () => (await row(later))?.status === 'succeeded');
  }, 30_000);

  it('recovers from a silent connection loss through the query timeout alone', async () => {
    await startWorker({ queryTimeoutMs: 1_500, watchdog: false });
    await freezeWorker();
    const id = await runDemo();
    await waitFor('the job to succeed', async () => (await row(id))?.status === 'succeeded');
    expect(ran).toEqual([id]);
    expect((await worker.status()).restarts).toBe(0);
  }, 30_000);

  it('does not restart while a long job is running and others wait behind it', async () => {
    await startWorker({
      queryTimeoutMs: NEVER,
      watchdog: true,
      run: async () => {
        if (ran.length === 1) await sleep(STALL_MS * 2);
        return { resultUrl: null };
      },
    });
    const first = await runDemo();
    await waitFor('the first job to start', () => ran.length === 1);
    const second = await runDemo();
    await sleep(STALL_MS + 1_000); // the second job is overdue, but only because the first is running
    expect(await worker.status()).toMatchObject({ state: 'busy', waitingJobs: 1, restarts: 0 });
    await waitFor('both jobs', async () => (await row(second))?.status === 'succeeded');
    expect(ran).toEqual([first, second]);
    expect(maxRunning).toBe(1);
    expect((await worker.status()).restarts).toBe(0);
  }, 30_000);

  it('refuses a job the replaced worker claims late, and runs it once afterwards', async () => {
    let finishFirst = () => {};
    const firstDone = new Promise<void>((r) => (finishFirst = r));
    await startWorker({
      queryTimeoutMs: NEVER,
      watchdog: true,
      run: async () => {
        if (ran.length === 1) await firstDone;
        return { resultUrl: null };
      },
    });
    await freezeWorker();
    const first = await runDemo();
    await waitFor('the restarted worker to run the first job', () => ran.length === 1);
    const second = await runDemo();

    // The old connection comes back and its stuck poll claims the second job.
    proxy.thaw();
    await waitFor('the late claim to be handed back', async () => (await queueState(second)) === 'retry');
    expect(ran).toEqual([first]);
    expect((await row(second))?.status).toBe('queued');

    finishFirst();
    await pool.query('UPDATE pgboss.job SET start_after = now() WHERE id = $1', [second]); // skip the 30 s retry delay
    await waitFor('the second job', async () => (await row(second))?.status === 'succeeded');
    expect(ran).toEqual([first, second]);
    expect(maxRunning).toBe(1);
  }, 40_000);

  it('keeps trying while the queue has no connection, then runs the job once', async () => {
    await startWorker({ queryTimeoutMs: NEVER, watchdog: true });
    proxy.refuse(true);
    proxy.cut();
    const id = await runDemo();
    await waitFor('the stall to be reported', async () => (await worker.status()).state === 'stalled');
    await sleep(STALL_MS + 500); // restart attempts fail meanwhile
    expect(ran).toEqual([]);
    proxy.refuse(false);
    await waitFor('the job to succeed', async () => (await row(id))?.status === 'succeeded');
    await sleep(STALL_MS + 500);
    expect(ran).toEqual([id]);
  }, 40_000);

  it('reports a stopped worker', async () => {
    await startWorker({ queryTimeoutMs: NEVER, watchdog: true });
    await worker.stop(500);
    expect((await worker.status()).state).toBe('stopped');
  });
});
