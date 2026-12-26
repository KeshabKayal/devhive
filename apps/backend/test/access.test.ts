import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import type { JobSummary, RunRecording } from 'shared';
import { createApp, type AppDeps, type GitHubAdminApi } from '../src/app.js';
import type { WorkerStatus } from '../src/jobs/worker.js';
import { silentLogger } from '../src/logger.js';
import { TEST_ADMIN_TOKEN, testEnv } from './helpers.js';

const job = (repo: string, extra: Partial<JobSummary> = {}): JobSummary => ({
  id: 'job-1',
  type: 'auto-pr',
  source: 'webhook',
  repo,
  targetNumber: 7,
  status: 'failed',
  attempts: 1,
  error: 'GitHub said: secret-repo not found',
  resultUrl: `https://github.com/${repo}/pull/7`,
  createdAt: new Date().toISOString(),
  startedAt: null,
  finishedAt: null,
  durationMs: null,
  metrics: { model: null, promptTokens: null, completionTokens: null, totalTokens: null, costUsd: null, llmLatencyMs: null },
  ...extra,
});

function fakeGitHub(): GitHubAdminApi {
  return {
    getTokenInfo: vi.fn(async () => ({ login: 'octocat', name: null, avatar_url: '' })),
    listRepositories: vi.fn(async () => [{ full_name: 'octo/sandbox', name: 'sandbox', owner: 'octo', default_branch: 'main', private: false }]),
    listWebhooks: vi.fn(async () => [{ id: 1, url: 'https://api.devhive.test/api/webhooks/github', active: true, events: ['issues'] }]),
    registerWebhook: vi.fn(async () => ({ id: 2, url: 'https://api.devhive.test/api/webhooks/github' })),
    createIssue: vi.fn(async () => ({ number: 9, url: 'https://github.com/octo/sandbox/issues/9' })),
  };
}

function makeApp(overrides: Partial<AppDeps> = {}, envOverrides: Record<string, string | undefined> = {}) {
  const github = fakeGitHub();
  const runDemo = vi.fn<NonNullable<AppDeps['runDemo']>>(async () => ({ status: 'enqueued', jobId: 'demo-1' }));
  const app = createApp({
    env: testEnv({ PUBLIC_API_URL: 'https://api.devhive.test', ...envOverrides }),
    logger: silentLogger,
    handleWebhook: async () => ({ status: 'ignored', reason: 'test' }),
    listJobs: async () => [job('octo/sandbox'), job('octo/private-thing')],
    runDemo,
    github,
    ...overrides,
  });
  return { app, github, runDemo };
}

const ADMIN_ROUTES: Array<['get' | 'post', string]> = [
  ['get', '/api/admin/session'],
  ['get', '/api/github/user'],
  ['get', '/api/github/repos'],
  ['get', '/api/github/webhooks/octo/sandbox'],
  ['post', '/api/github/webhooks/register'],
  ['post', '/api/github/issues/create'],
];

describe('admin routes', () => {
  it.each(ADMIN_ROUTES)('%s %s requires the admin token', async (method, path) => {
    const { app, github } = makeApp();
    const res = await request(app)[method](path).send({ owner: 'octo', repo: 'sandbox', title: 't' });
    expect(res.status).toBe(401);
    expect(github.createIssue).not.toHaveBeenCalled();
    expect(github.registerWebhook).not.toHaveBeenCalled();
  });

  it('rejects a wrong token', async () => {
    const { app } = makeApp();
    const res = await request(app).get('/api/github/repos').set('X-Admin-Token', `${TEST_ADMIN_TOKEN}x`);
    expect(res.status).toBe(401);
  });

  it('accepts X-Admin-Token and Authorization: Bearer', async () => {
    const { app } = makeApp();
    expect((await request(app).get('/api/github/repos').set('X-Admin-Token', TEST_ADMIN_TOKEN)).status).toBe(200);
    expect((await request(app).get('/api/admin/session').set('Authorization', `Bearer ${TEST_ADMIN_TOKEN}`)).body).toEqual({ admin: true });
  });

  it('fails closed (503) when ADMIN_TOKEN is not configured', async () => {
    const { app } = makeApp({}, { NODE_ENV: 'development', ADMIN_TOKEN: undefined });
    const res = await request(app).get('/api/github/repos').set('X-Admin-Token', 'anything-at-all-here-123456');
    expect(res.status).toBe(503);
  });

  it('registers the webhook at the server-side URL, ignoring any client-supplied URL', async () => {
    const { app, github } = makeApp();
    const res = await request(app)
      .post('/api/github/webhooks/register')
      .set('X-Admin-Token', TEST_ADMIN_TOKEN)
      .send({ owner: 'octo', repo: 'sandbox', webhookUrl: 'https://evil.example/hook' });
    expect(res.status).toBe(200);
    expect(github.registerWebhook).toHaveBeenCalledWith('octo', 'sandbox', 'https://api.devhive.test/api/webhooks/github', expect.any(String));
  });

  it('validates issue input', async () => {
    const { app, github } = makeApp();
    const res = await request(app)
      .post('/api/github/issues/create')
      .set('X-Admin-Token', TEST_ADMIN_TOKEN)
      .send({ owner: 'octo', repo: '../etc', title: '' });
    expect(res.status).toBe(400);
    expect(github.createIssue).not.toHaveBeenCalled();
  });

  it('does not leak raw GitHub error messages', async () => {
    const { app, github } = makeApp();
    vi.mocked(github.listRepositories).mockRejectedValueOnce(Object.assign(new Error('Bad credentials ghp_secret'), { status: 401 }));
    const res = await request(app).get('/api/github/repos').set('X-Admin-Token', TEST_ADMIN_TOKEN);
    expect(res.status).toBe(502);
    expect(JSON.stringify(res.body)).not.toContain('ghp_');
  });
});

