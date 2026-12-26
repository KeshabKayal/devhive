import type pg from 'pg';
import type { PgBoss } from 'pg-boss';
import type { QueueJob } from 'shared';
import type { Logger } from '../logger.js';
import { errorMessage } from '../logger.js';
import { jobStore } from './store.js';
import { QUEUE_NAME } from './service.js';
import { NonRetryableError } from '../errors.js';
import { GeminiRequestError, publicErrorMessage } from '../ai/errors.js';
import { isPublicRepo } from '../http/visibility.js';
import type { LlmCallRecord, SavedLogLine } from './store.js';
import { JobBusyError, tryAcquireJobLease } from './lease.js';
import { QUEUE_SCHEMA } from './boss.js';

export { NonRetryableError };

/** Retries after the first attempt. Total attempts = RETRY_LIMIT + 1. */
export const RETRY_LIMIT = 2;

export interface AgentContext {
  signal: AbortSignal;
  /** Persist one model call (tokens, latency) against the job. */
  onLlmCall: (call: LlmCallRecord) => Promise<void>;
  /** Called with every line sent to the live log, so the run can be replayed later. */
  onLog?: (line: string) => void;
}

export interface AgentResult {
  resultUrl: string | null;
}

export type AgentRunner = (job: QueueJob, ctx: AgentContext) => Promise<AgentResult>;

/** Restart the worker when jobs have waited this long and none was picked up. */
export const STALL_MS = 60_000;
const WATCHDOG_INTERVAL_MS = 10_000;

export interface WorkerStatus {
  /**
   * idle: polling, nothing overdue · busy: running a job · stalled: jobs are
   * waiting and none was picked up for STALL_MS · stopped: not taking jobs.
   */
  state: 'idle' | 'busy' | 'stalled' | 'stopped';
  /** Jobs ready to run now (not ones waiting out a retry delay). */
  waitingJobs: number;
  oldestWaitingSeconds: number;
  /** Times the watchdog has restarted the worker since this process started. */
  restarts: number;
}

export interface JobWorkerOptions {
  /** A started pg-boss instance. */
  boss: PgBoss;
  /** Makes a new (not started) instance for a restart. Without it the watchdog only reports. */
  createBoss?: () => PgBoss;
  /** Schema `boss` uses. */
  queueSchema?: string;
  stallMs?: number;
  watchdogIntervalMs?: number;
  pool: pg.Pool;
  logger: Logger;
  run: AgentRunner;
  publish: (jobId: string) => Promise<void>;
  /** Logs are saved only for this repository, the one whose logs are public anyway. */
  demoRepo?: string;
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
 *
 * Watchdog: if jobs are waiting but none is picked up for STALL_MS, polling is
 * stuck, and it is replaced by a new pg-boss instance. This cannot run a job
 * twice: it never happens while a job is running here, pg-boss gives a claimed
 * job to nobody else, the replaced instance is refused any job it still
 * delivers, and the lease above covers whatever is left.
 */
export class JobWorker {
  private inFlight: { promise: Promise<void>; abort: AbortController; jobId: string } | null = null;
  private started = false;
  private stopped = false;
  private current: PgBoss;
  /** Identifies the instance allowed to run jobs; bumped by every restart. */
  private generation = 0;
  private restarts = 0;
  /** Last time a job was picked up or finished (or the worker first started). */
  private lastActivityAt = Date.now();
  private lastRestartAt = 0;
  private watchdog: NodeJS.Timeout | null = null;
  private checking = false;

  constructor(private readonly opts: JobWorkerOptions) {
    this.current = opts.boss;
  }

  /** The pg-boss instance in use. It changes on a restart, so do not hold on to it. */
  get boss(): PgBoss {
    return this.current;
  }

  async start(): Promise<void> {
    await this.register(this.current, this.generation);
    this.started = true;
    this.lastActivityAt = Date.now();
    this.watchdog = setInterval(() => void this.checkStall(), this.opts.watchdogIntervalMs ?? WATCHDOG_INTERVAL_MS);
    this.watchdog.unref();
    this.opts.logger.info('Job worker started', { queue: QUEUE_NAME });
  }

  /** Whether jobs are being picked up. Reads the queue through the API's own pool, not pg-boss's. */
  async status(): Promise<WorkerStatus> {
    const { rows } = await this.opts.pool.query<{ n: number; oldest: number }>(
      `SELECT count(*)::int AS n,
              COALESCE(EXTRACT(EPOCH FROM (now() - min(GREATEST(created_on, start_after)))), 0)::float8 AS oldest
         FROM ${this.opts.queueSchema ?? QUEUE_SCHEMA}.job
        WHERE name = $1 AND state IN ('created', 'retry') AND start_after <= now()`,
      [QUEUE_NAME],
    );
    const waiting = rows[0]?.n ?? 0;
    const oldest = rows[0]?.oldest ?? 0;
    // Jobs queue behind a running one by design, so only time spent idle counts.
    const overdueMs = waiting === 0 ? 0 : Math.min(oldest * 1000, Date.now() - this.lastActivityAt);
    const state =
      !this.started || this.stopped ? 'stopped'
      : this.inFlight ? 'busy'
      : overdueMs >= (this.opts.stallMs ?? STALL_MS) ? 'stalled'
      : 'idle';
    return { state, waitingJobs: waiting, oldestWaitingSeconds: Math.round(oldest), restarts: this.restarts };
  }

