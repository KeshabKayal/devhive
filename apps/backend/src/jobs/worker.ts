import type pg from 'pg';
import type { PgBoss } from 'pg-boss';
import type { QueueJob } from 'shared';
import type { Logger } from '../logger.js';
import { errorMessage } from '../logger.js';
import { jobStore } from './store.js';
import { QUEUE_NAME } from './service.js';
import { NonRetryableError } from '../errors.js';
import { publicErrorMessage } from '../ai/errors.js';
import type { LlmCallRecord } from './store.js';
import { JobBusyError, tryAcquireJobLease } from './lease.js';

export { NonRetryableError };

/** Retries after the first attempt. Total attempts = RETRY_LIMIT + 1. */
export const RETRY_LIMIT = 2;

export interface AgentContext {
  signal: AbortSignal;
  /** Persist one model call (tokens, latency) against the job. */
  onLlmCall: (call: LlmCallRecord) => Promise<void>;
}

export interface AgentResult {
  resultUrl: string | null;
}

export type AgentRunner = (job: QueueJob, ctx: AgentContext) => Promise<AgentResult>;

export interface JobWorkerOptions {
  boss: PgBoss;
  pool: pg.Pool;
  logger: Logger;
  run: AgentRunner;
  publish: (jobId: string) => Promise<void>;
}

/**
 * Pulls jobs from pg-boss one at a time (the Gemini free tier is the
 * bottleneck, so serial processing doubles as a rate limit).
 *
 * Durability: a job that is running when the process dies stays "active" in
 * pg-boss; once its heartbeat lapses pg-boss hands it to the next worker, so
 * nothing is lost across deploys or crashes.
 *
 * At most once at a time: every run holds a Postgres lease (see lease.ts), so
 * overlapping instances during a deploy can never execute the same job together,
 * and a job that already reached a final state is never executed again.
 */
export class JobWorker {
  private inFlight: { promise: Promise<void>; abort: AbortController; jobId: string } | null = null;
  private started = false;

  constructor(private readonly opts: JobWorkerOptions) {}

  async start(): Promise<void> {
    const { boss } = this.opts;
    await boss.createQueue(QUEUE_NAME, {
      retryLimit: RETRY_LIMIT,
      retryDelay: 30,
      retryBackoff: true,
      retryDelayMax: 600,
      expireInSeconds: 15 * 60,
      heartbeatSeconds: 60,
      retentionSeconds: 7 * 24 * 3600,
      deleteAfterSeconds: 7 * 24 * 3600,
    }).catch((err: unknown) => {
      // createQueue is idempotent in recent pg-boss versions; tolerate "already exists" from older ones.
      if (!/exist/i.test(errorMessage(err))) throw err;
    });

    await boss.work<{ jobId: string }>(
      QUEUE_NAME,
      { batchSize: 1, localConcurrency: 1, pollingIntervalSeconds: 2 },
      async ([job]) => {
        if (!job) return;
        const abort = new AbortController();
        const onBossAbort = () => abort.abort(new Error('job aborted by queue'));
        job.signal.addEventListener('abort', onBossAbort, { once: true });
        const promise = this.process(job.data.jobId, job.retryCount, abort.signal).finally(() => {
          job.signal.removeEventListener('abort', onBossAbort);
          this.inFlight = null;
        });
        this.inFlight = { promise, abort, jobId: job.data.jobId };
        await promise;
      },
    );
    this.started = true;
    this.opts.logger.info('Job worker started', { queue: QUEUE_NAME });
  }

  /**
   * Stop taking jobs, give the running job `timeoutMs` to finish, then abort it
   * and put it back in the queue. Returns once nothing is running.
   */
  async stop(timeoutMs: number): Promise<'idle' | 'finished' | 'requeued'> {
    if (!this.started) return 'idle';
    const { boss, logger } = this.opts;
    await boss.offWork(QUEUE_NAME, { wait: false }).catch(() => {});

    const current = this.inFlight;
    if (!current) return 'idle';

    logger.info('Waiting for running job to finish', { jobId: current.jobId, timeoutMs });
    const finished = await Promise.race([
      current.promise.then(() => true, () => true),
      new Promise<false>((r) => setTimeout(() => r(false), timeoutMs).unref()),
    ]);
    if (finished) return 'finished';

    logger.warn('Running job did not finish in time; aborting and requeueing', { jobId: current.jobId });
    current.abort.abort(new ShutdownAbort());
    await Promise.race([current.promise.catch(() => {}), new Promise((r) => setTimeout(r, 5_000).unref())]);
    return 'requeued';
  }

  private async process(jobId: string, retryCount: number, signal: AbortSignal): Promise<void> {
    const log = this.opts.logger.child({ jobId });
    const release = await tryAcquireJobLease(this.opts.pool, jobId);
    if (!release) {
      // Leave the row alone: it belongs to the instance that is running the job.
      log.warn('Job is already running on another instance; retrying later');
      throw new JobBusyError(jobId);
    }
    try {
      await this.execute(jobId, retryCount, signal, log);
    } finally {
      await release();
    }
  }

  private async execute(jobId: string, retryCount: number, signal: AbortSignal, log: Logger): Promise<void> {
    const { pool, run, publish } = this.opts;
    // Read the row only once the lease is held, so the status check cannot race another instance.
    const job = await jobStore.getQueueJob(pool, jobId);
    if (!job) {
      log.warn('Job row not found; skipping');
      return;
    }
    if (job.status === 'succeeded' || job.status === 'failed') {
      log.info('Job already finished; skipping duplicate execution', { status: job.status });
      return;
    }

    const attempt = retryCount + 1;
    await jobStore.markRunning(pool, jobId, attempt);
    await publish(jobId);
    log.info('Job started', { type: job.type, attempt });

    try {
      const onLlmCall = (call: LlmCallRecord) =>
        jobStore.recordLlmCall(pool, jobId, call).catch((e: unknown) => {
          log.warn('Failed to record LLM call metrics', { error: errorMessage(e) });
        });
      const result = await run({ ...job, attempt }, { signal, onLlmCall });
      await jobStore.markSucceeded(pool, jobId, result.resultUrl);
      log.info('Job succeeded', { resultUrl: result.resultUrl });
      await publish(jobId);
    } catch (err) {
      const message = errorMessage(err);
      const shutdown = signal.aborted && signal.reason instanceof ShutdownAbort;
      const final = !shutdown && (err instanceof NonRetryableError || retryCount >= RETRY_LIMIT);
      // The job row is shown on the dashboard, so it gets the short message; the log keeps the full one.
      await jobStore.markFailed(pool, jobId, shutdown ? 'interrupted by deploy; requeued' : publicErrorMessage(err), final);
      log[final ? 'error' : 'warn']('Job attempt failed', { attempt, final, error: message });
      await publish(jobId);
      // Returning normally completes the job in pg-boss (no retry); throwing schedules a retry.
      if (!final) throw err;
    }
  }
}

export class ShutdownAbort extends Error {
  constructor() {
    super('server shutting down');
    this.name = 'ShutdownAbort';
  }
}
