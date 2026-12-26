import express, { Router, type Express, type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import type { JobSummary, RunRecording } from 'shared';
import type { Env } from './config/env.js';
import type { Logger } from './logger.js';
import { errorMessage } from './logger.js';
import { createWebhookRouter, type WebhookHandler } from './http/webhooks.js';
import { hashIp, isAdminRequest, requireAdmin } from './http/auth.js';
import { normalizeForwardedHeaders } from './http/forwarded.js';
import { publicJobView } from './http/visibility.js';
import type { DemoResult } from './jobs/demo.js';
import type { WorkerStatus } from './jobs/worker.js';
import * as githubApi from './github.js';

export type GitHubAdminApi = Pick<
  typeof githubApi,
  'listRepositories' | 'getTokenInfo' | 'listWebhooks' | 'registerWebhook' | 'createIssue'
>;

export interface AppDeps {
  env: Env;
  logger: Logger;
  handleWebhook: WebhookHandler;
  /** Readiness: rejects when the database is unreachable. */
  workerStatus?: () => Promise<WorkerStatus>;
  listJobs?: (limit: number) => Promise<JobSummary[]>;
  /** When the used-up daily AI quota resets; null while there is quota. */
  quotaResetAt?: () => Promise<Date | null>;
  /** A finished demo run to replay. Reads the database only. */
  getRecording?: () => Promise<RunRecording | null>;
  runDemo?: (ipHash: string, opts: { bypassLimits: boolean }) => Promise<DemoResult>;
  github?: GitHubAdminApi;
}

/** A dead database connection must not leave the probe hanging. */
const READY_TIMEOUT_MS = 5_000;
/** The dashboard needs its config even when the database is slow. */
const QUOTA_TIMEOUT_MS = 2_000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('timed out')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

const NAME_RE = /^[A-Za-z0-9_.-]{1,100}$/;
const repoRef = z.object({ owner: z.string().regex(NAME_RE), repo: z.string().regex(NAME_RE) });
const createIssueBody = repoRef.extend({
  title: z.string().trim().min(1).max(256),
  body: z.string().max(20_000).optional(),
  labels: z.array(z.string().trim().min(1).max(50)).max(10).optional(),
});

/** Map GitHub API failures to a status + message safe to show in the dashboard. */
function githubFailure(res: Response, logger: Logger, action: string, err: unknown): void {
  const status = (err as { status?: number })?.status;
  logger.error(`GitHub API call failed: ${action}`, { status, error: errorMessage(err) });
  if (status === 404) res.status(404).json({ error: 'Not found, or the token has no access to it' });
  else if (status === 401) res.status(502).json({ error: 'GitHub rejected the configured token' });
  else if (status === 403) res.status(502).json({ error: 'The token lacks permission for this action' });
  else if (status === 422) res.status(422).json({ error: 'GitHub rejected the request as invalid' });
  else res.status(502).json({ error: `Failed to ${action}` });
}

/**
 * Build the Express application. Has no side effects (no listening, no
 * timers), so tests can drive it with supertest.
 *
 * Access model:
 *   public  – health, config, recent jobs (redacted outside DEMO_REPO), recorded demo run, demo run (rate limited)
 *   GitHub  – POST /api/webhooks/github (HMAC-verified)
 *   admin   – everything that reads private data or writes to GitHub (X-Admin-Token)
 */
export function createApp(deps: AppDeps): Express {
  const { env, logger, handleWebhook, workerStatus } = deps;
  const github = deps.github ?? githubApi;
  const app = express();

  app.disable('x-powered-by');
  // The platform (Azure App Service) terminates TLS in front of the app; trust its
  // X-Forwarded-For so req.ip is the client. Azure appends the client port, so strip it first.
  app.set('trust proxy', env.TRUST_PROXY);
  app.use(normalizeForwardedHeaders);

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    next();
  });

  // Browsers may only call the API from the dashboard's origin(s). Requests
  // without an Origin header (GitHub, curl) are not subject to CORS.
  app.use(
    cors({
      origin: (origin, cb) => cb(null, !origin || env.FRONTEND_ORIGINS.includes(origin)),
      methods: ['GET', 'POST'],
      allowedHeaders: ['Content-Type', 'X-Admin-Token', 'Authorization'],
      maxAge: 600,
    }),
  );

  // ── Health ──────────────────────────────────────
  // Liveness: the platform restarts the container when this fails, so it says only that the
  // process answers. A stuck worker or database must never fail it (that would be a restart loop).
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', uptime: process.uptime() });
  });
  app.get('/api/ready', async (_req, res) => {
    if (!workerStatus) {
      res.json({ status: 'ready' });
      return;
    }
    const worker = await withTimeout(workerStatus(), READY_TIMEOUT_MS).catch(() => null);
    const ready = worker !== null && worker.state !== 'stalled' && worker.state !== 'stopped';
    res.status(ready ? 200 : 503).json({
      status: ready ? 'ready' : 'unavailable',
      database: worker ? 'ok' : 'unreachable',
      worker: worker ?? { state: 'unknown' },
    });
  });

  // ── GitHub webhooks (signed; not rate limited per IP) ──
  app.use(
    createWebhookRouter({
      secret: env.GITHUB_WEBHOOK_SECRET,
      allowUnsigned: env.allowUnsignedWebhooks,
      logger,
      handle: handleWebhook,
    }),
  );

  // Everything below is browser-facing.
  app.use(
    '/api',
    rateLimit({ windowMs: 15 * 60_000, limit: 300, standardHeaders: 'draft-8', legacyHeaders: false }),
  );

  // ── Public, read-only ───────────────────────────
  app.get('/api/config', async (_req, res) => {
    const resetAt = deps.quotaResetAt
      ? await withTimeout(deps.quotaResetAt(), QUOTA_TIMEOUT_MS).catch((err: unknown) => {
          logger.warn('Could not check the AI quota', { error: errorMessage(err) });
          return null;
        })
      : null;
    res.json({
      demo: {
        enabled: Boolean(env.DEMO_REPO && deps.runDemo),
        repo: env.DEMO_REPO ?? null,
        perIpPerHour: env.DEMO_RATE_PER_IP_HOUR,
        perDay: env.DEMO_RATE_GLOBAL_DAY,
        unavailableUntil: resetAt?.toISOString() ?? null,
      },
      triggerLabel: env.DEVHIVE_TRIGGER_LABEL,
    });
  });

  app.get('/api/jobs', async (req, res) => {
    if (!deps.listJobs) {
      res.json({ jobs: [] });
      return;
    }
    const limit = Math.min(Math.max(Number(req.query.limit) || 25, 1), 100);
    try {
      const jobs = await deps.listJobs(limit);
      const admin = isAdminRequest(req, env.ADMIN_TOKEN);
      res.json({ jobs: admin ? jobs : jobs.map((j) => publicJobView(j, env.DEMO_REPO)) });
    } catch (err) {
      logger.error('Failed to list jobs', { error: errorMessage(err) });
      res.status(500).json({ error: 'Failed to load jobs' });
    }
  });

  app.get('/api/demo/recording', async (_req, res) => {
    try {
      res.json({ recording: env.DEMO_REPO && deps.getRecording ? await deps.getRecording() : null });
    } catch (err) {
      logger.error('Failed to load the recorded run', { error: errorMessage(err) });
      res.status(500).json({ error: 'Failed to load the recorded run' });
    }
  });

  // ── Public demo (rate limited per IP and globally, enforced in Postgres) ──
  app.post(
    '/api/demo/run',
    rateLimit({ windowMs: 60_000, limit: 5, standardHeaders: 'draft-8', legacyHeaders: false }),
    async (req, res) => {
      if (!deps.runDemo || !env.DEMO_REPO) {
        res.status(404).json({ error: 'The demo is not enabled on this deployment' });
        return;
      }
      const admin = isAdminRequest(req, env.ADMIN_TOKEN);
      const ipHash = hashIp(req.ip ?? 'unknown', env.ADMIN_TOKEN ?? env.GEMINI_API_KEY);
      try {
        const result = await deps.runDemo(ipHash, { bypassLimits: admin });
        switch (result.status) {
          case 'enqueued':
            res.status(202).json({ status: 'enqueued', jobId: result.jobId, repo: env.DEMO_REPO });
            return;
          case 'limited':
            res.setHeader('Retry-After', String(result.retryAfterSeconds));
            res.status(429).json({ error: result.reason, retryAfterSeconds: result.retryAfterSeconds });
            return;
          case 'quota':
            res.setHeader('Retry-After', String(result.retryAfterSeconds));
            res.status(503).json({ error: result.reason, retryAfterSeconds: result.retryAfterSeconds });
            return;
          case 'rejected':
            res.status(503).json({ error: result.reason });
            return;
          case 'disabled':
            res.status(404).json({ error: result.reason });
            return;
          case 'duplicate':
            res.status(409).json({ error: result.reason });
            return;
        }
      } catch (err) {
        logger.error('Demo run failed', { error: errorMessage(err) });
        res.status(500).json({ error: 'Failed to start the demo' });
      }
    },
  );

  // ── Admin ───────────────────────────────────────
  const admin = Router();
  const ADMIN_PATHS = ['/admin', '/github'];
  admin.use(
    ADMIN_PATHS,
    // Throttle failed token guesses (successful requests don't count).
    rateLimit({ windowMs: 15 * 60_000, limit: 20, skipSuccessfulRequests: true, standardHeaders: 'draft-8', legacyHeaders: false }),
    requireAdmin(env.ADMIN_TOKEN),
    express.json({ limit: '64kb' }),
  );

  admin.get('/admin/session', (_req, res) => {
    res.json({ admin: true });
  });

  admin.get('/github/user', async (_req, res) => {
    try {
      res.json(await github.getTokenInfo());
    } catch (err) {
      githubFailure(res, logger, 'get token info', err);
    }
  });

  admin.get('/github/repos', async (_req, res) => {
    try {
      res.json({ repos: await github.listRepositories() });
    } catch (err) {
      githubFailure(res, logger, 'list repositories', err);
    }
  });

  admin.get('/github/webhooks/:owner/:repo', async (req: Request<{ owner: string; repo: string }>, res) => {
    const ref = repoRef.safeParse(req.params);
    if (!ref.success) {
      res.status(400).json({ error: 'Invalid owner or repo' });
      return;
    }
    try {
      const hooks = await github.listWebhooks(ref.data.owner, ref.data.repo);
      const target = env.PUBLIC_BASE_URL ? `${env.PUBLIC_BASE_URL}/api/webhooks/github` : null;
      res.json({ hooks, target, connected: hooks.some((h) => h.active && h.url === target) });
    } catch (err) {
      githubFailure(res, logger, 'list webhooks', err);
    }
  });

  /** Point a repository's webhook at this API (URL decided server-side). */
  admin.post('/github/webhooks/register', async (req, res) => {
    const ref = repoRef.safeParse(req.body);
    if (!ref.success) {
      res.status(400).json({ error: 'Body must include valid owner and repo' });
      return;
    }
    if (!env.PUBLIC_BASE_URL || !env.GITHUB_WEBHOOK_SECRET) {
      res.status(400).json({ error: 'PUBLIC_API_URL and GITHUB_WEBHOOK_SECRET must be configured first' });
      return;
    }
    const url = `${env.PUBLIC_BASE_URL}/api/webhooks/github`;
    try {
      const hook = await github.registerWebhook(ref.data.owner, ref.data.repo, url, env.GITHUB_WEBHOOK_SECRET);
      logger.info('Webhook registered', { ...ref.data, hookId: hook.id });
      res.json({ success: true, hook });
    } catch (err) {
      if (errorMessage(err).includes('Hook already exists')) {
        res.json({ success: true, alreadyExists: true });
        return;
      }
      githubFailure(res, logger, 'register webhook', err);
    }
  });

  admin.post('/github/issues/create', async (req, res) => {
    const input = createIssueBody.safeParse(req.body);
    if (!input.success) {
      res.status(400).json({ error: 'Invalid issue: owner, repo and title are required' });
      return;
    }
    const { owner, repo, title, body, labels } = input.data;
    try {
      const issue = await github.createIssue(owner, repo, title, body ?? '', labels ?? []);
      logger.info('Issue created', { owner, repo, issueNumber: issue.number });
      res.json({ success: true, issue });
    } catch (err) {
      githubFailure(res, logger, 'create issue', err);
    }
  });

  app.use('/api', admin);

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  app.use((err: Error & { status?: number; type?: string }, _req: Request, res: Response, _next: NextFunction) => {
    // Body-parser errors (oversized or malformed bodies) carry a 4xx status.
    if (err.status && err.status >= 400 && err.status < 500) {
      res.status(err.status).json({ error: err.type === 'entity.too.large' ? 'Payload too large' : 'Bad request' });
      return;
    }
    logger.error('Unhandled server error', { error: err.message, stack: err.stack });
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}
