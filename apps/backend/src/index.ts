import 'dotenv/config';
import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import crypto from 'crypto';
import { WebhookPayload, JobType } from 'shared';
import { EnvValidationError, loadEnv, type Env } from './config/env.js';
import { configureAI } from './ai.js';
import { initWebSocketServer } from './ws.js';
import { queueManager } from './queue.js';
import {
  listRepositories,
  listWebhooks,
  registerWebhook,
  getTokenInfo,
  createIssue,
} from './github.js';

// ──────────────────────────────────────────────
// App setup
// ──────────────────────────────────────────────

// Validate configuration before doing anything else: fail fast with every
// problem listed, instead of failing later on the first request that needs it.
let env: Env;
try {
  env = loadEnv(process.env);
} catch (err) {
  if (err instanceof EnvValidationError) {
    process.stderr.write(`${err.message}\n`);
    process.exit(1);
  }
  throw err;
}
configureAI({ apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL });

const app = express();
const PORT = env.PORT;
const WEBHOOK_SECRET = env.GITHUB_WEBHOOK_SECRET ?? '';

app.use(cors());

// ──────────────────────────────────────────────
// Structured logger (keeps logs parseable)
// ──────────────────────────────────────────────

function log(level: 'info' | 'warn' | 'error', msg: string, meta?: Record<string, unknown>) {
  const entry = { ts: new Date().toISOString(), level, msg, ...meta };
  // eslint-disable-next-line no-console
  console[level === 'error' ? 'error' : 'log'](JSON.stringify(entry));
}

// ──────────────────────────────────────────────
// Webhook signature verification
// ──────────────────────────────────────────────

function verifyGitHubSignature(payload: string, signature: string | undefined): boolean {
  if (!WEBHOOK_SECRET) {
    log('warn', 'GITHUB_WEBHOOK_SECRET not set — skipping signature check');
    return true; // Allow in dev when no secret configured
  }
  if (!signature) return false;

  const expected = 'sha256=' + crypto
    .createHmac('sha256', WEBHOOK_SECRET)
    .update(payload)
    .digest('hex');

  return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
}

// ──────────────────────────────────────────────
// Webhook event → job type mapping
// ──────────────────────────────────────────────

function resolveJobType(payload: WebhookPayload): JobType | null {
  const { action, issue, pull_request } = payload;

  // Issue assigned → Auto-PR Engineer
  if (issue && (action === 'assigned' || action === 'opened')) {
    return 'auto-pr';
  }

  // PR opened or updated → AI Code Reviewer
  if (pull_request && !pull_request.merged && (action === 'opened' || action === 'synchronize')) {
    return 'code-review';
  }

  // PR merged → Auto-Documenter
  if (pull_request && action === 'closed' && pull_request.merged) {
    return 'auto-document';
  }

  return null;
}

// ──────────────────────────────────────────────
// Routes
// ──────────────────────────────────────────────

/** Health check */
app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ status: 'ok', uptime: process.uptime() });
});

/**
 * GitHub webhook intake (real webhooks).
 * Uses express.raw() to get the raw body for HMAC verification,
 * then parses JSON manually.
 */
app.post(
  '/api/webhooks/github',
  express.raw({ type: 'application/json' }),
  (req: Request, res: Response) => {
    const rawBody = (req.body as Buffer).toString('utf8');
    const signature = req.headers['x-hub-signature-256'] as string | undefined;
    const event = req.headers['x-github-event'] as string | undefined;

    // Verify HMAC signature
    if (!verifyGitHubSignature(rawBody, signature)) {
      log('warn', 'Webhook signature verification failed');
      res.status(401).json({ error: 'Invalid signature' });
      return;
    }

    let payload: WebhookPayload;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      log('warn', 'Malformed JSON in webhook body');
      res.status(400).json({ error: 'Invalid JSON' });
      return;
    }

    // Handle GitHub's ping event (sent when webhook is first registered)
    if (event === 'ping') {
      log('info', 'GitHub webhook ping received — tunnel is connected! 🎉');
      res.status(200).json({ received: true, pong: true });
      return;
    }

    // Validate minimal shape for all other events
    if (!payload?.action || !payload?.repository?.full_name) {
      log('warn', 'Malformed webhook payload received', { event });
      res.status(400).json({ error: 'Invalid payload' });
      return;
    }

    // Instantly acknowledge — never block on agent work
    res.status(200).json({ received: true });

    log('info', 'Received GitHub webhook', {
      event,
      action: payload.action,
      repo: payload.repository.full_name,
    });

    // Route to job type
    const jobType = resolveJobType(payload);
    if (!jobType) {
      log('info', 'Webhook event ignored (no matching job type)', { action: payload.action });
      return;
    }

    log('info', 'Enqueueing job', { jobType, repo: payload.repository.full_name });
    queueManager.enqueue(payload, jobType);
  },
);

/**
 * Mock webhook trigger (for local testing without GitHub).
 * Accepts optional { owner, repo, default_branch } in the request body
 * to target any repository dynamically from the frontend.
 */
