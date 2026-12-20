import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import type { PgBoss } from 'pg-boss';
import type { JobSource, JobSummary, JobType, WebhookPayload } from 'shared';
import { withTransaction, type Queryable } from '../db/pool.js';
import type { Logger } from '../logger.js';
import type { IncomingWebhook, WebhookOutcome } from '../http/webhooks.js';
import { jobStore } from './store.js';
import { dedupeKeyFor, resolveJobType, targetNumberFor } from './routing.js';

export const QUEUE_NAME = 'agent-jobs';

export interface EnqueueRequest {
  type: JobType;
  source: JobSource;
  payload: WebhookPayload;
  dedupeKey: string | null;
  delivery?: { id: string; event: string };
  requesterIpHash?: string | null;
  /**
   * Extra admission check run inside the enqueue transaction (e.g. demo rate
   * limits). Return null to admit, or a denial.
   */
  admit?: (db: Queryable) => Promise<AdmissionDenied | null>;
}

export interface AdmissionDenied {
  reason: string;
  retryAfterSeconds: number;
}

export type EnqueueResult =
  | { status: 'enqueued'; jobId: string }
  | { status: 'duplicate'; reason: string; jobId: string | null }
  | { status: 'rejected'; reason: string }
  | { status: 'limited'; reason: string; retryAfterSeconds: number };

export interface JobServiceOptions {
  pool: pg.Pool;
  boss: Pick<PgBoss, 'send'>;
  logger: Logger;
  maxQueueSize: number;
  /** Issues must carry this label before the auto-PR agent touches them. */
  triggerLabel?: string;
  onJobUpdate?: (job: JobSummary) => void;
}

/**
 * Accepts work and makes it durable. The delivery record, the job row and the
 * pg-boss job are written in ONE transaction, so a delivery is either fully
 * enqueued or not recorded at all (and can then be safely redelivered).
 */
export class JobService {
  private accepting = true;

  constructor(private readonly opts: JobServiceOptions) {}

  /** Stop accepting new jobs (used during shutdown). */
  stopAccepting(): void {
    this.accepting = false;
  }

  get isAccepting(): boolean {
    return this.accepting;
  }

  async enqueue(req: EnqueueRequest): Promise<EnqueueResult> {
    if (!this.accepting) return { status: 'rejected', reason: 'server is shutting down' };

    const { pool, boss, maxQueueSize } = this.opts;
    const repo = req.payload.repository.full_name;
    const jobId = randomUUID();

    const result = await withTransaction<EnqueueResult>(pool, async (client) => {
      if (req.delivery) {
        const fresh = await jobStore.recordDelivery(client, {
          deliveryId: req.delivery.id,
          event: req.delivery.event,
          action: req.payload.action ?? null,
          repo,
          outcome: 'pending',
        });
        if (!fresh) return { status: 'duplicate', reason: 'delivery already processed', jobId: null };
      }

      if ((await jobStore.countActive(client)) >= maxQueueSize) {
        // Throwing rolls back the delivery row too, so a redelivery is not treated as a duplicate.
        throw new QueueFullError(maxQueueSize);
      }

      if (req.admit) {
        const denied = await req.admit(client);
        if (denied) return { status: 'limited', ...denied };
      }

      const inserted = await jobStore.insertJob(client, {
        id: jobId,
        type: req.type,
        source: req.source,
        repo,
        targetNumber: targetNumberFor(req.payload),
        headSha: req.payload.pull_request?.head?.sha ?? null,
        dedupeKey: req.dedupeKey,
        deliveryId: req.delivery?.id ?? null,
        payload: req.payload,
        requesterIpHash: req.requesterIpHash ?? null,
      });

      if (!inserted) {
        const existing = req.dedupeKey ? await jobStore.findExistingByDedupeKey(client, req.dedupeKey) : null;
        if (req.delivery) await jobStore.setDeliveryOutcome(client, req.delivery.id, 'duplicate-job', existing);
        return { status: 'duplicate', reason: `a ${req.type} job already exists for this target`, jobId: existing };
      }

      // Same transaction as the rows above, via pg-boss's adapter interface.
      await boss.send(QUEUE_NAME, { jobId }, { id: jobId, db: { executeSql: (text, values) => client.query(text, values) } });

      if (req.delivery) await jobStore.setDeliveryOutcome(client, req.delivery.id, 'enqueued', jobId);
      return { status: 'enqueued', jobId };
    }).catch((err: unknown) => {
      if (err instanceof QueueFullError) return { status: 'rejected', reason: err.message } as const;
      throw err;
    });

    if (result.status === 'enqueued') {
      this.opts.logger.info('Job enqueued', { jobId, type: req.type, source: req.source, repo });
      await this.publish(jobId);
    }
    return result;
  }

  /** Webhook entry point: route the event, dedupe, enqueue. */
  readonly handleWebhook = async (hook: IncomingWebhook): Promise<WebhookOutcome> => {
    const type = resolveJobType(hook.event, hook.payload);
    if (!type) return { status: 'ignored', reason: `no agent handles ${hook.event}.${hook.payload.action}` };

    // Opt-in only: anyone can open an issue on a public repo, so the auto-PR
    // agent acts only on issues a maintainer has labelled.
    if (type === 'auto-pr') {
      const label = (this.opts.triggerLabel ?? 'devhive').toLowerCase();
      const labels = hook.payload.issue?.labels ?? [];
      if (!labels.some((l) => l?.name?.toLowerCase() === label)) {
        return { status: 'ignored', reason: `issue is not labelled "${label}"` };
      }
    }

    const result = await this.enqueue({
      type,
      source: 'webhook',
      payload: hook.payload,
      dedupeKey: dedupeKeyFor(type, hook.payload),
      delivery: { id: hook.deliveryId, event: hook.event },
    });
    if (result.status === 'enqueued') return { status: 'enqueued', jobId: result.jobId, jobType: type };
    if (result.status === 'limited') return { status: 'rejected', reason: result.reason };
    return result;
  };

  async publish(jobId: string): Promise<void> {
    if (!this.opts.onJobUpdate) return;
    const summary = await jobStore.getSummary(this.opts.pool, jobId).catch(() => null);
    if (summary) this.opts.onJobUpdate(summary);
  }
}

export class QueueFullError extends Error {
  constructor(max: number) {
    super(`queue is full (${max} jobs waiting or running); try again later`);
    this.name = 'QueueFullError';
  }
}