describe('CORS', () => {
  it('allows the configured dashboard origin', async () => {
    const { app } = makeApp();
    const res = await request(app).get('/api/config').set('Origin', 'https://devhive.example.com');
    expect(res.headers['access-control-allow-origin']).toBe('https://devhive.example.com');
  });

  it('does not allow other origins', async () => {
    const { app } = makeApp();
    const res = await request(app).get('/api/config').set('Origin', 'https://evil.example');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('allows the admin header in preflight', async () => {
    const { app } = makeApp();
    const res = await request(app)
      .options('/api/github/repos')
      .set('Origin', 'https://devhive.example.com')
      .set('Access-Control-Request-Method', 'GET')
      .set('Access-Control-Request-Headers', 'x-admin-token');
    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-headers']).toMatch(/X-Admin-Token/i);
  });
});

describe('public job feed', () => {
  it('shows demo-repo jobs in full but hides details of other repositories', async () => {
    const { app } = makeApp();
    const res = await request(app).get('/api/jobs');
    expect(res.status).toBe(200);
    const [demo, other] = res.body.jobs as JobSummary[];
    expect(demo).toMatchObject({ repo: 'octo/sandbox', resultUrl: 'https://github.com/octo/sandbox/pull/7' });
    expect(other).toMatchObject({ repo: null, targetNumber: null, resultUrl: null, error: 'failed (details hidden)' });
    expect(JSON.stringify(res.body)).not.toContain('private-thing');
  });

  it('shows everything to an admin', async () => {
    const { app } = makeApp();
    const res = await request(app).get('/api/jobs').set('X-Admin-Token', TEST_ADMIN_TOKEN);
    expect(res.body.jobs[1].repo).toBe('octo/private-thing');
  });
});

describe('POST /api/demo/run', () => {
  it('enqueues a demo job', async () => {
    const { app, runDemo } = makeApp();
    const res = await request(app).post('/api/demo/run');
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ status: 'enqueued', jobId: 'demo-1', repo: 'octo/sandbox' });
    expect(runDemo).toHaveBeenCalledWith(expect.stringMatching(/^[0-9a-f]{32}$/), { bypassLimits: false });
  });

  it('returns 429 with Retry-After when limited', async () => {
    const { app } = makeApp({ runDemo: async () => ({ status: 'limited', reason: 'Demo limit reached', retryAfterSeconds: 1200 }) });
    const res = await request(app).post('/api/demo/run');
    expect(res.status).toBe(429);
    expect(res.headers['retry-after']).toBe('1200');
  });

  it('returns 503 with the reset time when the daily AI quota is used up', async () => {
    const reason = "Today's free AI limit is used up. Demos work again after 2026-12-27T08:00:00.000Z.";
    const { app } = makeApp({ runDemo: async () => ({ status: 'quota', reason, retryAfterSeconds: 3600 }) });
    const res = await request(app).post('/api/demo/run');
    expect(res.status).toBe(503);
    expect(res.headers['retry-after']).toBe('3600');
    expect(res.body).toEqual({ error: reason, retryAfterSeconds: 3600 });
  });

  it('lets an admin bypass the demo limits', async () => {
    const { app, runDemo } = makeApp();
    await request(app).post('/api/demo/run').set('X-Admin-Token', TEST_ADMIN_TOKEN);
    expect(runDemo).toHaveBeenCalledWith(expect.any(String), { bypassLimits: true });
  });

  it('is unavailable when DEMO_REPO is not set', async () => {
    const { app } = makeApp({}, { DEMO_REPO: undefined });
    expect((await request(app).post('/api/demo/run')).status).toBe(404);
    expect((await request(app).get('/api/config')).body.demo.enabled).toBe(false);
  });

  it('treats ip:port X-Forwarded-For values (Azure) as one client for the demo quota', async () => {
    const { app, runDemo } = makeApp();
    await request(app).post('/api/demo/run').set('X-Forwarded-For', '203.0.113.7:50001');
    await request(app).post('/api/demo/run').set('X-Forwarded-For', '203.0.113.7:50002');
    await request(app).post('/api/demo/run').set('X-Forwarded-For', '198.51.100.9:50003');
    const [a, b, c] = runDemo.mock.calls.map(([ipHash]) => ipHash);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  it('rate-limits a client whose source port changes on every connection', async () => {
    const { app, runDemo } = makeApp();
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) {
      statuses.push((await request(app).post('/api/demo/run').set('X-Forwarded-For', `203.0.113.7:${50000 + i}`)).status);
    }
    expect(statuses.filter((s) => s === 429).length).toBeGreaterThan(0);
    expect(runDemo.mock.calls.length).toBeLessThanOrEqual(5);
  });

  it('throttles bursts from one client before touching the database', async () => {
    const { app, runDemo } = makeApp();
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) statuses.push((await request(app).post('/api/demo/run')).status);
    expect(statuses.filter((s) => s === 429).length).toBeGreaterThan(0);
    expect(runDemo.mock.calls.length).toBeLessThanOrEqual(5);
  });
});

