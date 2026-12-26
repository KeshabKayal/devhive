import type { WebhookPayload } from 'shared';
import type { Queryable } from '../db/pool.js';
import type { AdmissionDenied, EnqueueResult, JobService } from './service.js';
import { dailyQuotaMessage } from '../ai/quota.js';

/**
 * Small, self-contained tasks for the public "Run demo" button. Each run
 * opens a PR on DEMO_REPO, which in turn triggers the code-review agent.
 */
export const DEMO_TASKS: Array<{ title: string; body: string }> = [
  {
    title: 'Add a slugify utility',
    body: 'Add `slugify(text)` that lowercases, trims, replaces whitespace and punctuation with single hyphens, and strips leading/trailing hyphens. Include JSDoc and a few usage examples.',
  },
  {
    title: 'Add a human-readable duration formatter',
    body: 'Add `formatDuration(ms)` returning strings like "1h 2m 3s", omitting zero units, and "0s" for 0. Reject negative input with a RangeError.',
  },
  {
    title: 'Add a retry-with-backoff helper',
    body: 'Add `retry(fn, { retries, baseDelayMs })` that retries an async function with exponential backoff and rethrows the last error.',
  },
  {
    title: 'Add a tiny LRU cache',
    body: 'Add a generic `LruCache<K, V>` class with `get`, `set`, `has` and a fixed capacity that evicts the least recently used entry.',
  },
  {
    title: 'Add an email address validator',
    body: 'Add `isValidEmail(input)` with a pragmatic regex, trimming whitespace, and a max length of 254 characters.',
  },
];

export interface DemoOptions {
  jobs: JobService;
  repo: string | undefined;
  branch: string;
  perIpPerHour: number;
  perDay: number;
  pickTask?: () => { title: string; body: string };
  /** When the used-up daily AI quota resets; null while there is quota. */
  quotaResetAt?: () => Promise<Date | null>;
}

export type DemoResult =
  | EnqueueResult
  | { status: 'disabled'; reason: string }
  | { status: 'quota'; reason: string; retryAfterSeconds: number };

export class DemoService {
  constructor(private readonly o: DemoOptions) {}

  get enabled(): boolean {
    return Boolean(this.o.repo);
  }

  /** Enqueue a demo auto-PR, unless a demo limit or the daily AI quota is reached (admins bypass both). */
  async run(ipHash: string, opts: { bypassLimits?: boolean } = {}): Promise<DemoResult> {
    const { repo, branch, perIpPerHour, perDay } = this.o;
    if (!repo) return { status: 'disabled', reason: 'The demo is not configured (DEMO_REPO is unset)' };

    const resetAt = opts.bypassLimits ? null : await this.o.quotaResetAt?.();
    if (resetAt) {
      const retryAfterSeconds = Math.max(1, Math.ceil((resetAt.getTime() - Date.now()) / 1000));
      return { status: 'quota', reason: dailyQuotaMessage(resetAt), retryAfterSeconds };
    }

    const task = (this.o.pickTask ?? randomTask)();
    const [owner, name] = repo.split('/') as [string, string];
    const payload: WebhookPayload = {
      action: 'demo',
      repository: { name, full_name: `${owner}/${name}`, clone_url: `https://github.com/${repo}.git`, default_branch: branch },
      sender: { login: 'devhive-demo', id: 0 },
      issue: { number: 0, title: task.title, body: task.body, labels: [{ name: 'devhive' }], assignees: [] },
    };

    return this.o.jobs.enqueue({
      type: 'auto-pr',
      source: 'demo',
      payload,
      dedupeKey: null,
      requesterIpHash: ipHash,
      admit: opts.bypassLimits ? undefined : (db) => checkDemoLimits(db, ipHash, perIpPerHour, perDay),
    });
  }
}

function randomTask() {
  return DEMO_TASKS[Math.floor(Math.random() * DEMO_TASKS.length)] ?? DEMO_TASKS[0]!;
}

/**
 * Durable, exact rate limits: counted from devhive.jobs under an advisory
 * lock, so they survive restarts and cannot be raced by parallel requests.
 */
export async function checkDemoLimits(
  db: Queryable,
  ipHash: string,
  perIpPerHour: number,
  perDay: number,
): Promise<AdmissionDenied | null> {
  await db.query(`SELECT pg_advisory_xact_lock(hashtext('devhive.demo'))`);
  const { rows } = await db.query<{
    day_count: number;
    day_retry: number | null;
    ip_count: number;
    ip_retry: number | null;
  }>(
    `SELECT
       count(*)::int AS day_count,
       ceil(extract(epoch FROM (min(created_at) + interval '1 day' - now())))::int AS day_retry,
       (count(*) FILTER (WHERE requester_ip_hash = $1 AND created_at > now() - interval '1 hour'))::int AS ip_count,
       ceil(extract(epoch FROM (
         min(created_at) FILTER (WHERE requester_ip_hash = $1 AND created_at > now() - interval '1 hour')
         + interval '1 hour' - now())))::int AS ip_retry
     FROM devhive.jobs
     WHERE source = 'demo' AND created_at > now() - interval '1 day'`,
    [ipHash],
  );
  const r = rows[0];
  if (!r) return null;
  if (r.ip_count >= perIpPerHour) {
    return {
      reason: `Demo limit reached: ${perIpPerHour} runs per hour per visitor`,
      retryAfterSeconds: Math.max(1, r.ip_retry ?? 3600),
    };
  }
  if (r.day_count >= perDay) {
    return {
      reason: `Daily demo limit reached (${perDay} runs per day across all visitors)`,
      retryAfterSeconds: Math.max(1, r.day_retry ?? 86_400),
    };
  }
  return null;
}
