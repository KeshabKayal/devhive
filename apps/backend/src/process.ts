import type { Logger } from './logger.js';
import { errorMessage } from './logger.js';

type ProcessLike = Pick<NodeJS.Process, 'on'>;

export interface ProcessHandlerOptions {
  logger: Logger;
  /** Run the graceful shutdown; resolves when done. */
  shutdown: (reason: string, exitCode: number) => Promise<void> | void;
  proc?: ProcessLike;
}

/**
 * Last-resort handlers. An unhandled rejection or uncaught exception means the
 * process may be in an unknown state, so log it with its stack and go through
 * the normal graceful shutdown with a non-zero exit code. The platform then restarts
 * the service, and any running job is requeued by pg-boss.
 */
export function installProcessHandlers({ logger, shutdown, proc = process }: ProcessHandlerOptions): void {
  let fatal = false;
  const onFatal = (kind: string, err: unknown) => {
    logger.error(`Fatal: ${kind}`, {
      error: errorMessage(err),
      stack: err instanceof Error ? err.stack : undefined,
    });
    if (fatal) return; // a second failure during shutdown: the hard-exit timer will handle it
    fatal = true;
    void shutdown(kind, 1);
  };

  proc.on('unhandledRejection', (reason) => onFatal('unhandledRejection', reason));
  proc.on('uncaughtException', (err) => onFatal('uncaughtException', err));
  proc.on('SIGTERM', () => void shutdown('SIGTERM', 0));
  proc.on('SIGINT', () => void shutdown('SIGINT', 0));
}
