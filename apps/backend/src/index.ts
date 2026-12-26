import 'dotenv/config';
import { EnvValidationError, loadEnv, SHUTDOWN_OVERHEAD_MS, type Env } from './config/env.js';
import { createLogger, errorMessage } from './logger.js';
import { configureAI } from './ai.js';
import { createApp } from './app.js';
import { broadcast, closeWebSocketServer, initWebSocketServer } from './ws.js';
import { createPool } from './db/pool.js';
import { migrate } from './db/migrations.js';
import { JobService } from './jobs/service.js';
import { JobWorker, stopBoss } from './jobs/worker.js';
import { createBoss } from './jobs/boss.js';
import { DemoService } from './jobs/demo.js';
import { jobStore } from './jobs/store.js';
import { installProcessHandlers } from './process.js';
import { runAgentJob } from './agents.js';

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

// Until the server is up, a fatal error just logs and exits; main() swaps in
// the graceful shutdown once there is something to shut down.
let shutdown: (reason: string, exitCode: number) => Promise<void> = async (_reason, exitCode) => {
  process.exit(exitCode);
};
installProcessHandlers({ logger, shutdown: (reason, code) => shutdown(reason, code) });

async function main(): Promise<void> {
  configureAI({
    apiKey: env.GEMINI_API_KEY,
    model: env.GEMINI_MODEL,
    timeoutMs: env.GEMINI_TIMEOUT_MS,
    maxRetries: env.GEMINI_MAX_RETRIES,
    maxDiffChars: env.MAX_DIFF_CHARS,
    reviewContextTokens: env.REVIEW_CONTEXT === 'on' ? env.REVIEW_CONTEXT_MAX_TOKENS : 0,
  });

  // ── Database + queue ───────────────────────────
  const pool = createPool(env);
  pool.on('error', (err) => logger.error('Postgres pool error', { error: err.message }));
  const applied = await migrate(pool);
  logger.info('Database ready', { migrationsApplied: applied });

  const boss = createBoss(env, logger);
  await boss.start();

  const jobs: JobService = new JobService({
    pool,
    // The watchdog can replace the pg-boss instance, so look it up for every job.
    get boss() {
      return worker.boss;
    },
    logger,
    maxQueueSize: env.MAX_QUEUE_SIZE,
    triggerLabel: env.DEVHIVE_TRIGGER_LABEL,
    onJobUpdate: (job) => broadcast({ type: 'job:update', data: job }, { repo: job.repo }),
  });
  const worker: JobWorker = new JobWorker({
    boss,
    createBoss: () => createBoss(env, logger),
    pool,
    logger,
    run: runAgentJob,
    publish: (id) => jobs.publish(id),
    demoRepo: env.DEMO_REPO,
  });
  await worker.start();

  const demo = new DemoService({
    jobs,
    repo: env.DEMO_REPO,
    branch: env.DEMO_REPO_BRANCH,
    perIpPerHour: env.DEMO_RATE_PER_IP_HOUR,
    perDay: env.DEMO_RATE_GLOBAL_DAY,
    quotaResetAt: () => jobStore.quotaResetAt(pool),
  });

  // ── HTTP + WebSocket ───────────────────────────
  const app = createApp({
    env,
    logger,
    handleWebhook: jobs.handleWebhook,
    workerStatus: () => worker.status(), // reads the queue, so it also proves the database answers
    listJobs: (limit) => jobStore.listRecent(pool, limit),
    quotaResetAt: () => jobStore.quotaResetAt(pool),
    getRecording: async () => (env.DEMO_REPO ? jobStore.getRecording(pool, env.DEMO_REPO) : null),
    runDemo: demo.enabled ? (ipHash, opts) => demo.run(ipHash, opts) : undefined,
  });
  for (const warning of env.warnings) logger.warn(warning);
  const server = app.listen(env.PORT, () => {
    logger.info('Backend server listening', { port: env.PORT, nodeEnv: env.NODE_ENV });
  });
  initWebSocketServer(server, {
    origins: env.FRONTEND_ORIGINS,
    allowMissingOrigin: env.isDevelopment,
    adminToken: env.ADMIN_TOKEN,
    demoRepo: env.DEMO_REPO,
    logger,
  });

  // ── Graceful shutdown ──────────────────────────
  // The platform sends SIGTERM on every deploy/restart and SIGKILLs after its stop limit
  // (Azure: WEBSITES_CONTAINER_STOP_TIME_LIMIT; validated in env.ts to exceed
  // SHUTDOWN_GRACE_MS + SHUTDOWN_OVERHEAD_MS). Order matters:
  //   1. stop accepting work (new webhooks get 503 → GitHub can redeliver)
  //   2. let the running job finish, or abort + requeue it after the grace period
  //   3. close WebSocket clients (they auto-reconnect to the new instance)
  //   4. stop pg-boss and close the pool
  let shuttingDown = false;
  shutdown = async (reason: string, exitCode: number): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('Shutting down', { reason, exitCode, graceMs: env.SHUTDOWN_GRACE_MS });
    const hardExit = setTimeout(() => {
      logger.error('Shutdown timed out; forcing exit');
      process.exit(1);
    }, env.SHUTDOWN_GRACE_MS + SHUTDOWN_OVERHEAD_MS);
    hardExit.unref();

    jobs.stopAccepting();
    server.close();
    try {
      const outcome = await worker.stop(env.SHUTDOWN_GRACE_MS);
      logger.info('Worker stopped', { outcome });
      await closeWebSocketServer();
      server.closeAllConnections();
      await stopBoss(worker.boss);
      await pool.end();
      logger.info('Shutdown complete');
      process.exit(exitCode);
    } catch (err) {
      logger.error('Error during shutdown', { error: errorMessage(err) });
      process.exit(1);
    }
  };
}

main().catch((err: unknown) => {
  logger.error('Startup failed', { error: errorMessage(err) });
  process.exit(1);
});