describe('GET /api/config: daily AI quota', () => {
  const unavailableUntil = async (quotaResetAt: AppDeps['quotaResetAt']) => {
    const res = await request(makeApp({ quotaResetAt }).app).get('/api/config');
    expect(res.status).toBe(200);
    return res.body.demo.unavailableUntil;
  };

  it('says when a used-up quota resets, and null while there is quota', async () => {
    expect(await unavailableUntil(async () => new Date('2026-12-27T08:00:00Z'))).toBe('2026-12-27T08:00:00.000Z');
    expect(await unavailableUntil(async () => null)).toBeNull();
  });

  it('still answers when the database fails or hangs', async () => {
    expect(await unavailableUntil(async () => { throw new Error('db down'); })).toBeNull();
    expect(await unavailableUntil(() => new Promise(() => {}))).toBeNull();
  }, 10_000);
});

describe('GET /api/demo/recording', () => {
  const recording: RunRecording = {
    recordedAt: '2026-12-20T10:00:00.000Z',
    jobs: [job('octo/sandbox', { source: 'demo', status: 'succeeded', error: null })],
    logs: [{ jobId: 'job-1', at: '2026-12-20T10:00:01.000Z', message: '[auto-pr] Agent initialized (attempt 1).' }],
  };

  it('returns the saved run without starting a job or calling GitHub', async () => {
    const { app, github, runDemo } = makeApp({ getRecording: async () => recording });
    const res = await request(app).get('/api/demo/recording');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ recording });
    expect(runDemo).not.toHaveBeenCalled();
    for (const call of Object.values(github)) expect(call).not.toHaveBeenCalled();
  });

  it('returns null when nothing is saved or there is no demo repo', async () => {
    const none = makeApp({ getRecording: async () => null });
    expect((await request(none.app).get('/api/demo/recording')).body).toEqual({ recording: null });
    const off = makeApp({ getRecording: async () => recording }, { DEMO_REPO: undefined });
    expect((await request(off.app).get('/api/demo/recording')).body).toEqual({ recording: null });
  });

  it('hides database errors', async () => {
    const { app } = makeApp({ getRecording: async () => { throw new Error('connect ECONNREFUSED 10.0.0.1'); } });
    const res = await request(app).get('/api/demo/recording');
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('10.0.0.1');
  });
});

describe('health and readiness', () => {
  const status = (state: WorkerStatus['state']): WorkerStatus => ({ state, waitingJobs: 2, oldestWaitingSeconds: 70, restarts: 1 });

  it.each([['idle', 200], ['busy', 200], ['stalled', 503], ['stopped', 503]] as const)(
    'ready reports a worker that is %s with %i',
    async (state, code) => {
      const { app } = makeApp({ workerStatus: async () => status(state) });
      const res = await request(app).get('/api/ready');
      expect(res.status).toBe(code);
      expect(res.body).toEqual({ status: code === 200 ? 'ready' : 'unavailable', database: 'ok', worker: status(state) });
      // Liveness never depends on the worker: failing it would make the platform restart in a loop.
      expect((await request(app).get('/api/health')).status).toBe(200);
    },
  );

  it('ready reports an unreachable database without leaking the error', async () => {
    const { app } = makeApp({ workerStatus: async () => { throw new Error('connect ECONNREFUSED 10.0.0.1'); } });
    const res = await request(app).get('/api/ready');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: 'unavailable', database: 'unreachable', worker: { state: 'unknown' } });
  });

  it('ready answers even when the database never does, and health still passes', async () => {
    const { app } = makeApp({ workerStatus: () => new Promise(() => {}) });
    const [ready, health] = await Promise.all([request(app).get('/api/ready'), request(app).get('/api/health')]);
    expect(ready.status).toBe(503);
    expect(health.status).toBe(200);
  }, 10_000);
});

describe('misc', () => {
  it('returns 404 JSON for unknown API routes', async () => {
    const { app } = makeApp();
    expect((await request(app).get('/api/nope')).status).toBe(404);
  });

  it('no longer exposes the smee config endpoint', async () => {
    const { app } = makeApp();
    expect((await request(app).get('/api/config/smee')).status).toBe(404);
  });

  it('sets basic security headers', async () => {
    const { app } = makeApp();
    const res = await request(app).get('/api/health');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});
