import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { silentLogger } from '../src/logger.js';
import { signGitHubPayload } from '../src/http/signature.js';
import type { WebhookHandler } from '../src/http/webhooks.js';
import { TEST_SECRET, testEnv } from './helpers.js';

const issuePayload = {
  action: 'opened',
  repository: { name: 'sandbox', full_name: 'octo/sandbox', clone_url: '', default_branch: 'main' },
  sender: { login: 'octocat', id: 1 },
  issue: { number: 7, title: 'Add a helper', body: 'Please', labels: [{ name: 'devhive' }], assignees: [] },
};

function makeApp(handler?: WebhookHandler, envOverrides = {}) {
  const handle = vi.fn<WebhookHandler>(handler ?? (async () => ({ status: 'enqueued', jobId: 'job-1', jobType: 'auto-pr' })));
  const app = createApp({ env: testEnv(envOverrides), logger: silentLogger, handleWebhook: handle });
  return { app, handle };
}

function send(app: ReturnType<typeof makeApp>['app'], body: string, headers: Record<string, string>) {
  let req = request(app).post('/api/webhooks/github').set('Content-Type', 'application/json');
  for (const [k, v] of Object.entries(headers)) req = req.set(k, v);
  return req.send(body);
}

const signedHeaders = (body: string, extra: Record<string, string> = {}) => ({
  'X-GitHub-Event': 'issues',
  'X-GitHub-Delivery': '72d3162e-cc78-11e3-81ab-4c9367dc0958',
  'X-Hub-Signature-256': signGitHubPayload(body, TEST_SECRET),
  ...extra,
});

describe('POST /api/webhooks/github', () => {
  it('accepts a correctly signed delivery and passes the delivery id to the handler', async () => {
    const { app, handle } = makeApp();
    const body = JSON.stringify(issuePayload);
    const res = await send(app, body, signedHeaders(body));
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ status: 'enqueued', jobId: 'job-1' });
    expect(handle).toHaveBeenCalledWith(
      expect.objectContaining({ deliveryId: '72d3162e-cc78-11e3-81ab-4c9367dc0958', event: 'issues' }),
    );
  });

  it('verifies the raw bytes, not re-serialized JSON', async () => {
    const { app } = makeApp();
    const body = JSON.stringify(issuePayload, null, 2); // whitespace GitHub might send
    const res = await send(app, body, signedHeaders(body));
    expect(res.status).toBe(202);
  });

  it('returns 401 for a bad signature and never calls the handler', async () => {
    const { app, handle } = makeApp();
    const body = JSON.stringify(issuePayload);
    const res = await send(app, body, signedHeaders(body, { 'X-Hub-Signature-256': signGitHubPayload(body, 'wrong-secret-value') }));
    expect(res.status).toBe(401);
    expect(handle).not.toHaveBeenCalled();
  });

  it('returns 401 (not 500) for a signature of the wrong length', async () => {
    const { app } = makeApp();
    const body = JSON.stringify(issuePayload);
    const res = await send(app, body, signedHeaders(body, { 'X-Hub-Signature-256': 'sha256=deadbeef' }));
    expect(res.status).toBe(401);
  });

  it('returns 401 when the signature header is missing', async () => {
    const { app } = makeApp();
    const body = JSON.stringify(issuePayload);
    const headers: Record<string, string> = signedHeaders(body);
    delete headers['X-Hub-Signature-256'];
    const res = await send(app, body, headers);
    expect(res.status).toBe(401);
  });

  it('never skips verification outside development, even if asked to by a missing secret', async () => {
    // NODE_ENV=test without a secret is refused by env validation, so the only
    // configuration that skips verification is development without a secret.
    expect(() => testEnv({ GITHUB_WEBHOOK_SECRET: undefined })).toThrow(/GITHUB_WEBHOOK_SECRET/);
  });

  it('accepts unsigned webhooks only in development without a secret', async () => {
    const { app } = makeApp(undefined, {
      NODE_ENV: 'development',
      GITHUB_WEBHOOK_SECRET: undefined,
    });
    const body = JSON.stringify(issuePayload);
    const res = await send(app, body, { 'X-GitHub-Event': 'issues', 'X-GitHub-Delivery': '72d3162e-cc78-11e3-81ab-4c9367dc0958' });
    expect(res.status).toBe(202);
  });

  it('accepts payloads larger than the 100kb express default (up to 5mb)', async () => {
    const { app } = makeApp();
    const big = { ...issuePayload, issue: { ...issuePayload.issue, body: 'x'.repeat(1_000_000) } };
    const body = JSON.stringify(big);
    const res = await send(app, body, signedHeaders(body));
    expect(res.status).toBe(202);
  });

  it('returns 413 above 5mb', async () => {
    const { app } = makeApp();
    const body = JSON.stringify({ ...issuePayload, pad: 'x'.repeat(5 * 1024 * 1024 + 10) });
    const res = await send(app, body, signedHeaders(body));
    expect(res.status).toBe(413);
  });

  it('answers ping events', async () => {
    const { app, handle } = makeApp();
    const body = JSON.stringify({ zen: 'Keep it logically awesome.', hook_id: 1 });
    const res = await send(app, body, signedHeaders(body, { 'X-GitHub-Event': 'ping' }));
    expect(res.status).toBe(200);
    expect(res.body.pong).toBe(true);
    expect(handle).not.toHaveBeenCalled();
  });

  it('rejects malformed JSON with 400', async () => {
    const { app } = makeApp();
    const body = '{not json';
    const res = await send(app, body, signedHeaders(body));
    expect(res.status).toBe(400);
  });

  it('requires an X-GitHub-Delivery id', async () => {
    const { app, handle } = makeApp();
    const body = JSON.stringify(issuePayload);
    const res = await send(app, body, signedHeaders(body, { 'X-GitHub-Delivery': '' }));
    expect(res.status).toBe(400);
    expect(handle).not.toHaveBeenCalled();
  });

  it('reports duplicates with 200 so GitHub does not mark them failed', async () => {
    const { app } = makeApp(async () => ({ status: 'duplicate', reason: 'delivery already processed' }));
    const body = JSON.stringify(issuePayload);
    const res = await send(app, body, signedHeaders(body));
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('duplicate');
  });

  it('returns 503 when the queue rejects the job, so the delivery can be redelivered', async () => {
    const { app } = makeApp(async () => ({ status: 'rejected', reason: 'queue full' }));
    const body = JSON.stringify(issuePayload);
    const res = await send(app, body, signedHeaders(body));
    expect(res.status).toBe(503);
  });

  it('returns 500 when persisting the delivery fails', async () => {
    const { app } = makeApp(async () => {
      throw new Error('db down');
    });
    const body = JSON.stringify(issuePayload);
    const res = await send(app, body, signedHeaders(body));
    expect(res.status).toBe(500);
  });
});
