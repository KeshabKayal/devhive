/**
 * Saved runs and the daily AI quota against a real Postgres + pg-boss.
 * Uses its own database, because queue.int.test.ts runs in parallel and resets its schemas.
 * Skipped unless TEST_DATABASE_URL is set (see queue.int.test.ts).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';
import { PgBoss } from 'pg-boss';
import type { WebhookPayload } from 'shared';
import { GeminiRequestError } from '../../src/ai/errors.js';
import { migrate } from '../../src/db/migrations.js';
import { DemoService } from '../../src/jobs/demo.js';
import { JobService, QUEUE_NAME } from '../../src/jobs/service.js';
import { jobStore, type SavedLogLine } from '../../src/jobs/store.js';
import { JobWorker, type AgentRunner } from '../../src/jobs/worker.js';
import { silentLogger } from '../../src/logger.js';

const baseUrl = process.env.TEST_DATABASE_URL;
const DB = 'devhive_recording_test';
const DEMO_REPO = 'octo/sandbox';

const payload = (fullName: string): WebhookPayload => ({
  action: 'demo',
  repository: { name: fullName.split('/')[1]!, full_name: fullName, clone_url: '', default_branch: 'main' },
  sender: { login: 'octocat', id: 1 },
  issue: { number: 0, title: 'Add a helper', body: null, labels: [], assignees: [] },
});

describe.skipIf(!baseUrl)('recorded runs and daily quota (Postgres)', () => {
  let pool: pg.Pool;
  let boss: PgBoss;

  beforeAll(async () => {
    const admin = new pg.Client({ connectionString: baseUrl });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${DB}`);
    await admin.end();
    const dbUrl = new URL(baseUrl!);
    dbUrl.pathname = `/${DB}`;
    const url = dbUrl.toString();
    pool = new pg.Pool({ connectionString: url, max: 5 });
    await migrate(pool);
    boss = new PgBoss({ connectionString: url, schema: 'pgboss_test', max: 2 });
    boss.on('error', () => {});
    await boss.start();
    await boss.createQueue(QUEUE_NAME).catch(() => {});
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE devhive.llm_calls, devhive.webhook_deliveries, devhive.jobs CASCADE');
    await boss.deleteAllJobs(QUEUE_NAME).catch(() => {});
  });

  afterAll(async () => {
    await boss?.stop({ graceful: false, close: true, timeout: 2_000 }).catch(() => {});
    await pool?.end();
  });

  /** Queue one job, run it with `run`, and wait until pg-boss is done with it too. */
  async function runJob(run: AgentRunner, repo = DEMO_REPO): Promise<string> {
    const jobs = new JobService({ pool, boss, logger: silentLogger, maxQueueSize: 5 });
    const res = await jobs.enqueue({ type: 'auto-pr', source: 'demo', payload: payload(repo), dedupeKey: null });
    if (res.status !== 'enqueued') throw new Error('expected enqueued');
    const worker = new JobWorker({ boss, pool, logger: silentLogger, run, publish: async () => {}, demoRepo: DEMO_REPO });
    await worker.start();
    try {
      await expect.poll(async () => {
        const [job] = await boss.findJobs(QUEUE_NAME, { id: res.jobId } as never);
        return (job as { state?: string } | undefined)?.state;
      }, { timeout: 15_000, interval: 100 }).toMatch(/completed|retry/);
    } finally {
      await worker.stop(1_000);
    }
    return res.jobId;
  }

  async function insert(o: {
    type: 'auto-pr' | 'code-review'; minute: number; pr: number; repo?: string; source?: 'demo' | 'webhook';
    status?: 'succeeded' | 'failed'; attempts?: number; log?: SavedLogLine[];
  }): Promise<string> {
    const id = randomUUID();
    const repo = o.repo ?? DEMO_REPO;
    const start = new Date(Date.UTC(2026, 11, 20, 10, o.minute));
    await pool.query(
      `INSERT INTO devhive.jobs (id, type, source, repo, target_number, payload, status, attempts, result_url, run_log, created_at, started_at, finished_at)
       VALUES ($1, $2, $3, $4, $5, '{}', $6, $7, $8, $9::json, $10, $10, $10::timestamptz + interval '5 seconds')`,
      [
        id, o.type, o.source ?? (o.type === 'auto-pr' ? 'demo' : 'webhook'), repo, o.type === 'auto-pr' ? 0 : o.pr,
        o.status ?? 'succeeded', o.attempts ?? 1, `https://github.com/${repo}/pull/${o.pr}`, o.log ? JSON.stringify(o.log) : null, start,
      ],
    );
    return id;
  }
  const line = (message: string): SavedLogLine[] => [{ at: '2026-12-20T10:00:01.000Z', message }];

  it('a used-up daily quota fails the job after one attempt and blocks new demos until it resets', async () => {
    const raw = Object.assign(new Error('{"error":{"code":429,"details":[{"violations":[{"quotaId":"GenerateRequestsPerDayPerProjectPerModel-FreeTier"}]}]}}'), { status: 429 });
    let calls = 0;
    const id = await runJob(async () => {
      calls++;
      throw new GeminiRequestError(429, raw);
    });
    expect(calls).toBe(1);
    expect(await jobStore.getSummary(pool, id)).toMatchObject({ status: 'failed', attempts: 1, error: expect.stringContaining('Demos work again after') });

    const resetAt = await jobStore.quotaResetAt(pool);
    expect(resetAt!.getTime()).toBeGreaterThan(Date.now());
    const demo = new DemoService({
      jobs: new JobService({ pool, boss, logger: silentLogger, maxQueueSize: 5 }),
      repo: DEMO_REPO, branch: 'main', perIpPerHour: 3, perDay: 20, quotaResetAt: () => jobStore.quotaResetAt(pool),
    });
    expect((await demo.run('ip')).status).toBe('quota');

    // A model call that works again (new key or model) lifts it early.
    await jobStore.recordLlmCall(pool, id, {
      purpose: 'auto-pr', model: 'm', attempt: 1, status: 'ok', promptTokens: 1, completionTokens: 1, totalTokens: 2, costUsd: null, latencyMs: 1, error: null,
    });
    expect(await jobStore.quotaResetAt(pool)).toBeNull();
  }, 20_000);

  it('forgets the quota once the reset time has passed', async () => {
    const id = await insert({ type: 'auto-pr', minute: 0, pr: 1, status: 'failed' });
    await pool.query(`UPDATE devhive.jobs SET ai_quota_reset_at = now() - interval '1 second' WHERE id = $1`, [id]);
    expect(await jobStore.quotaResetAt(pool)).toBeNull();
  });

  it('saves the live log of a demo-repo run, whatever the model wrote', async () => {
    await runJob(async (_job, { onLog }) => {
      onLog?.('[auto-pr] Agent initialized (attempt 1).');
      onLog?.('[auto-pr]    const nul = "\u0000"; // \ud800');
      return { resultUrl: `https://github.com/${DEMO_REPO}/pull/5` };
    });
    const recording = await jobStore.getRecording(pool, DEMO_REPO);
    expect(recording?.logs.map((l) => l.message)).toEqual(['[auto-pr] Agent initialized (attempt 1).', '[auto-pr]    const nul = "\u0000"; // \ud800']);
  }, 20_000);

  it('never saves the log of another repository', async () => {
    const id = await runJob(async (_job, { onLog }) => {
      onLog?.('private code');
      return { resultUrl: 'https://github.com/octo/private/pull/5' };
    }, 'octo/private');
    const { rows } = await pool.query('SELECT status, run_log FROM devhive.jobs WHERE id = $1', [id]);
    expect(rows[0]).toEqual({ status: 'succeeded', run_log: null });
    expect(await jobStore.getRecording(pool, DEMO_REPO)).toBeNull();
  }, 20_000);

  it('picks the newest clean demo run with a saved log, together with its review', async () => {
    const pr = await insert({ type: 'auto-pr', minute: 0, pr: 1, log: line('pr 1') });
    const review = await insert({ type: 'code-review', minute: 1, pr: 1, log: line('review 1') });
    await insert({ type: 'auto-pr', minute: 10, pr: 2 }); // newer, but its log was never saved
    await insert({ type: 'code-review', minute: 11, pr: 2 });
    await insert({ type: 'auto-pr', minute: 20, pr: 3, attempts: 2, log: line('retried') });
    await insert({ type: 'auto-pr', minute: 21, pr: 4, status: 'failed' });
    await insert({ type: 'auto-pr', minute: 22, pr: 1, repo: 'octo/private', log: line('private') });
    await insert({ type: 'code-review', minute: 23, pr: 1, repo: 'octo/private', log: line('private') });

    const recording = await jobStore.getRecording(pool, 'Octo/Sandbox');
    expect(recording?.recordedAt).toBe('2026-12-20T10:00:00.000Z');
    expect(recording?.jobs.map((j) => j.id)).toEqual([pr, review]);
    expect(recording?.logs.map((l) => [l.jobId, l.message])).toEqual([[pr, 'pr 1'], [review, 'review 1']]);
  });

  it('falls back to a run from before logs were saved', async () => {
    const pr = await insert({ type: 'auto-pr', minute: 0, pr: 2 });
    const recording = await jobStore.getRecording(pool, DEMO_REPO);
    expect(recording).toMatchObject({ jobs: [{ id: pr }], logs: [] });
  });
});
