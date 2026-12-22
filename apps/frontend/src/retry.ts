import { useEffect, useState } from 'react';
import { ApiError } from './api';

/** How long a request may go unanswered before the UI says the API is waking up. */
export const SLOW_AFTER_MS = 10_000;

/**
 * Worth retrying: the API is unreachable (restarting, cold start) or answered
 * with a transient error. A 4xx other than 408/429 will not fix itself.
 */
export function isRetryable(err: unknown): boolean {
  if (!(err instanceof ApiError)) return true;
  return err.status === 0 || err.status === 408 || err.status === 429 || err.status >= 500;
}

/** Delay before retry number `attempt` (0-based): 1s, 2s, 4s, … capped, with jitter. */
export function backoffDelay(attempt: number, initialMs = 1_000, maxMs = 15_000, random = Math.random): number {
  const base = Math.min(maxMs, initialMs * 2 ** attempt);
  return Math.round(base / 2 + (random() * base) / 2);
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** Calls `fn` until it succeeds, a non-retryable error occurs, or `signal` aborts. */
export async function retryWithBackoff<T>(fn: () => Promise<T>, signal: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (signal.aborted || !isRetryable(err)) throw err;
      await sleep(backoffDelay(attempt), signal);
    }
  }
}

/**
 * Loads `load()` with retries, and again whenever `reloadKey` changes (e.g. on
 * every WebSocket reconnect). Keeps the last good value while reloading.
 * `slow` turns true when no answer has arrived for SLOW_AFTER_MS.
 * `load` must be a stable function (defined outside the component).
 */
export function useRetryingLoad<T>(load: () => Promise<T>, reloadKey: string | number, enabled = true) {
  const [data, setData] = useState<T | null>(null);
  const [slow, setSlow] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const slowTimer = setTimeout(() => setSlow(true), SLOW_AFTER_MS);
    retryWithBackoff(load, controller.signal)
      .then((value) => {
        setData(value);
        setError(null);
        setSlow(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Request failed');
        setSlow(false);
      })
      .finally(() => clearTimeout(slowTimer));
    return () => {
      controller.abort();
      clearTimeout(slowTimer);
    };
  }, [load, reloadKey, enabled]);

  return { data, slow, error };
}
