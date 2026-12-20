import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import type { WebhookPayload } from 'shared';
import type { Env } from './config/env.js';
import type { Logger } from './logger.js';
import { errorMessage } from './logger.js';
import { createWebhookRouter, type WebhookHandler } from './http/webhooks.js';
import {
  listRepositories,
  listWebhooks,
  registerWebhook,
  getTokenInfo,
  createIssue,
} from './github.js';

export interface AppDeps {
  env: Env;
  logger: Logger;
  handleWebhook: WebhookHandler;
  /** Readiness probe (e.g. a database ping). */
  checkReady?: () => Promise<boolean>;
}

/**
 * Build the Express application. Has no side effects (no listening, no
 * timers), so tests can drive it with supertest.
 */
export function createApp({ env, logger, handleWebhook, checkReady }: AppDeps): Express {
  const app = express();
  app.disable('x-powered-by');

  app.use(cors());

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ status: 'ok', uptime: process.uptime() });
  });

  /** Readiness: can we reach the database? */
  app.get('/api/ready', async (_req: Request, res: Response) => {
    const ready = checkReady ? await checkReady().catch(() => false) : true;
    res.status(ready ? 200 : 503).json({ status: ready ? 'ready' : 'unavailable' });
  });

  app.use(
    createWebhookRouter({
      secret: env.GITHUB_WEBHOOK_SECRET,
      allowUnsigned: env.allowUnsignedWebhooks,
      logger,
      handle: handleWebhook,
    }),
  );

  /** Mock webhook trigger (for local testing without GitHub). */
  app.post('/api/mock/github', express.json(), async (req: Request, res: Response) => {
    const { owner, repo, default_branch } = req.body ?? {};
    const fullName = owner && repo ? `${owner}/${repo}` : 'KeshabKayal/devhive1';
    const payload: WebhookPayload = {
      action: 'opened',
      repository: {
        name: repo ?? 'devhive',
        full_name: fullName,
        clone_url: `https://github.com/${fullName}.git`,
        default_branch: default_branch ?? 'main',
      },
      sender: { login: 'mock-user', id: 12345 },
      issue: {
        number: 42,
        title: 'Mock Issue for Auto-PR',
        body: 'Please implement a mock issue.',
        labels: [],
        assignees: [{ login: 'mock-user', id: 12345 }],
      },
    };
    const outcome = await handleWebhook({ deliveryId: `mock-${Date.now()}`, event: 'issues', payload });
    if (outcome.status === 'enqueued') {
      res.status(200).json({ status: 'enqueued', jobType: outcome.jobType });
    } else {
      res.status(400).json({ error: outcome.reason });
    }
  });

  app.get('/api/github/repos', async (_req: Request, res: Response) => {
    try {
      res.json({ repos: await listRepositories() });
    } catch (err) {
      logger.error('Failed to list repos', { error: errorMessage(err) });
      res.status(500).json({ error: 'Failed to fetch repositories' });
    }
  });

  app.get('/api/github/user', async (_req: Request, res: Response) => {
    try {
      res.json(await getTokenInfo());
    } catch (err) {
      logger.error('Failed to get user info', { error: errorMessage(err) });
      res.status(500).json({ error: 'Failed to get user info — check GITHUB_TOKEN' });
    }
  });

  app.get('/api/github/webhooks/:owner/:repo', async (req: Request<{ owner: string; repo: string }>, res: Response) => {
    try {
      res.json({ hooks: await listWebhooks(req.params.owner, req.params.repo) });
    } catch (err) {
      logger.error('Failed to list webhooks', { error: errorMessage(err) });
      res.status(500).json({ error: 'Failed to list webhooks' });
    }
  });

  app.post('/api/github/webhooks/register', express.json(), async (req: Request, res: Response) => {
    const { owner, repo, webhookUrl } = req.body ?? {};
    if (!owner || !repo || !webhookUrl) {
      res.status(400).json({ error: 'Missing owner, repo, or webhookUrl' });
      return;
    }
    try {
      const hook = await registerWebhook(owner, repo, webhookUrl, env.GITHUB_WEBHOOK_SECRET ?? '');
      logger.info('Webhook registered', { owner, repo, hookId: hook.id });
      res.json({ success: true, hook });
    } catch (err) {
      const msg = errorMessage(err);
      if (msg.includes('Hook already exists')) {
        res.json({ success: true, alreadyExists: true });
      } else {
        logger.error('Failed to register webhook', { error: msg });
        res.status(500).json({ error: msg });
      }
    }
  });

  app.post('/api/github/issues/create', express.json(), async (req: Request, res: Response) => {
    const { owner, repo, title, body, labels } = req.body ?? {};
    if (!owner || !repo || !title) {
      res.status(400).json({ error: 'Missing required fields: owner, repo, title' });
      return;
    }
    try {
      const issue = await createIssue(owner, repo, title, body ?? '', labels ?? []);
      logger.info('Issue created', { owner, repo, issueNumber: issue.number });
      res.json({ success: true, issue });
    } catch (err) {
      const msg = errorMessage(err);
      logger.error('Failed to create issue', { error: msg });
      res.status(500).json({ error: msg });
    }
  });

  app.get('/api/config/smee', (_req: Request, res: Response) => {
    res.json({ smeeUrl: process.env.SMEE_URL ?? 'https://smee.io/KjZMoEJ5hUKZzttI' });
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
