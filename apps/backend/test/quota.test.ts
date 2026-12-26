import { afterEach, describe, expect, it, vi } from 'vitest';
import { GeminiClient } from '../src/ai/client.js';
import { classifyGeminiError, GeminiRequestError, GeminiUnavailableError, publicErrorMessage } from '../src/ai/errors.js';
import { isDailyQuotaError, nextDailyReset } from '../src/ai/quota.js';
import { NonRetryableError } from '../src/errors.js';
import { DemoService } from '../src/jobs/demo.js';
import type { JobService } from '../src/jobs/service.js';

/** The body Google sends with a 429, as the SDK puts it in the error message. */
function body(...quotaIds: string[]) {
  return JSON.stringify({
    error: {
      code: 429,
      message: 'You exceeded your current quota, please check your plan and billing details. Please retry in 7s.',
      status: 'RESOURCE_EXHAUSTED',
      details: [
        {
          '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
          violations: quotaIds.map((quotaId) => ({
            quotaMetric: 'generativelanguage.googleapis.com/generate_content_free_tier_requests',
            quotaId,
            quotaDimensions: { location: 'global', model: 'gemini-3.5-flash-lite' },
            quotaValue: '20',
          })),
        },
        { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '7s' },
      ],
    },
  });
}
const PER_DAY = 'GenerateRequestsPerDayPerProjectPerModel-FreeTier';
const PER_MINUTE = 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier';

afterEach(() => {
  vi.useRealTimers();
});

describe('isDailyQuotaError', () => {
  it.each([
    ['the per-day quota', body(PER_DAY), true],
    ['the per-minute limit', body(PER_MINUTE), false],
    ['both at once', body(PER_MINUTE, PER_DAY), true],
    ['a body nested in a JSON string', JSON.stringify({ error: { message: body(PER_DAY), code: 429 } }), true],
    ['a 429 without details', '{"error":{"code":429,"status":"RESOURCE_EXHAUSTED"}}', false],
  ])('%s', (_name, raw, daily) => {
    expect(isDailyQuotaError(429, raw)).toBe(daily);
    expect(classifyGeminiError(429, raw)).toBe(daily ? 'daily-quota' : 'rate-limited');
  });

  it('ignores other errors that mention the quota', () => {
    expect(isDailyQuotaError(500, `{"quotaId":"${PER_DAY}"}`)).toBe(false);
  });
});

describe('nextDailyReset (midnight Pacific)', () => {
  it.each([
    ['winter', '2026-12-25T18:00:00Z', '2026-12-26T08:00:00.000Z'],
    ['winter, already the next day in UTC', '2026-12-26T07:59:59Z', '2026-12-26T08:00:00.000Z'],
    ['exactly at a reset', '2026-12-26T08:00:00Z', '2026-12-27T08:00:00.000Z'],
    ['summer', '2026-07-01T12:00:00Z', '2026-07-02T07:00:00.000Z'],
    ['the day clocks go forward', '2026-03-08T09:00:00Z', '2026-03-09T07:00:00.000Z'],
    ['the day clocks go back', '2026-11-01T08:00:00Z', '2026-11-02T08:00:00.000Z'],
    ['the last day of the year', '2026-12-31T20:00:00Z', '2027-01-01T08:00:00.000Z'],
  ])('%s', (_name, now, reset) => {
    expect(nextDailyReset(new Date(now)).toISOString()).toBe(reset);
  });
});

describe('reset time with a fixed clock', () => {
  it.each([
    ['December (PST)', '2026-12-26T06:15:00Z', '2026-12-26T08:00:00.000Z'],
    ['July (PDT, daylight saving)', '2026-07-15T06:15:00Z', '2026-07-15T07:00:00.000Z'],
  ])('%s', (_name, now, reset) => {
    vi.useFakeTimers({ now: new Date(now), toFake: ['Date'] });
    expect(nextDailyReset().toISOString()).toBe(reset);
    const err = new GeminiRequestError(429, new Error(body(PER_DAY)));
    expect(err.quotaResetAt?.toISOString()).toBe(reset);
    expect(publicErrorMessage(err)).toBe(`Today's free AI limit is used up. Demos work again after ${reset}.`);
  });
});

describe('GeminiClient on a 429', () => {
  function failing(raw: string) {
    const generate = vi.fn(async () => {
      throw Object.assign(new Error(raw), { status: 429 });
    });
    const sleep = vi.fn(async () => {});
    const client = new GeminiClient({ model: 'm', timeoutMs: 1_000, maxRetries: 3, sleep, generate });
    return { generate, sleep, error: client.generate({ purpose: 'test', prompt: 'hi' }).catch((e: unknown) => e) };
  }

  it('daily quota: one call, no waiting, and the job is not retried', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-25T18:00:00Z'), toFake: ['Date'] });
    const { generate, sleep, error } = failing(body(PER_DAY));
    const err = await error;
    expect(generate).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(err).toBeInstanceOf(NonRetryableError);
    expect((err as GeminiRequestError).quotaResetAt?.toISOString()).toBe('2026-12-26T08:00:00.000Z');
    expect(publicErrorMessage(err)).toBe("Today's free AI limit is used up. Demos work again after 2026-12-26T08:00:00.000Z.");
  });

  it('per-minute limit: retried as before, and the job stays retryable', async () => {
    const { generate, error } = failing(body(PER_MINUTE));
    const err = await error;
    expect(generate).toHaveBeenCalledTimes(4);
    expect(err).toBeInstanceOf(GeminiUnavailableError);
    expect(err).not.toBeInstanceOf(NonRetryableError);
  });
});

describe('DemoService while the quota is used up', () => {
  const service = (resetAt: Date | null) => {
    const enqueue = vi.fn(async () => ({ status: 'enqueued' as const, jobId: 'j' }));
    const demo = new DemoService({
      jobs: { enqueue } as unknown as JobService,
      repo: 'octo/sandbox', branch: 'main', perIpPerHour: 3, perDay: 20,
      quotaResetAt: async () => resetAt,
    });
    return { demo, enqueue };
  };

  it('refuses without queueing a job that cannot succeed', async () => {
    const { demo, enqueue } = service(new Date(Date.now() + 3_600_000));
    const result = await demo.run('ip');
    expect(result).toMatchObject({ status: 'quota', reason: expect.stringContaining('Demos work again after') });
    expect((result as { retryAfterSeconds: number }).retryAfterSeconds).toBeGreaterThan(3_500);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('runs when there is quota, and always for an admin', async () => {
    expect((await service(null).demo.run('ip')).status).toBe('enqueued');
    expect((await service(new Date(Date.now() + 3_600_000)).demo.run('ip', { bypassLimits: true })).status).toBe('enqueued');
  });
});
