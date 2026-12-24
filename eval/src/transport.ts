import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RawGenerate } from '../../apps/backend/src/ai/client.js';
import { NonRetryableError } from '../../apps/backend/src/errors.js';

type Request = Parameters<RawGenerate>[0];
type Response = Awaited<ReturnType<RawGenerate>>;

/** The key has no quota left for today (or for longer than we are willing to wait). */
export class QuotaExhaustedError extends NonRetryableError {
  constructor(cause: unknown) {
    super('Gemini quota exhausted', { cause });
    this.name = 'QuotaExhaustedError';
  }
}

export type RateLimit = { kind: 'daily' } | { kind: 'wait'; ms: number };

/** Reads Google's 429 body: per-day limits cannot be waited out, per-minute ones say how long to wait. */
export function parseRateLimit(message: string): RateLimit {
  if (/PerDay/i.test(message)) return { kind: 'daily' };
  const seconds = /"?retryDelay\\?"?\s*:\s*\\?"([\d.]+)s/i.exec(message)?.[1];
  return { kind: 'wait', ms: seconds ? Math.ceil(Number(seconds) * 1000) + 1_000 : 60_000 };
}

/** Spaces request starts evenly and lets a 429 pause everyone. */
export class Pacer {
  private nextStart = 0;

  constructor(
    requestsPerMinute: number,
    private readonly sleep: (ms: number) => Promise<void>,
    private readonly now: () => number = Date.now,
  ) {
    this.interval = 60_000 / requestsPerMinute;
  }
  private readonly interval: number;

  async turn(): Promise<void> {
    const start = Math.max(this.now(), this.nextStart);
    this.nextStart = start + this.interval;
    const wait = start - this.now();
    if (wait > 0) await this.sleep(wait);
  }

  pause(ms: number): void {
    this.nextStart = Math.max(this.nextStart, this.now() + ms);
  }
}

interface CacheEntry {
  model: string;
  run: number;
  latencyMs: number;
  text: string;
  usageMetadata: Response['usageMetadata'];
}

export interface TransportOptions {
  generate: RawGenerate;
  cacheDir: string;
  pacer: Pacer;
  sleep: (ms: number) => Promise<void>;
  /** Per-attempt timeout, as in production. */
  timeoutMs: number;
  maxAttempts?: number;
}

export interface ResponseInfo {
  cached: boolean;
  /** Time the successful request took, without pacing or retries. Kept in the cache. */
  latencyMs: number;
}

/** Everything that affects the answer, plus the run number so repeated runs are independent samples. */
function cacheKey({ model, contents, config }: Request, run: number): string {
  const { abortSignal: _signal, ...settings } = config;
  return createHash('sha256').update(JSON.stringify([model, contents, settings, run])).digest('hex');
}

/**
 * Wraps the Gemini SDK call for evaluation: answers from the cache when it can,
 * otherwise paces, retries and stores the response at once, so an interrupted
 * eval continues where it stopped.
 */
export function cachingTransport(o: TransportOptions, run: number, onResponse: (info: ResponseInfo) => void): RawGenerate {
  const maxAttempts = o.maxAttempts ?? 6;
  return async (request) => {
    const file = join(o.cacheDir, `${cacheKey(request, run)}.json`);
    const hit = readEntry(file);
    if (hit) {
      onResponse({ cached: true, latencyMs: hit.latencyMs });
      return { text: hit.text, usageMetadata: hit.usageMetadata };
    }

    for (let attempt = 1; ; attempt++) {
      await o.pacer.turn();
      const started = performance.now();
      try {
        const signal = AbortSignal.any([request.config.abortSignal, AbortSignal.timeout(o.timeoutMs)]);
        const response = await o.generate({ ...request, config: { ...request.config, abortSignal: signal } });
        if (!response.text?.trim()) throw new Error('model returned an empty response');
        const latencyMs = Math.round(performance.now() - started);
        const entry: CacheEntry = {
          model: request.model, run, latencyMs, text: response.text, usageMetadata: response.usageMetadata,
        };
        writeEntry(o.cacheDir, file, entry);
        onResponse({ cached: false, latencyMs });
        return { text: entry.text, usageMetadata: entry.usageMetadata };
      } catch (err) {
        const status = (err as { status?: unknown }).status;
        if (status === 429) {
          const limit = parseRateLimit(String((err as Error).message));
          if (limit.kind === 'daily' || attempt === maxAttempts) throw new QuotaExhaustedError(err);
          o.pacer.pause(limit.ms);
          continue;
        }
        const permanent = typeof status === 'number' && status >= 400 && status < 500 && status !== 408;
        if (permanent || attempt === maxAttempts) throw err;
        await o.sleep(1_000 * 2 ** attempt);
      }
    }
  };
}

function readEntry(file: string): CacheEntry | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as CacheEntry;
  } catch {
    return null; // missing or unreadable: ask the model again
  }
}

function writeEntry(dir: string, file: string, entry: CacheEntry): void {
  mkdirSync(dir, { recursive: true });
  const pending = `${file}.${randomUUID()}.tmp`;
  writeFileSync(pending, JSON.stringify(entry));
  renameSync(pending, file);
}
