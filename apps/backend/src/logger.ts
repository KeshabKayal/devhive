/**
 * Minimal structured (JSON lines) logger.
 *
 * One JSON object per line, so the platform's log viewer and any log drain can parse
 * it. Values under secret-looking keys are redacted, so a stray
 * `log.info('x', { token })` cannot leak a credential.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type LogMeta = Record<string, unknown>;

export interface Logger {
  debug(msg: string, meta?: LogMeta): void;
  info(msg: string, meta?: LogMeta): void;
  warn(msg: string, meta?: LogMeta): void;
  error(msg: string, meta?: LogMeta): void;
  child(bindings: LogMeta): Logger;
}

const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const SECRET_KEY = /(token|secret|password|authorization|api[-_]?key|private[-_]?key|cookie)/i;

export function redact(value: unknown, depth = 0): unknown {
  if (depth > 5 || value === null || typeof value !== 'object') return value;
  if (value instanceof Error) {
    return { name: value.name, message: value.message, stack: value.stack };
  }
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = SECRET_KEY.test(k) ? '[redacted]' : redact(v, depth + 1);
  }
  return out;
}

export interface LoggerOptions {
  level?: LogLevel;
  bindings?: LogMeta;
  write?: (line: string, level: LogLevel) => void;
}

const defaultWrite = (line: string, level: LogLevel) => {
  (level === 'error' || level === 'warn' ? process.stderr : process.stdout).write(`${line}\n`);
};

export function createLogger(options: LoggerOptions = {}): Logger {
  const min = ORDER[options.level ?? 'info'];
  const bindings = options.bindings ?? {};
  const write = options.write ?? defaultWrite;

  const emit = (level: LogLevel, msg: string, meta?: LogMeta) => {
    if (ORDER[level] < min) return;
    const entry = { ts: new Date().toISOString(), level, msg, ...bindings, ...(meta ? (redact(meta) as LogMeta) : {}) };
    write(JSON.stringify(entry), level);
  };

  return {
    debug: (m, meta) => emit('debug', m, meta),
    info: (m, meta) => emit('info', m, meta),
    warn: (m, meta) => emit('warn', m, meta),
    error: (m, meta) => emit('error', m, meta),
    child: (extra) => createLogger({ ...options, bindings: { ...bindings, ...extra } }),
  };
}

/** Logger that discards everything; handy in tests. */
export const silentLogger: Logger = createLogger({ write: () => {} });

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