  private async checkStall(): Promise<void> {
    if (this.checking || this.stopped) return;
    this.checking = true;
    const { logger, createBoss } = this.opts;
    try {
      const status = await this.status();
      if (status.state !== 'stalled') return;
      // Give a restarted worker the same time to pick something up before trying again.
      if (Date.now() - this.lastRestartAt < (this.opts.stallMs ?? STALL_MS)) return;
      logger.error('Worker is stalled: jobs are waiting and none is being picked up', { ...status });
      if (createBoss) await this.restart(createBoss);
    } catch (err) {
      logger.error('Worker watchdog check failed; will try again', { error: errorMessage(err) });
    } finally {
      this.checking = false;
    }
  }

  private async restart(createBoss: () => PgBoss): Promise<void> {
    const { logger } = this.opts;
    this.lastRestartAt = Date.now();
    const activityBefore = this.lastActivityAt;
    const next = createBoss();
    try {
      await next.start();
      // The old worker may have recovered, or a shutdown begun, while the new one connected.
      if (this.stopped || this.inFlight || this.lastActivityAt !== activityBefore) {
        logger.info('Worker restart cancelled: it is no longer needed');
        void stopBoss(next);
        return;
      }
      // From here on the old instance is refused any job, so two can never run side by side.
      const old = this.current;
      this.generation++;
      this.current = next;
      void stopBoss(old);
      await this.register(next, this.generation);
      if (this.stopped) {
        await next.offWork(QUEUE_NAME, { wait: false });
        return;
      }
      this.restarts++;
      logger.warn('Worker restarted', { restarts: this.restarts });
    } catch (err) {
      if (this.current !== next) void stopBoss(next);
      throw err;
    }
  }

  private async register(boss: PgBoss, generation: number): Promise<void> {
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
        // Delivered late by an instance that was replaced (or is shutting down): leave it to the
        // current worker. Throwing hands it back to the queue.
        if (generation !== this.generation || this.stopped) throw new StaleWorkerError();
        this.lastActivityAt = Date.now();
        const abort = new AbortController();
        const onBossAbort = () => abort.abort(new Error('job aborted by queue'));
        job.signal.addEventListener('abort', onBossAbort, { once: true });
        const promise = this.process(job.data.jobId, job.retryCount, abort.signal).finally(() => {
          job.signal.removeEventListener('abort', onBossAbort);
          this.inFlight = null;
          this.lastActivityAt = Date.now();
        });
        this.inFlight = { promise, abort, jobId: job.data.jobId };
        await promise;
      },
    );
  }

  /**
   * Stop taking jobs, give the running job `timeoutMs` to finish, then abort it
   * and put it back in the queue. Returns once nothing is running.
   */
  async stop(timeoutMs: number): Promise<'idle' | 'finished' | 'requeued'> {
    this.stopped = true;
    if (this.watchdog) clearInterval(this.watchdog);
    if (!this.started) return 'idle';
    const { logger } = this.opts;
    await this.current.offWork(QUEUE_NAME, { wait: false }).catch(() => {});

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
      const lines: SavedLogLine[] = [];
      const onLog = (message: string) => void lines.push({ at: new Date().toISOString(), message });
      const result = await run({ ...job, attempt }, { signal, onLlmCall, onLog });
      const saveLog = isPublicRepo(job.payload.repository.full_name, this.opts.demoRepo);
      await jobStore.markSucceeded(pool, jobId, result.resultUrl, saveLog ? lines : null);
      log.info('Job succeeded', { resultUrl: result.resultUrl });
      await publish(jobId);
    } catch (err) {
      const message = errorMessage(err);
      const shutdown = signal.aborted && signal.reason instanceof ShutdownAbort;
      const final = !shutdown && (err instanceof NonRetryableError || retryCount >= RETRY_LIMIT);
      // The job row is shown on the dashboard, so it gets the short message; the log keeps the full one.
      const quotaResetAt = err instanceof GeminiRequestError ? err.quotaResetAt : null;
      await jobStore.markFailed(pool, jobId, shutdown ? 'interrupted by deploy; requeued' : publicErrorMessage(err), final, quotaResetAt);
      log[final ? 'error' : 'warn']('Job attempt failed', { attempt, final, error: message });
      await publish(jobId);
      // Returning normally completes the job in pg-boss (no retry); throwing schedules a retry.
      if (!final) throw err;
    }
  }
}

/**
 * Close a pg-boss instance without waiting for a stuck connection: stop() waits
 * for the poll in progress, which on a dead connection takes until its timeout.
 */
export async function stopBoss(boss: PgBoss, waitMs = 5_000): Promise<void> {
  await Promise.race([
    boss.stop({ graceful: false, close: true, timeout: waitMs }).catch(() => {}),
    new Promise((r) => setTimeout(r, waitMs).unref()),
  ]);
}

export class StaleWorkerError extends Error {
  constructor() {
    super('delivered to a worker that is no longer active');
    this.name = 'StaleWorkerError';
  }
}

export class ShutdownAbort extends Error {
  constructor() {
    super('server shutting down');
    this.name = 'ShutdownAbort';
  }
}
