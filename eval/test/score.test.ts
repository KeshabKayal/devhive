import { describe, expect, it } from 'vitest';
import type { Finding } from '../../apps/backend/src/ai/findings.js';
import type { Answer } from '../src/answers.js';
import { catches, percentile, scoreCase, scoreRun, summarize, type CaseOutcome } from '../src/score.js';

const bug: Answer = {
  name: 'x', kind: 'bug', file: 'src/a.ts', startLine: 10, endLine: 12,
  category: 'missing-await', acceptedCategories: ['missing-await', 'swallowed-error'], evidence: 'local', why: 'w',
};
const outside: Answer = { ...bug, evidence: 'cross' };
const clean: Answer = { name: 'y', kind: 'clean', evidence: 'local', why: 'w' };
const finding = (overrides: Partial<Finding> = {}): Finding => ({
  file: 'src/a.ts', line: 11, category: 'missing-await', severity: 'high', explanation: 'e', ...overrides,
});
const outcome = (caseId: string, findings: Finding[], overrides: Partial<CaseOutcome> = {}): CaseOutcome => ({
  caseId, findings, invalidOutput: false, latencyMs: 100, promptTokens: 10, totalTokens: 20, ...overrides,
});

describe('catches', () => {
  it.each([
    [6, false],
    [7, true],
    [10, true],
    [12, true],
    [15, true],
    [16, false],
  ])('line %i with range 10-12: %s', (line, expected) => {
    expect(catches(finding({ line }), bug)).toBe(expected);
  });

  it('needs the right file, tolerating only prefix differences', () => {
    expect(catches(finding({ file: 'src/b.ts' }), bug)).toBe(false);
    expect(catches(finding({ file: 'a.ts' }), bug)).toBe(false);
    for (const file of ['./src/a.ts', 'b/src/a.ts', 'src\\a.ts']) expect(catches(finding({ file }), bug)).toBe(true);
  });

  it('needs an accepted category', () => {
    expect(catches(finding({ category: 'swallowed-error' }), bug)).toBe(true);
    expect(catches(finding({ category: 'other' }), bug)).toBe(false);
  });

  it('never matches a clean PR', () => {
    expect(catches(finding(), clean)).toBe(false);
  });
});

describe('scoreCase', () => {
  it('counts everything but the catch as a false positive', () => {
    expect(scoreCase([finding(), finding({ line: 40 }), finding({ file: 'src/b.ts' })], bug)).toEqual({ caught: true, located: true, falsePositives: 2 });
  });

  it('does not penalize reporting the planted bug twice', () => {
    expect(scoreCase([finding(), finding({ line: 12, category: 'swallowed-error' })], bug).falsePositives).toBe(0);
  });

  it('treats the right place with a wrong category as a miss and a false positive', () => {
    expect(scoreCase([finding({ category: 'performance' })], bug)).toEqual({ caught: false, located: true, falsePositives: 1 });
  });

  it('handles empty reviews and clean PRs', () => {
    expect(scoreCase([], bug)).toEqual({ caught: false, located: false, falsePositives: 0 });
    expect(scoreCase([], clean)).toEqual({ caught: null, located: null, falsePositives: 0 });
    expect(scoreCase([finding(), finding()], clean)).toEqual({ caught: null, located: null, falsePositives: 2 });
  });
});

describe('percentile', () => {
  it('uses the nearest rank', () => {
    const values = [50, 10, 40, 20, 30];
    expect([percentile(values, 50), percentile(values, 95), percentile(values, 1)]).toEqual([30, 50, 10]);
    expect(percentile([7], 95)).toBe(7);
    expect(percentile([], 50)).toBe(0);
  });
});

describe('scoreRun', () => {
  const answers = { a: bug, b: outside, c: clean, d: clean };

  it('computes every metric', () => {
    const metrics = scoreRun(
      [
        outcome('a', [finding()], { latencyMs: 100, totalTokens: 1 }),
        outcome('b', [finding({ category: 'other' })], { latencyMs: 200, totalTokens: 2 }),
        outcome('c', [finding(), finding()], { latencyMs: 300, totalTokens: 3 }),
        outcome('d', [], { latencyMs: 400, totalTokens: 4, invalidOutput: true }),
      ],
      answers,
    );
    expect(metrics).toEqual({
      catchRate: 0.5, catchRateLocal: 1, catchRateOutsideDiff: 0, locatedRate: 1,
      falsePositivesPerPr: 0.75, cleanPrsWithFindings: 0.5, invalidOutputs: 1,
      latencyP50Ms: 200, latencyP95Ms: 400, tokensP50: 2, tokensP95: 4,
    });
  });

  it('refuses a case without an answer', () => {
    expect(() => scoreRun([outcome('zzz', [])], answers)).toThrow('No answer for zzz');
  });
});

describe('summarize', () => {
  it('reports mean and range over runs', () => {
    const run = (n: number) => scoreRun([outcome('a', n ? [finding()] : [])], { a: bug });
    expect(summarize([run(1), run(0), run(1), run(0)]).catchRate).toEqual({ mean: 0.5, min: 0, max: 1 });
    expect(() => summarize([])).toThrow();
  });
});
