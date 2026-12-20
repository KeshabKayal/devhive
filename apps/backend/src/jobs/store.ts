import type { JobSource, JobStatus, JobSummary, JobType, QueueJob, WebhookPayload } from 'shared';
import type { Queryable } from '../db/pool.js';

interface JobRow {
  id: string;
  type: JobType;
  source: JobSource;
  repo: string;
  target_number: number | null;
  payload: WebhookPayload;
  status: JobStatus;
  attempts: number;
  error: string | null;
  result_url: string | null;
  model: string | null;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  total_tokens: number | null;
  cost_usd: string | null;
  llm_latency_ms: number | null;
  latency_ms: number | null;
  created_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
}

export interface NewJob {
  id: string;
  type: JobType;
  source: JobSource;
  repo: string;
  targetNumber: number | null;
  headSha: string | null;
  dedupeKey: string | null;
  deliveryId: string | null;
  payload: WebhookPayload;
  requesterIpHash: string | null;
}

export interface LlmCallRecord {
  purpose: string;
  model: string;
  attempt: number;
  status: 'ok' | 'error';
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  costUsd: number | null;
  latencyMs: number;
  error: string | null;
}

const SUMMARY_COLUMNS = `
  id, type, source, repo, target_number, payload, status, attempts, error, result_url,
  model, prompt_tokens, completion_tokens, total_tokens, cost_usd, llm_latency_ms, latency_ms,
  created_at, started_at, finished_at`;

export function toSummary(row: JobRow): JobSummary {
  return {
    id: row.id,
    type: row.type,
    source: row.source,
    repo: row.repo,
    targetNumber: row.target_number,
    status: row.status,
    attempts: row.attempts,
    error: row.error,
    resultUrl: row.result_url,
    createdAt: row.created_at.toISOString(),
    startedAt: row.started_at?.toISOString() ?? null,
    finishedAt: row.finished_at?.toISOString() ?? null,
    durationMs: row.latency_ms,
    metrics: {
      model: row.model,
      promptTokens: row.prompt_tokens,
      completionTokens: row.completion_tokens,
      totalTokens: row.total_tokens,
      costUsd: row.cost_usd === null ? null : Number(row.cost_usd),
      llmLatencyMs: row.llm_latency_ms,
    },
  };
}

