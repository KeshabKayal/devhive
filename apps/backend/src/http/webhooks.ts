import express, { Router, type Request, type Response } from 'express';
import type { JobType, WebhookPayload } from 'shared';
import type { Logger } from '../logger.js';
import { errorMessage } from '../logger.js';
import { verifyGitHubSignature } from './signature.js';

export interface IncomingWebhook {
  /** X-GitHub-Delivery: unique per delivery, reused by GitHub on manual redelivery. */
  deliveryId: string;
  /** X-GitHub-Event, e.g. "issues" or "pull_request". */
  event: string;
  payload: WebhookPayload;
}

export type WebhookOutcome =
  | { status: 'enqueued'; jobId: string; jobType: JobType }
  | { status: 'duplicate'; reason: string }
  | { status: 'ignored'; reason: string }
  | { status: 'rejected'; reason: string };

export type WebhookHandler = (hook: IncomingWebhook) => Promise<WebhookOutcome>;

export interface WebhookRouterOptions {
  secret: string | undefined;
  /** Only true in development with no secret configured. */
  allowUnsigned: boolean;
  logger: Logger;
  handle: WebhookHandler;
  /** Max raw body size. GitHub caps payloads at 25 MB; 5 MB covers large PR events. */
  bodyLimit?: string;
}

const DELIVERY_ID_RE = /^[A-Za-z0-9-]{8,100}$/;

export function createWebhookRouter(opts: WebhookRouterOptions): Router {
  const router = Router();
  let warnedUnsigned = false;

  router.post(
    '/api/webhooks/github',
    // Always capture the raw bytes: the HMAC must be computed over exactly what GitHub sent.
    express.raw({ type: () => true, limit: opts.bodyLimit ?? '5mb' }),
    async (req: Request, res: Response) => {
      const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const signature = req.get('x-hub-signature-256');
      const event = req.get('x-github-event');
      const deliveryId = req.get('x-github-delivery');

      if (opts.allowUnsigned) {
        if (!warnedUnsigned) {
          opts.logger.warn('GITHUB_WEBHOOK_SECRET not set: accepting unsigned webhooks (development only)');
          warnedUnsigned = true;
        }
      } else if (!verifyGitHubSignature(rawBody, signature, opts.secret ?? '')) {
        opts.logger.warn('Webhook signature verification failed', { deliveryId, event });
        res.status(401).json({ error: 'Invalid signature' });
        return;
      }

      if (!event) {
        res.status(400).json({ error: 'Missing X-GitHub-Event header' });
        return;
      }

      let payload: WebhookPayload;
      try {
        payload = JSON.parse(rawBody.toString('utf8')) as WebhookPayload;
      } catch {
        opts.logger.warn('Malformed JSON in webhook body', { deliveryId, event });
        res.status(400).json({ error: 'Invalid JSON (configure the webhook with content type application/json)' });
        return;
      }

      if (event === 'ping') {
        opts.logger.info('GitHub webhook ping received', { deliveryId });
        res.status(200).json({ received: true, pong: true });
        return;
      }

      if (!deliveryId || !DELIVERY_ID_RE.test(deliveryId)) {
        res.status(400).json({ error: 'Missing or invalid X-GitHub-Delivery header' });
        return;
      }

      if (!payload?.action || !payload?.repository?.full_name) {
        opts.logger.info('Webhook without action/repository ignored', { deliveryId, event });
        res.status(200).json({ received: true, status: 'ignored' });
        return;
      }

      // Persist/enqueue before acknowledging: if this fails GitHub records a
      // failed delivery that can be redelivered, instead of silently losing it.
      try {
        const outcome = await opts.handle({ deliveryId, event, payload });
        opts.logger.info('Webhook processed', {
          deliveryId,
          event,
          action: payload.action,
          repo: payload.repository.full_name,
          outcome: outcome.status,
          ...(outcome.status === 'enqueued' ? { jobId: outcome.jobId, jobType: outcome.jobType } : { reason: outcome.reason }),
        });
        if (outcome.status === 'enqueued') {
          res.status(202).json({ received: true, status: 'enqueued', jobId: outcome.jobId, jobType: outcome.jobType });
        } else if (outcome.status === 'rejected') {
          res.status(503).json({ received: false, status: 'rejected', reason: outcome.reason });
        } else {
          res.status(200).json({ received: true, status: outcome.status, reason: outcome.reason });
        }
      } catch (err) {
        opts.logger.error('Failed to process webhook', { deliveryId, event, error: errorMessage(err) });
        res.status(500).json({ error: 'Failed to process webhook' });
      }
    },
  );

  return router;
}
