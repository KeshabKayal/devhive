import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RawGenerate } from '../../apps/backend/src/ai/client.js';
import { loadAnswers } from '../src/answers.js';
import { loadCase, loadSplits, type EvalCase } from '../src/cases.js';
import { promptHash, reviewCase, runCases, type RecordedOutcome } from '../src/runner.js';
import { Pacer, parseRateLimit, QuotaExhaustedError, type TransportOptions } from '../src/transport.js';

const settings = { model: 'fake', maxDiffChars: 12_000, contextTokens: 0 };
const good = {
  text: JSON.stringify({ summary: 's', positive: 'p', findings: [] }),
  usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 17 },
};
const sample: EvalCase = {
  id: 'sample', title: 'T', body: 'B', after: new Map(),
  diff: 'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-a\n+b\n',
};
const apiError = (status: number, message = `HTTP ${status}`) => Object.assign(new Error(message), { status });
const PER_MINUTE = '{"error":{"details":[{"quotaId":"GenerateRequestsPerMinutePerProjectPerModel-FreeTier"},{"retryDelay":"7s"}]}}';
const PER_DAY = '{"error":{"details":[{"quotaId":"GenerateRequestsPerDayPerProjectPerModel-FreeTier"},{"retryDelay":"7s"}]}}';

let cacheDir: string;
let slept: number[];
let clock: number;
const sleep = async (ms: number) => {
  slept.push(ms);
  clock += ms;
};
const transport = (generate: RawGenerate): TransportOptions => ({
  generate, cacheDir, sleep, timeoutMs: 1_000, pacer: new Pacer(60_000, sleep, () => clock),
});

beforeEach(() => {
  cacheDir = mkdtempSync(join(tmpdir(), 'eval-cache-'));
  slept = [];
  clock = 0;
});
afterEach(() => rmSync(cacheDir, { recursive: true, force: true }));

describe('cache', () => {
  it('asks the model once per case and run, and replays tokens and latency', async () => {
    const generate = vi.fn<RawGenerate>().mockResolvedValue(good);
    const first = await reviewCase(sample, 0, settings, transport(generate));
    const again = await reviewCase(sample, 0, settings, transport(generate));
    expect(generate).toHaveBeenCalledTimes(1);
    expect(first).toMatchObject({ cached: false, promptTokens: 10, totalTokens: 17 });
    expect(again).toEqual({ ...first, cached: true });

    await reviewCase(sample, 1, settings, transport(generate));
    await reviewCase(sample, 0, { ...settings, model: 'other' }, transport(generate));
    expect(generate).toHaveBeenCalledTimes(3);
  });

  it('ignores a damaged cache file', async () => {
    const generate = vi.fn<RawGenerate>().mockResolvedValue(good);
    await reviewCase(sample, 0, settings, transport(generate));
    writeFileSync(join(cacheDir, readdirSync(cacheDir)[0]!), '{"text":');
    await reviewCase(sample, 0, settings, transport(generate));
    expect(generate).toHaveBeenCalledTimes(2);
  });
});

describe('rate limits and errors', () => {
  it('reads per-day and per-minute limits', () => {
    expect(parseRateLimit(PER_DAY)).toEqual({ kind: 'daily' });
    expect(parseRateLimit(PER_MINUTE)).toEqual({ kind: 'wait', ms: 8_000 });
    expect(parseRateLimit(JSON.stringify({ error: { message: PER_MINUTE } }))).toEqual({ kind: 'wait', ms: 8_000 });
    expect(parseRateLimit('slow down')).toEqual({ kind: 'wait', ms: 60_000 });
  });

  it('spaces requests evenly', async () => {
    const pacer = new Pacer(30, sleep, () => clock);
    await pacer.turn();
    await pacer.turn();
    await pacer.turn();
    expect(clock).toBe(4_000);
  });

  it('waits out a per-minute limit', async () => {
    const generate = vi.fn<RawGenerate>().mockRejectedValueOnce(apiError(429, PER_MINUTE)).mockResolvedValueOnce(good);
    await reviewCase(sample, 0, settings, transport(generate));
    expect(slept).toEqual([8_000]);
  });

  it('retries server errors but not bad requests', async () => {
    const flaky = vi.fn<RawGenerate>().mockRejectedValueOnce(apiError(503)).mockResolvedValueOnce(good);
    await reviewCase(sample, 0, settings, transport(flaky));
    expect(flaky).toHaveBeenCalledTimes(2);
    const denied = vi.fn<RawGenerate>().mockRejectedValue(apiError(400));
    await expect(reviewCase(sample, 1, settings, transport(denied))).rejects.toThrow('400');
    expect(denied).toHaveBeenCalledTimes(1);
  });

  it('stops on a daily limit and resumes without repeating finished cases', async () => {
    const cases = ['a', 'b', 'c', 'd'].map((id) => ({ ...sample, id, title: id }));
    let budget = 3;
    const limited = vi.fn<RawGenerate>(async () => {
      if (budget-- <= 0) throw apiError(429, PER_DAY);
      return good;
    });
    const go = () => runCases({ cases, runs: 2, concurrency: 1, review: (c, run) => reviewCase(c, run, settings, transport(limited)) });
    await expect(go()).rejects.toBeInstanceOf(QuotaExhaustedError);
    expect(limited).toHaveBeenCalledTimes(4);

    budget = 100;
    const passes = await go();
    expect(limited).toHaveBeenCalledTimes(4 + 5);
    expect(passes.map((pass) => pass.map((o) => [o.caseId, o.run]))).toEqual([
      [['a', 0], ['b', 0], ['c', 0], ['d', 0]],
      [['a', 1], ['b', 1], ['c', 1], ['d', 1]],
    ]);
  });

  it('records an answer that breaks the schema instead of failing the eval', async () => {
    const outcome = await reviewCase(sample, 0, settings, transport(async () => ({ ...good, text: 'LGTM' })));
    expect(outcome).toMatchObject({ invalidOutput: true, findings: [], totalTokens: 17 } satisfies Partial<RecordedOutcome>);
  });
});

describe('prompts', () => {
  it('never contain the answer key or the case id', async () => {
    const answers = loadAnswers();
    const { dev, heldout } = loadSplits();
    for (const id of [...dev, ...heldout]) {
      let sent = '';
      await reviewCase(loadCase(id), 0, { ...settings, contextTokens: 3_000 }, transport(async (request) => {
        sent = JSON.stringify(request);
        return good;
      }));
      expect(sent).toContain(JSON.stringify(loadCase(id).title).slice(1, -1));
      for (const secret of [id, answers[id]!.why, 'acceptedCategories', 'heldout']) expect(sent).not.toContain(secret);
    }
  });

  it('are unchanged from the saved baseline when context is off', async () => {
    expect(await promptHash(settings)).toBe('576a20c73a38');
    expect(await promptHash({ ...settings, contextTokens: 3_000 })).not.toBe('576a20c73a38');
  });

  it('have a stable hash', async () => {
    expect(await promptHash(settings)).toBe(await promptHash(settings));
    expect(await promptHash(settings)).toMatch(/^[0-9a-f]{12}$/);
  });
});
