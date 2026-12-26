#!/usr/bin/env node
/**
 * Local fixture for the dashboard: serves the app (Vite dev server) and a fake
 * DevHive API on one port, and replays a recorded run over the WebSocket.
 *
 *   npm run fixture -w frontend                    # http://localhost:4600, scenario "demo"
 *   SCENARIO=running npm run fixture -w frontend
 *   curl -X POST localhost:4600/fixture/scenario/failed   # switch while running
 *
 * Scenarios:
 *   empty         nothing has run yet; "Run live demo" plays a run
 *   demo          earlier jobs in the table; "Run live demo" plays a run (3 per session, then rate limited)
 *   running       a run in progress: PR opened, review being written
 *   finished      a finished run (PR + review)
 *   retrying      the agent hit a temporary error and is waiting to retry
 *   failed        the retry failed too: final failure
 *   ratelimited   a finished run; "Run live demo" answers 429
 *   quota         the daily AI quota is used up: "Watch a recorded run" is the main button
 *   reconnecting  the WebSocket refuses connections
 *   waking        the API does not answer for 15 s (cold start)
 *   disabled      the demo is switched off on the server
 *
 * Admin token for the fixture: fixture-admin
 */
import http from 'node:http';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import { createServer as createVite } from 'vite';
import { DEMO_REPO, failedRun, history, quotaResetAt, quotaRun, savedRun, successRun } from './recording.mjs';

const PORT = Number(process.env.PORT ?? 4600);
const ADMIN_TOKEN = 'fixture-admin';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCENARIOS = ['empty', 'demo', 'running', 'finished', 'retrying', 'failed', 'ratelimited', 'quota', 'reconnecting', 'waking', 'disabled'];

/** @type {{ name: string, startedAt: number, history: object[], runs: Array<{ t0: number, holdMs: number, events: Array<[number, any]> }>, demoRuns: number }} */
let world;
const timers = new Set();

function newIds() {
  return { pr: randomUUID(), review: randomUUID() };
}

function setScenario(name) {
  if (!SCENARIOS.includes(name)) throw new Error(`unknown scenario "${name}" (one of: ${SCENARIOS.join(', ')})`);
  for (const t of timers) clearTimeout(t);
  timers.clear();
  const now = Date.now();
  const past = (run, msAgo, holdMs = Infinity) => ({ t0: now - msAgo, holdMs, events: run });
  world = { name, startedAt: now, history: name === 'empty' ? [] : history(now), runs: [], demoRuns: 0 };
  if (name === 'running') world.runs.push(past(successRun(newIds()), 9_000, 9_000));
  if (name === 'finished' || name === 'ratelimited') world.runs.push(past(successRun(newIds()), 60_000));
  if (name === 'retrying') world.runs.push(past(failedRun(newIds()), 6_000, 6_000));
  if (name === 'quota') {
    world.quotaResetAt = quotaResetAt();
    world.runs.push(past(quotaRun(newIds(), world.quotaResetAt), 60_000));
  }
  if (name === 'failed') world.runs.push(past(failedRun(newIds()), 40_000));
  // Clients reconnect and get the new world.
  for (const client of wss?.clients ?? []) client.close(1012, 'fixture scenario changed');
  for (const run of world.runs) schedule(run);
  console.log(`[fixture] scenario: ${name}`);
}

const ctxFor = (run) => ({ t0: run.t0, now: () => Date.now() });
const materialize = (run, msg) => (typeof msg === 'function' ? msg(ctxFor(run)) : msg);
const dueEvents = (now = Date.now()) =>
  world.runs.flatMap((run) => run.events.filter(([ms]) => ms <= Math.min(now - run.t0, run.holdMs)).map(([ms, m]) => ({ at: run.t0 + ms, run, m })))
    .sort((a, b) => a.at - b.at);

/** /api/jobs: history plus the latest state of every job the runs have reported so far. */
function jobSnapshot() {
  const jobs = new Map(world.history.map((j) => [j.id, j]));
  for (const { run, m } of dueEvents()) {
    const msg = materialize(run, m);
    if (msg.type === 'job:update') jobs.set(msg.data.id, msg.data);
  }
  return [...jobs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 20);
}

function broadcast(msg) {
  const text = JSON.stringify(msg);
  for (const client of wss.clients) if (client.readyState === WebSocket.OPEN) client.send(text);
}

/** Send what is already due to one client, and schedule the rest of every run for everyone. */
function schedule(run) {
  for (const [ms, m] of run.events) {
    const delay = run.t0 + ms - Date.now();
    if (delay <= 0 || ms > run.holdMs) continue;
    const t = setTimeout(() => {
      timers.delete(t);
      broadcast(materialize(run, m));
    }, delay);
    timers.add(t);
  }
}

// ── HTTP ─────────────────────────────────────────────────────────────────────

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}

const avatar =
  'data:image/svg+xml,' +
  encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="#8a949c"/><circle cx="16" cy="13" r="6" fill="#f4f6f7"/><rect x="6" y="22" width="20" height="10" rx="5" fill="#f4f6f7"/></svg>');

