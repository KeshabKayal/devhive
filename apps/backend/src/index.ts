import 'dotenv/config';
import { EnvValidationError, loadEnv, type Env } from './config/env.js';
import { createLogger } from './logger.js';
import { configureAI } from './ai.js';
import { createApp } from './app.js';
import { initWebSocketServer } from './ws.js';
import { queueManager } from './queue.js';
import { resolveJobType } from './jobs/routing.js';
import type { WebhookHandler } from './http/webhooks.js';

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

const logger = createLogger({ level: env.LOG_LEVEL, bindings: { service: 'devhive-api' } });
configureAI({ apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL });

const handleWebhook: WebhookHandler = async ({ event, payload }) => {
  const jobType = resolveJobType(event, payload);
  if (!jobType) return { status: 'ignored', reason: `no agent handles ${event}.${payload.action}` };
  const jobId = queueManager.enqueue(payload, jobType);
  return { status: 'enqueued', jobId, jobType };
};

const app = createApp({ env, logger, handleWebhook });

const server = app.listen(env.PORT, () => {
  logger.info('Backend server listening', { port: env.PORT, nodeEnv: env.NODE_ENV });
});

initWebSocketServer(server);

function shutdown(signal: string) {
  logger.info('Shutting down', { signal });
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
