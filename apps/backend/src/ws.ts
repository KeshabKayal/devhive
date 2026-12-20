import type { IncomingMessage, Server as HttpServer } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import type { WsClientMessage, WsMessage } from 'shared';
import type { Logger } from './logger.js';
import { silentLogger } from './logger.js';
import { isAdminToken } from './http/auth.js';
import { isPublicRepo, redactJob, redactStatus } from './http/visibility.js';

/**
 * Live log stream for the dashboard.
 *
 * - Browsers may only connect from FRONTEND_URL (Origin check), which stops
 *   other sites from opening a socket from a visitor's browser.
 * - Every connection starts as a public viewer. A client can upgrade to admin
 *   by sending {type:"auth", token} as its first messages (never in the URL).
 * - Public viewers get full detail only for DEMO_REPO; for any other repo
 *   they receive status-only, redacted updates and no log lines (no diffs,
 *   no model output).
 */

export interface WsOptions {
  origins: string[];
  /** Accept connections without an Origin header (non-browser clients). Development only. */
  allowMissingOrigin: boolean;
  adminToken: string | undefined;
  demoRepo: string | undefined;
  logger?: Logger;
  maxClients?: number;
  heartbeatMs?: number;
}

export interface BroadcastScope {
  /** Repository the message is about. Undefined/null means a system message, visible to all. */
  repo?: string | null;
}

interface ClientState {
  admin: boolean;
  alive: boolean;
  authAttempts: number;
}

let wss: WebSocketServer | null = null;
let options: WsOptions | null = null;
let heartbeat: NodeJS.Timeout | null = null;
const state = new WeakMap<WebSocket, ClientState>();

export function originAllowed(origin: string | undefined, opts: Pick<WsOptions, 'origins' | 'allowMissingOrigin'>): boolean {
  if (!origin) return opts.allowMissingOrigin;
  return opts.origins.includes(origin.replace(/\/+$/, ''));
}

export function initWebSocketServer(server: HttpServer, opts: WsOptions): WebSocketServer {
  const logger = opts.logger ?? silentLogger;
  const maxClients = opts.maxClients ?? 200;
  options = opts;

  wss = new WebSocketServer({
    server,
    maxPayload: 4 * 1024,
    verifyClient: (info: { origin: string; req: IncomingMessage }, done: (ok: boolean, code?: number, msg?: string) => void) => {
      if (!originAllowed(info.origin || undefined, opts)) {
        logger.warn('WebSocket connection refused: origin not allowed', { origin: info.origin || null });
        done(false, 403, 'Origin not allowed');
        return;
      }
      if (wss && wss.clients.size >= maxClients) {
        done(false, 503, 'Too many connections');
        return;
      }
      done(true);
    },
  });

  wss.on('connection', (ws) => {
    const s: ClientState = { admin: false, alive: true, authAttempts: 0 };
    state.set(ws, s);
    send(ws, { type: 'hello', data: { admin: false, demoRepo: opts.demoRepo ?? null } });

    ws.on('pong', () => {
      s.alive = true;
    });

    ws.on('message', (raw) => {
      let msg: WsClientMessage;
      try {
        msg = JSON.parse(raw.toString()) as WsClientMessage;
      } catch {
        return;
      }
      if (msg?.type === 'auth' && typeof msg.token === 'string') {
        s.authAttempts++;
        if (s.authAttempts > 5) {
          ws.close(1008, 'Too many auth attempts');
          return;
        }
        s.admin = isAdminToken(msg.token, opts.adminToken);
        send(ws, { type: 'auth:result', data: { ok: s.admin } });
        if (!s.admin) logger.warn('WebSocket admin auth failed');
      }
    });
  });

  heartbeat = setInterval(() => {
    if (!wss) return;
    for (const ws of wss.clients) {
      const s = state.get(ws);
      if (!s) continue;
      if (!s.alive) {
        ws.terminate();
        continue;
      }
      s.alive = false;
      ws.ping();
    }
  }, opts.heartbeatMs ?? 30_000);
  heartbeat.unref();

  return wss;
}

function send(ws: WebSocket, message: WsMessage): void {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
}

/** What a public viewer receives for a message about a non-public repo (null = nothing). */
export function redactForPublic(message: WsMessage): WsMessage | null {
  switch (message.type) {
    case 'log':
      return null; // log lines can contain diffs and model output
    case 'agent:status':
      return { type: 'agent:status', data: redactStatus(message.data) };
    case 'job:update':
      return { type: 'job:update', data: redactJob(message.data) };
    default:
      return message;
  }
}

export function broadcast(message: WsMessage, scope: BroadcastScope = {}): void {
  if (!wss || !options) return;
  const isSystem = scope.repo === undefined || scope.repo === null;
  const visible = isSystem || isPublicRepo(scope.repo, options.demoRepo);
  const full = JSON.stringify(message);
  const redacted = visible ? full : (() => {
    const r = redactForPublic(message);
    return r ? JSON.stringify(r) : null;
  })();

  for (const client of wss.clients) {
    if (client.readyState !== WebSocket.OPEN) continue;
    const payload = state.get(client)?.admin ? full : redacted;
    if (payload) client.send(payload);
  }
}

/** Close every client with "going away" (1001) so browsers reconnect to the next instance. */
export async function closeWebSocketServer(): Promise<void> {
  if (heartbeat) clearInterval(heartbeat);
  heartbeat = null;
  if (!wss) return;
  for (const client of wss.clients) client.close(1001, 'Server restarting');
  const server = wss;
  wss = null;
  options = null;
  await new Promise<void>((resolve) => {
    const t = setTimeout(() => {
      for (const client of server.clients) client.terminate();
      resolve();
    }, 2_000);
    t.unref();
    server.close(() => {
      clearTimeout(t);
      resolve();
    });
  });
}