/** Thin data-access layer over devhive.jobs / webhook_deliveries / llm_calls. */
export const jobStore = {
  /** Returns false when this delivery id was already recorded (a duplicate). */
  async recordDelivery(
    db: Queryable,
    d: { deliveryId: string; event: string; action: string | null; repo: string; outcome: string; jobId?: string | null },
  ): Promise<boolean> {
    const { rowCount } = await db.query(
      `INSERT INTO devhive.webhook_deliveries (delivery_id, event, action, repo, outcome, job_id)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (delivery_id) DO NOTHING`,
      [d.deliveryId, d.event, d.action, d.repo, d.outcome, d.jobId ?? null],
    );
    return rowCount === 1;
  },

  async setDeliveryOutcome(db: Queryable, deliveryId: string, outcome: string, jobId: string | null): Promise<void> {
    await db.query('UPDATE devhive.webhook_deliveries SET outcome = $2, job_id = $3 WHERE delivery_id = $1', [
      deliveryId,
      outcome,
      jobId,
    ]);
  },

  async countActive(db: Queryable): Promise<number> {
    const { rows } = await db.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM devhive.jobs WHERE status IN ('queued', 'running')`,
    );
    return Number(rows[0]?.n ?? 0);
  },

  /** Insert unless a live/successful job with the same dedupe key exists. Returns the new id, or null. */
  async insertJob(db: Queryable, job: NewJob): Promise<string | null> {
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO devhive.jobs
         (id, type, source, repo, target_number, head_sha, dedupe_key, delivery_id, payload, requester_ip_hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('queued', 'running', 'succeeded')
       DO NOTHING
       RETURNING id`,
      [
        job.id,
        job.type,
        job.source,
        job.repo,
        job.targetNumber,
        job.headSha,
        job.dedupeKey,
        job.deliveryId,
        JSON.stringify(job.payload),
        job.requesterIpHash,
      ],
    );
    return rows[0]?.id ?? null;
  },

  async findExistingByDedupeKey(db: Queryable, dedupeKey: string): Promise<string | null> {
    const { rows } = await db.query<{ id: string }>(
      `SELECT id FROM devhive.jobs
        WHERE dedupe_key = $1 AND status IN ('queued', 'running', 'succeeded')
        ORDER BY created_at DESC LIMIT 1`,
      [dedupeKey],
    );
    return rows[0]?.id ?? null;
  },

  async getQueueJob(db: Queryable, id: string): Promise<(QueueJob & { status: JobStatus }) | null> {
    const { rows } = await db.query<JobRow>(`SELECT ${SUMMARY_COLUMNS} FROM devhive.jobs WHERE id = $1`, [id]);
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      type: row.type,
      source: row.source,
      payload: row.payload,
      createdAt: row.created_at.toISOString(),
      attempt: row.attempts,
      status: row.status,
    };
  },

  async getSummary(db: Queryable, id: string): Promise<JobSummary | null> {
    const { rows } = await db.query<JobRow>(`SELECT ${SUMMARY_COLUMNS} FROM devhive.jobs WHERE id = $1`, [id]);
    return rows[0] ? toSummary(rows[0]) : null;
  },

  async listRecent(db: Queryable, limit = 25): Promise<JobSummary[]> {
    const { rows } = await db.query<JobRow>(
      `SELECT ${SUMMARY_COLUMNS} FROM devhive.jobs ORDER BY created_at DESC LIMIT $1`,
      [Math.min(Math.max(limit, 1), 100)],
    );
    return rows.map(toSummary);
  },

  async markRunning(db: Queryable, id: string, attempt: number): Promise<void> {
    await db.query(
      `UPDATE devhive.jobs
          SET status = 'running', attempts = $2, started_at = COALESCE(started_at, now()), error = NULL
        WHERE id = $1`,
      [id, attempt],
    );
  },

  async markSucceeded(db: Queryable, id: string, resultUrl: string | null): Promise<void> {
    await db.query(
      `UPDATE devhive.jobs
          SET status = 'succeeded', result_url = $2, finished_at = now(), error = NULL,
              latency_ms = (EXTRACT(EPOCH FROM (now() - started_at)) * 1000)::int
        WHERE id = $1`,
      [id, resultUrl],
    );
  },

  /** final=false puts the job back to 'queued' (pg-boss will retry it). */
  async markFailed(db: Queryable, id: string, error: string, final: boolean): Promise<void> {
    await db.query(
      `UPDATE devhive.jobs
          SET status = $3, error = left($2, 2000),
              finished_at = CASE WHEN $3 = 'failed' THEN now() ELSE NULL END,
              latency_ms = CASE WHEN $3 = 'failed'
                             THEN (EXTRACT(EPOCH FROM (now() - started_at)) * 1000)::int ELSE NULL END
        WHERE id = $1`,
      [id, error, final ? 'failed' : 'queued'],
    );
  },

  /** Store one model call and roll it up into the job's totals. */
  async recordLlmCall(db: Queryable, jobId: string, c: LlmCallRecord): Promise<void> {
    await db.query(
      `WITH ins AS (
         INSERT INTO devhive.llm_calls
           (job_id, purpose, model, attempt, status, prompt_tokens, completion_tokens, total_tokens,
            cost_usd, latency_ms, error)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       )
       UPDATE devhive.jobs
          SET model = $3,
              prompt_tokens = COALESCE(prompt_tokens, 0) + COALESCE($6, 0),
              completion_tokens = COALESCE(completion_tokens, 0) + COALESCE($7, 0),
              total_tokens = COALESCE(total_tokens, 0) + COALESCE($8, 0),
              cost_usd = CASE WHEN $9::numeric IS NULL THEN cost_usd ELSE COALESCE(cost_usd, 0) + $9::numeric END,
              llm_latency_ms = COALESCE(llm_latency_ms, 0) + $10
        WHERE id = $1`,
      [
        jobId,
        c.purpose,
        c.model,
        c.attempt,
        c.status,
        c.promptTokens,
        c.completionTokens,
        c.totalTokens,
        c.costUsd,
        c.latencyMs,
        c.error,
      ],
    );
  },
};
