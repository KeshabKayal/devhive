import 'dotenv/config';
import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import crypto from 'crypto';
import { WebhookPayload, JobType } from 'shared';
import { initWebSocketServer } from './ws';
import { queueManager } from './queue';

// ──────────────────────────────────────────────
// App setup
// ──────────────────────────────────────────────

const app = express();
const PORT = process.env.PORT ?? 3001;
const WEBHOOK_SECRET = process.env.GITHUB_WEBHOOK_SECRET ?? '';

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
 * Uses express.json() parsed body (default middleware won't be
 * applied to this route since we use express.raw on the real webhook).
 */
app.post('/api/mock/github', express.json(), (_req: Request, res: Response) => {
  const payload: WebhookPayload = {
    action: 'opened',
    repository: {
      name: 'schema_swarm',
      full_name: 'KeshabKayal/schema_swarm1',
      clone_url: 'https://github.com/KeshabKayal/schema_swarm1.git',
      default_branch: 'main',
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

  log('info', 'Received mock webhook trigger');

  const jobType = resolveJobType(payload);
  if (jobType) {
    queueManager.enqueue(payload, jobType);
    res.status(200).json({ status: 'enqueued', jobType });
  } else {
    res.status(400).json({ error: 'Could not resolve job type for mock payload' });
  }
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
