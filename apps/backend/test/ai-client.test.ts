import { describe, expect, it, vi } from 'vitest';
import { GeminiClient, backoffDelay, isRetryable, LlmTimeoutError, type RawGenerate } from '../src/ai/client.js';
import { NonRetryableError } from '../src/errors.js';
import type { LlmCallRecord } from '../src/jobs/store.js';

const apiError = (status: number, message = `HTTP ${status}`) => Object.assign(new Error(message), { status });
const ok = { text: 'hello', usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 } };

function makeClient(generate: RawGenerate, opts: { maxRetries?: number; timeoutMs?: number } = {}) {
  const sleeps: number[] = [];
  const client = new GeminiClient({
    generate,
    model: 'gemini-test',
    timeoutMs: opts.timeoutMs ?? 1_000,
    maxRetries: opts.maxRetries ?? 3,
    baseDelayMs: 1_000,
    maxDelayMs: 30_000,
    random: () => 1,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  return { client, sleeps };
}

describe('GeminiClient', () => {
  it('returns text and token usage, and records the call', async () => {
    const calls: LlmCallRecord[] = [];
    const { client } = makeClient(async () => ok);
    const res = await client.generate({ purpose: 'test', prompt: 'hi', onCall: (c) => void calls.push(c) });
    expect(res).toMatchObject({ text: 'hello', promptTokens: 10, completionTokens: 5, totalTokens: 15, attempts: 1 });
    expect(calls).toEqual([expect.objectContaining({ status: 'ok', totalTokens: 15, attempt: 1, purpose: 'test' })]);
  });

  it('retries 429 and 5xx with exponential backoff, then succeeds', async () => {
    const generate = vi
      .fn<RawGenerate>()
      .mockRejectedValueOnce(apiError(429))
      .mockRejectedValueOnce(apiError(503))
      .mockRejectedValueOnce(apiError(500))
      .mockResolvedValueOnce(ok);
    const calls: LlmCallRecord[] = [];
    const { client, sleeps } = makeClient(generate);
    const res = await client.generate({ purpose: 'test', prompt: 'hi', onCall: (c) => void calls.push(c) });
    expect(res.attempts).toBe(4);
    expect(sleeps).toEqual([1_000, 2_000, 4_000]);
    expect(calls.map((c) => c.status)).toEqual(['error', 'error', 'error', 'ok']);
  });

  it('gives up after maxRetries with a retryable (plain) error', async () => {
    const { client, sleeps } = makeClient(async () => {
      throw apiError(503);
    }, { maxRetries: 2 });
    const err = await client.generate({ purpose: 'test', prompt: 'hi' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(NonRetryableError);
    expect((err as Error).message).toMatch(/unavailable after 3 attempts/);
    expect(sleeps).toHaveLength(2);
  });

  it('does not retry other 4xx errors (e.g. invalid API key)', async () => {
    const generate = vi.fn<RawGenerate>().mockRejectedValue(apiError(400, 'API key not valid'));
    const { client, sleeps } = makeClient(generate);
    await expect(client.generate({ purpose: 'test', prompt: 'hi' })).rejects.toBeInstanceOf(NonRetryableError);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(sleeps).toEqual([]);
  });

  it('times out a hung call and retries it', async () => {
    let n = 0;
    const generate: RawGenerate = ({ config }) =>
      ++n === 1
        ? new Promise((_r, reject) => config.abortSignal.addEventListener('abort', () => reject(new Error('aborted'))))
        : Promise.resolve(ok);
    const calls: LlmCallRecord[] = [];
    const { client } = makeClient(generate, { timeoutMs: 50 });
    const res = await client.generate({ purpose: 'test', prompt: 'hi', onCall: (c) => void calls.push(c) });
    expect(res.attempts).toBe(2);
    expect(calls[0]?.error).toMatch(/timed out after 50ms/);
  });

  it('stops immediately when the job is cancelled', async () => {
    const controller = new AbortController();
    const generate: RawGenerate = ({ config }) =>
      new Promise((_r, reject) => config.abortSignal.addEventListener('abort', () => reject(new Error('aborted'))));
    const { client } = makeClient(generate);
    const pending = client.generate({ purpose: 'test', prompt: 'hi', signal: controller.signal });
    controller.abort(new Error('shutdown'));
    await expect(pending).rejects.toThrow('shutdown');
  });

  it('treats an empty response as a retryable failure', async () => {
    const generate = vi.fn<RawGenerate>().mockResolvedValueOnce({ text: '' }).mockResolvedValueOnce(ok);
    const { client } = makeClient(generate);
    expect((await client.generate({ purpose: 'test', prompt: 'hi' })).text).toBe('hello');
  });

  it('passes JSON mode and the system instruction to the SDK', async () => {
    const generate = vi.fn<RawGenerate>().mockResolvedValue(ok);
    const { client } = makeClient(generate);
    await client.generate({ purpose: 'test', prompt: 'hi', system: 'rules', json: true });
    expect(generate.mock.calls[0]?.[0].config).toMatchObject({ systemInstruction: 'rules', responseMimeType: 'application/json' });
  });
});

describe('retry policy helpers', () => {
  it.each([
    [429, true],
    [500, true],
    [503, true],
    [408, true],
    [400, false],
    [401, false],
    [403, false],
    [404, false],
  ])('status %i retryable=%s', (status, expected) => {
    expect(isRetryable(apiError(status))).toBe(expected);
  });

  it('retries timeouts and network errors', () => {
    expect(isRetryable(new LlmTimeoutError(10))).toBe(true);
    expect(isRetryable(new TypeError('fetch failed'))).toBe(true);
  });

  it('caps backoff at the maximum', () => {
    expect(backoffDelay(0, 1_000, 30_000, () => 1)).toBe(1_000);
    expect(backoffDelay(10, 1_000, 30_000, () => 1)).toBe(30_000);
    expect(backoffDelay(3, 1_000, 30_000, () => 0)).toBe(4_000);
  });
});