async function api(req, res, url) {
  const route = `${req.method} ${url.pathname}`;
  if (req.method === 'POST' && url.pathname.startsWith('/fixture/scenario/')) {
    try {
      setScenario(decodeURIComponent(url.pathname.split('/').pop()));
      return send(res, 200, { scenario: world.name });
    } catch (err) {
      return send(res, 400, { error: err.message });
    }
  }
  if (world.name === 'waking' && Date.now() - world.startedAt < 15_000) {
    req.socket.destroy(); // like a cold start: no answer at all
    return;
  }

  const admin = req.headers['x-admin-token'] === ADMIN_TOKEN;
  if (route === 'GET /api/config') {
    return send(res, 200, {
      demo: { enabled: world.name !== 'disabled', repo: world.name === 'disabled' ? null : DEMO_REPO, perIpPerHour: 3, perDay: 20, unavailableUntil: world.quotaResetAt ?? null },
      triggerLabel: 'devhive',
    });
  }
  if (route === 'GET /api/jobs') return send(res, 200, { jobs: jobSnapshot() });
  if (route === 'GET /api/demo/recording') return send(res, 200, { recording: world.name === 'empty' ? null : savedRun() });
  if (route === 'POST /api/demo/run') {
    if (world.quotaResetAt) {
      return send(res, 503, { error: `Today's free AI limit is used up. Demos work again after ${world.quotaResetAt}.`, retryAfterSeconds: 18_000 });
    }
    if (world.name === 'disabled') return send(res, 404, { error: 'The demo is not enabled on this server.' });
    if (world.name === 'ratelimited' || world.demoRuns >= 3) {
      return send(res, 429, { error: 'Demo limit reached: 3 runs per hour per visitor.', retryAfterSeconds: 2_460 }, { 'Retry-After': '2460' });
    }
    world.demoRuns += 1;
    const ids = newIds();
    const run = { t0: Date.now() + 150, holdMs: Infinity, events: successRun(ids) };
    world.runs.push(run);
    schedule(run);
    return send(res, 202, { status: 'enqueued', jobId: ids.pr, repo: DEMO_REPO });
  }
  if (route === 'GET /api/admin/session') return admin ? send(res, 200, { admin: true }) : send(res, 401, { error: 'Invalid admin token' });

  if (url.pathname.startsWith('/api/github/')) {
    if (!admin) return send(res, 401, { error: 'Admin token required' });
    if (route === 'GET /api/github/user') return send(res, 200, { login: 'octocat', name: 'Octo Cat', avatar_url: avatar });
    if (route === 'GET /api/github/repos') {
      return send(res, 200, {
        repos: [
          { full_name: DEMO_REPO, name: 'devhive-sandbox', owner: 'octo', default_branch: 'main', private: false },
          { full_name: 'octo/devhive-sandbox-private', name: 'devhive-sandbox-private', owner: 'octo', default_branch: 'main', private: true },
        ],
      });
    }
    if (req.method === 'GET' && url.pathname.startsWith('/api/github/webhooks/')) {
      return send(res, 200, { hooks: [], target: `http://localhost:${PORT}/api/webhooks/github`, connected: false });
    }
    if (route === 'POST /api/github/webhooks/register') return send(res, 201, { success: true });
    if (route === 'POST /api/github/issues/create') {
      return send(res, 201, { success: true, issue: { number: 15, url: `https://github.com/${DEMO_REPO}/issues/15` } });
    }
  }
  return send(res, 404, { error: 'Not found' });
}

// ── Server ───────────────────────────────────────────────────────────────────

const httpServer = http.createServer();
const wss = new WebSocketServer({ noServer: true });

httpServer.on('upgrade', (req, socket, head) => {
  if (new URL(req.url, 'http://x').pathname !== '/live') return; // Vite's HMR socket handles its own
  const asleep = world.name === 'waking' && Date.now() - world.startedAt < 15_000;
  if (world.name === 'reconnecting' || asleep) return void socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});

wss.on('connection', (ws) => {
  ws.send(JSON.stringify({ type: 'hello', data: { admin: false, demoRepo: DEMO_REPO } }));
  // The real API does not replay logs; the fixture does, so a reload shows the run so far.
  for (const { run, m } of dueEvents()) ws.send(JSON.stringify(materialize(run, m)));
  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (msg.type === 'auth') ws.send(JSON.stringify({ type: 'auth:result', data: { ok: msg.token === ADMIN_TOKEN } }));
  });
});

process.env.VITE_API_URL = `http://localhost:${PORT}`;
process.env.VITE_WS_URL = `ws://localhost:${PORT}/live`;
const vite = await createVite({
  root,
  server: { middlewareMode: true, hmr: { server: httpServer } },
  appType: 'spa',
  logLevel: 'warn',
});

httpServer.on('request', (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/fixture/')) {
    api(req, res, url).catch((err) => send(res, 500, { error: String(err) }));
    return;
  }
  vite.middlewares(req, res);
});

setScenario(process.env.SCENARIO ?? 'demo');
httpServer.listen(PORT, () => {
  console.log(`[fixture] DevHive dashboard with a replayed run: http://localhost:${PORT}`);
  console.log(`[fixture] switch scenario: curl -X POST http://localhost:${PORT}/fixture/scenario/<${SCENARIOS.join('|')}>`);
  console.log(`[fixture] admin token: ${ADMIN_TOKEN}`);
});
