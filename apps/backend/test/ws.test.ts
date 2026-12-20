import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import type { JobSummary, WsMessage } from 'shared';
import { broadcast, closeWebSocketServer, initWebSocketServer, originAllowed } from '../src/ws.js';

const ORIGIN = 'https://devhive.example.com';
const TOKEN = 'ws-admin-token-0123456789abcdef';

let server: http.Server;
let url: string;

function start(allowMissingOrigin = false) {
  server = http.createServer();
  initWebSocketServer(server, {
    origins: [ORIGIN],
    allowMissingOrigin,
    adminToken: TOKEN,
    demoRepo: 'octo/sandbox',
    heartbeatMs: 60_000,
  });
  return new Promise<void>((resolve) =>
    server.listen(0, '127.0.0.1', () => {
      url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
      resolve();
    }),
  );
}

/** Connect and collect messages; resolves once the server's hello arrives. */
function connect(origin: string | null = ORIGIN) {
  const messages: WsMessage[] = [];
  const ws = new WebSocket(url, origin ? { headers: { Origin: origin } } : {});
  const ready = new Promise<void>((resolve, reject) => {
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as WsMessage;
      messages.push(msg);
      if (msg.type === 'hello') resolve();
    });
    ws.on('unexpected-response', (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
    ws.on('error', reject);
  });
  return { ws, messages, ready };
}

async function auth(client: ReturnType<typeof connect>, token: string) {
  client.ws.send(JSON.stringify({ type: 'auth', token }));
  await waitFor(() => client.messages.some((m) => m.type === 'auth:result'));
}

const settle = () => new Promise((r) => setTimeout(r, 100));
async function waitFor(cond: () => boolean, ms = 2_000) {
  const t = Date.now();
  while (!cond()) {
    if (Date.now() - t > ms) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 10));
  }
}

const job = (repo: string): JobSummary => ({
  id: 'j1',
  type: 'code-review',
  source: 'webhook',
  repo,
  targetNumber: 3,
  status: 'succeeded',
  attempts: 1,
  error: null,
  resultUrl: `https://github.com/${repo}/pull/3#review`,
  createdAt: new Date().toISOString(),
  startedAt: null,
  finishedAt: null,
  durationMs: 1000,
  metrics: { model: null, promptTokens: null, completionTokens: null, totalTokens: null, costUsd: null, llmLatencyMs: null },
});

describe('WebSocket origin check', () => {
  afterEach(async () => {
    await closeWebSocketServer();
    server.close();
  });

  it('accepts the dashboard origin', async () => {
    await start();
    const c = connect();
    await c.ready;
    expect(c.messages[0]).toEqual({ type: 'hello', data: { admin: false, demoRepo: 'octo/sandbox' } });
    c.ws.close();
  });

  it('refuses other origins with 403', async () => {
    await start();
    await expect(connect('https://evil.example').ready).rejects.toThrow('HTTP 403');
  });

  it('refuses connections without an Origin outside development', async () => {
    await start(false);
    await expect(connect(null).ready).rejects.toThrow('HTTP 403');
  });

  it('origin matching ignores a trailing slash only', () => {
    const opts = { origins: [ORIGIN], allowMissingOrigin: false };
    expect(originAllowed(`${ORIGIN}/`, opts)).toBe(true);
    expect(originAllowed(`${ORIGIN}.evil.example`, opts)).toBe(false);
    expect(originAllowed('http://devhive.example.com', opts)).toBe(false);
  });
});

describe('WebSocket redaction', () => {
  beforeEach(async () => {
    await start();
  });
  afterEach(async () => {
    await closeWebSocketServer();
    server.close();
  });

  it('streams full detail for the demo repo to everyone', async () => {
    const pub = connect();
    await pub.ready;
    broadcast({ type: 'log', data: '[code-review] diff --git a/src/x.ts', jobId: 'j1' }, { repo: 'octo/sandbox' });
    broadcast({ type: 'job:update', data: job('octo/sandbox') }, { repo: 'octo/sandbox' });
    await waitFor(() => pub.messages.length >= 3);
    expect(pub.messages[1]).toMatchObject({ type: 'log', data: '[code-review] diff --git a/src/x.ts' });
    expect(pub.messages[2]).toMatchObject({ type: 'job:update', data: { repo: 'octo/sandbox' } });
    pub.ws.close();
  });

  it('never sends raw diffs or model output from other repos to public viewers', async () => {
    const pub = connect();
    await pub.ready;
    broadcast({ type: 'log', data: '[code-review] +const SECRET_SAUCE = 42;', jobId: 'j1' }, { repo: 'octo/private' });
    broadcast(
      { type: 'agent:status', data: { agentId: 'a', jobId: 'j1', status: 'ERROR', message: 'octo/private: 404 on src/secret.ts', timestamp: '' } },
      { repo: 'octo/private' },
    );
    broadcast({ type: 'job:update', data: job('octo/private') }, { repo: 'octo/private' });
    await settle();

    const wire = JSON.stringify(pub.messages);
    expect(wire).not.toContain('SECRET_SAUCE');
    expect(wire).not.toContain('octo/private');
    expect(wire).not.toContain('secret.ts');
    expect(pub.messages.map((m) => m.type)).toEqual(['hello', 'agent:status', 'job:update']);
    expect(pub.messages[1]).toMatchObject({ data: { status: 'ERROR', message: 'Failed' } });
    expect(pub.messages[2]).toMatchObject({ data: { repo: null, resultUrl: null } });
    pub.ws.close();
  });

  it('streams everything to a client that authenticated as admin', async () => {
    const admin = connect();
    await admin.ready;
    await auth(admin, TOKEN);
    expect(admin.messages.at(-1)).toEqual({ type: 'auth:result', data: { ok: true } });
    broadcast({ type: 'log', data: '[code-review] +const SECRET_SAUCE = 42;', jobId: 'j1' }, { repo: 'octo/private' });
    await waitFor(() => admin.messages.some((m) => m.type === 'log'));
    expect(JSON.stringify(admin.messages)).toContain('SECRET_SAUCE');
    admin.ws.close();
  });

  it('keeps a client public after a wrong token', async () => {
    const c = connect();
    await c.ready;
    await auth(c, 'wrong-token-wrong-token-wrong');
    expect(c.messages.at(-1)).toEqual({ type: 'auth:result', data: { ok: false } });
    broadcast({ type: 'log', data: 'private line', jobId: 'j1' }, { repo: 'octo/private' });
    await settle();
    expect(c.messages.some((m) => m.type === 'log')).toBe(false);
    c.ws.close();
  });

  it('disconnects clients that keep guessing tokens', async () => {
    const c = connect();
    await c.ready;
    const closed = new Promise<number>((r) => c.ws.on('close', (code) => r(code)));
    for (let i = 0; i < 6; i++) c.ws.send(JSON.stringify({ type: 'auth', token: `guess-${i}-xxxxxxxxxxxxxxxxxxxx` }));
    expect(await closed).toBe(1008);
  });

  it('closes clients with 1001 on shutdown so they reconnect elsewhere', async () => {
    const c = connect();
    await c.ready;
    const closed = new Promise<number>((r) => c.ws.on('close', (code) => r(code)));
    await closeWebSocketServer();
    expect(await closed).toBe(1001);
    await start(); // afterEach expects a server to close
  });
});
