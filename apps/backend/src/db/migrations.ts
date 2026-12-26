import type pg from 'pg';
import { withTransaction } from './pool.js';

/**
 * Forward-only SQL migrations for DevHive's own tables (pg-boss manages its
 * own schema). Append new entries; never edit an applied one.
 */
export const MIGRATIONS: Array<{ version: number; name: string; sql: string }> = [
  {
    version: 1,
    name: 'jobs, deliveries and llm call metrics',
    sql: `
      CREATE TABLE devhive.jobs (
        id                uuid PRIMARY KEY,
        type              text NOT NULL CHECK (type IN ('auto-pr', 'code-review', 'auto-document')),
        source            text NOT NULL CHECK (source IN ('webhook', 'demo', 'admin')),
        repo              text NOT NULL,
        target_number     integer,
        head_sha          text,
        dedupe_key        text,
        delivery_id       text,
        payload           jsonb NOT NULL,
        status            text NOT NULL DEFAULT 'queued'
                            CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
        attempts          integer NOT NULL DEFAULT 0,
        error             text,
        result_url        text,
        requester_ip_hash text,
        -- Phase 5 metrics: totals across every LLM call the job made.
        model             text,
        prompt_tokens     integer,
        completion_tokens integer,
        total_tokens      integer,
        cost_usd          numeric(12, 6),
        llm_latency_ms    integer,
        latency_ms        integer,
        created_at        timestamptz NOT NULL DEFAULT now(),
        started_at        timestamptz,
        finished_at       timestamptz
      );

      -- One live/successful job per logical unit of work: this is what stops
      -- "opened" + "assigned" (or a redelivery) from opening two PRs.
      CREATE UNIQUE INDEX jobs_dedupe_key_uq ON devhive.jobs (dedupe_key)
        WHERE dedupe_key IS NOT NULL AND status IN ('queued', 'running', 'succeeded');
      CREATE INDEX jobs_created_at_idx ON devhive.jobs (created_at DESC);
      CREATE INDEX jobs_active_idx ON devhive.jobs (status) WHERE status IN ('queued', 'running');
      CREATE INDEX jobs_demo_idx ON devhive.jobs (created_at, requester_ip_hash) WHERE source = 'demo';

      CREATE TABLE devhive.webhook_deliveries (
        delivery_id text PRIMARY KEY,
        event       text NOT NULL,
        action      text,
        repo        text NOT NULL,
        job_id      uuid REFERENCES devhive.jobs (id) ON DELETE SET NULL,
        outcome     text NOT NULL,
        received_at timestamptz NOT NULL DEFAULT now()
      );

      -- One row per model call (including failed attempts), for cost/latency analysis.
      CREATE TABLE devhive.llm_calls (
        id                bigserial PRIMARY KEY,
        job_id            uuid NOT NULL REFERENCES devhive.jobs (id) ON DELETE CASCADE,
        purpose           text NOT NULL,
        model             text NOT NULL,
        attempt           integer NOT NULL,
        status            text NOT NULL CHECK (status IN ('ok', 'error')),
        prompt_tokens     integer,
        completion_tokens integer,
        total_tokens      integer,
        cost_usd          numeric(12, 6),
        latency_ms        integer NOT NULL,
        error             text,
        created_at        timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX llm_calls_job_id_idx ON devhive.llm_calls (job_id);
    `,
  },
  {
    version: 2,
    name: 'saved run logs and the daily AI quota',
    sql: `
      -- The live log of a successful DEMO_REPO job: [{ at, message }]. Plain json, not jsonb:
      -- model output may contain \\u0000, which jsonb rejects.
      ALTER TABLE devhive.jobs ADD COLUMN run_log json;
      -- Set when the job failed because the model's daily quota was used up.
      ALTER TABLE devhive.jobs ADD COLUMN ai_quota_reset_at timestamptz;
      CREATE INDEX jobs_ai_quota_idx ON devhive.jobs (ai_quota_reset_at) WHERE ai_quota_reset_at IS NOT NULL;
    `,
  },
];

/** Apply pending migrations. Safe to call from several instances at once. */
export async function migrate(pool: pg.Pool): Promise<number[]> {
  return withTransaction(pool, async (client) => {
    // Serialize concurrent deploys: the lock is released at COMMIT/ROLLBACK.
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('devhive.migrations'))`);
    await client.query('CREATE SCHEMA IF NOT EXISTS devhive');
    await client.query(`
      CREATE TABLE IF NOT EXISTS devhive.schema_migrations (
        version    integer PRIMARY KEY,
        name       text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`);
    const { rows } = await client.query<{ version: number }>('SELECT version FROM devhive.schema_migrations');
    const applied = new Set(rows.map((r) => r.version));

    const ran: number[] = [];
    for (const m of MIGRATIONS) {
      if (applied.has(m.version)) continue;
      await client.query(m.sql);
      await client.query('INSERT INTO devhive.schema_migrations (version, name) VALUES ($1, $2)', [m.version, m.name]);
      ran.push(m.version);
    }
    return ran;
  });
}