app.post('/api/mock/github', express.json(), (req: Request, res: Response) => {
  const { owner, repo, default_branch } = req.body ?? {};
  const fullName = owner && repo ? `${owner}/${repo}` : 'KeshabKayal/devhive1';
  const branch = default_branch ?? 'main';

  const payload: WebhookPayload = {
    action: 'opened',
    repository: {
      name: repo ?? 'devhive',
      full_name: fullName,
      clone_url: `https://github.com/${fullName}.git`,
      default_branch: branch,
    },
    sender: {
      login: 'mock-user',
      id: 12345,
    },
    issue: {
      number: 42,
      title: 'Mock Issue for Auto-PR',
      body: 'Please implement a mock issue.',
      labels: [],
      assignees: [{ login: 'mock-user', id: 12345 }],
    },
  };

  log('info', 'Received mock webhook trigger', { repo: fullName });

  const jobType = resolveJobType(payload);
  if (jobType) {
    queueManager.enqueue(payload, jobType);
    res.status(200).json({ status: 'enqueued', jobType });
  } else {
    res.status(400).json({ error: 'Could not resolve job type for mock payload' });
  }
});

// ──────────────────────────────────────────────
// GitHub Management APIs
// ──────────────────────────────────────────────

/** List all repositories accessible by the configured GITHUB_TOKEN */
app.get('/api/github/repos', async (_req: Request, res: Response) => {
  try {
    const repos = await listRepositories();
    res.json({ repos });
  } catch (err) {
    log('error', 'Failed to list repos', { error: err instanceof Error ? err.message : 'unknown' });
    res.status(500).json({ error: 'Failed to fetch repositories' });
  }
});

/** Get authenticated user info (validates the token) */
app.get('/api/github/user', async (_req: Request, res: Response) => {
  try {
    const user = await getTokenInfo();
    res.json(user);
  } catch (err) {
    log('error', 'Failed to get user info', { error: err instanceof Error ? err.message : 'unknown' });
    res.status(500).json({ error: 'Failed to get user info — check GITHUB_TOKEN' });
  }
});

/** List webhooks on a specific repo */
app.get('/api/github/webhooks/:owner/:repo', async (req: Request<{ owner: string; repo: string }>, res: Response) => {
  try {
    const hooks = await listWebhooks(req.params.owner, req.params.repo);
    res.json({ hooks });
  } catch (err) {
    log('error', 'Failed to list webhooks', { error: err instanceof Error ? err.message : 'unknown' });
    res.status(500).json({ error: 'Failed to list webhooks' });
  }
});

/** Register a webhook on a repo */
app.post('/api/github/webhooks/register', express.json(), async (req: Request, res: Response) => {
  const { owner, repo, webhookUrl } = req.body ?? {};
  if (!owner || !repo || !webhookUrl) {
    res.status(400).json({ error: 'Missing owner, repo, or webhookUrl' });
    return;
  }
  try {
    const hook = await registerWebhook(owner, repo, webhookUrl, WEBHOOK_SECRET);
    log('info', 'Webhook registered', { owner, repo, hookId: hook.id });
    res.json({ success: true, hook });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'unknown';
    if (msg.includes('Hook already exists')) {
      res.json({ success: true, alreadyExists: true });
    } else {
      log('error', 'Failed to register webhook', { error: msg });
      res.status(500).json({ error: msg });
    }
  }
});

/** Create a new issue on a GitHub repository */
app.post('/api/github/issues/create', express.json(), async (req: Request, res: Response) => {
  const { owner, repo, title, body, labels } = req.body ?? {};
  if (!owner || !repo || !title) {
    res.status(400).json({ error: 'Missing required fields: owner, repo, title' });
    return;
  }
  try {
    const issue = await createIssue(owner, repo, title, body ?? '', labels ?? []);
    log('info', 'Issue created', { owner, repo, issueNumber: issue.number });
    res.json({ success: true, issue });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'unknown';
    log('error', 'Failed to create issue', { error: msg });
    res.status(500).json({ error: msg });
  }
});

/** Return the configured Smee URL (read from env or package.json script) */
app.get('/api/config/smee', (_req: Request, res: Response) => {
  const smeeUrl = process.env.SMEE_URL ?? 'https://smee.io/KjZMoEJ5hUKZzttI';
  res.json({ smeeUrl });
});

// ──────────────────────────────────────────────
// Global error handler
// ──────────────────────────────────────────────

app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  log('error', 'Unhandled server error', { error: err.message, stack: err.stack });
  res.status(500).json({ error: 'Internal server error' });
});

// ──────────────────────────────────────────────
// Server start + graceful shutdown
// ──────────────────────────────────────────────

const server = app.listen(PORT, () => {
  log('info', `Backend server listening on port ${PORT}`);
});

initWebSocketServer(server);

function shutdown(signal: string) {
  log('info', `Received ${signal}, shutting down gracefully…`);
  server.close(() => process.exit(0));
  // Force-kill after 5 s if connections linger
  setTimeout(() => process.exit(1), 5000);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
