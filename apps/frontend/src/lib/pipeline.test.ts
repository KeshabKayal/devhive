import { describe, expect, it } from 'vitest';
import type { JobSummary } from 'shared';
import { buildPipeline, detailAt, RETRYING_TEXT, WAITING_FOR_WORKER_TEXT } from './pipeline';
import { formatDuration, formatElapsed, prNumberFromUrl } from './format';

const metrics = { model: null, promptTokens: null, completionTokens: null, totalTokens: null, costUsd: null, llmLatencyMs: null };
let t = 0;
const job = (over: Partial<JobSummary>): JobSummary => ({
  id: `job-${++t}`,
  type: 'auto-pr',
  source: 'demo',
  repo: 'octo/sandbox',
  targetNumber: null,
  status: 'queued',
  attempts: 0,
  error: null,
  resultUrl: null,
  createdAt: new Date(Date.UTC(2026, 11, 22, 12, 0, t)).toISOString(),
  startedAt: null,
  finishedAt: null,
  durationMs: null,
  metrics,
  ...over,
});

const states = (jobs: JobSummary[]) => buildPipeline(jobs).stages.map((s) => s.state);

describe('detailAt', () => {
  const pr = (over: Partial<JobSummary>) => {
    const j = job(over);
    const view = buildPipeline([j]);
    return (seconds: number) => detailAt(view.stages[1], view.isDemo, new Date(j.createdAt).getTime() + seconds * 1000);
  };

  it('says the run is saved once a demo has waited more than 15 seconds', () => {
    const at = pr({ status: 'queued' });
    expect(at(1)).toBe('Queued');
    expect(at(15)).toBe('Queued');
    expect(at(16)).toBe('Waiting for a worker, your run is saved');
  });

  it('leaves other states and non-demo runs alone', () => {
    expect(pr({ status: 'running', attempts: 1, startedAt: new Date().toISOString() })(60)).not.toBe(WAITING_FOR_WORKER_TEXT);
    expect(pr({ status: 'queued', attempts: 1, error: 'busy' })(60)).toBe(RETRYING_TEXT);
    expect(pr({ status: 'queued', source: 'webhook' })(60)).toBe('Queued');
  });
});

describe('buildPipeline', () => {
  it('shows every stage waiting before anything has run', () => {
    const view = buildPipeline([], 'devhive');
    expect(view.stages.map((s) => s.state)).toEqual(['waiting', 'waiting', 'waiting', 'waiting']);
    expect(view.stages[0].detail).toContain('devhive');
    expect(view.connectors).toEqual([false, false, false]);
  });

  it('follows a demo run from PR to review through the PR number', () => {
    const pr = job({ type: 'auto-pr', status: 'succeeded', attempts: 1, resultUrl: 'https://github.com/octo/sandbox/pull/14', durationMs: 5200 });
    expect(states([pr])).toEqual(['done', 'done', 'waiting', 'waiting']);

    const review = job({ type: 'code-review', source: 'webhook', status: 'running', attempts: 1, targetNumber: 14, startedAt: new Date().toISOString() });
    const view = buildPipeline([pr, review]);
    expect(view.stages.map((s) => s.state)).toEqual(['done', 'done', 'running', 'waiting']);
    expect(view.stages[1]).toMatchObject({ href: 'https://github.com/octo/sandbox/pull/14', linkLabel: '#14', detail: 'PR #14 opened' });
    expect(view.connectors).toEqual([true, true, false]);
    expect(view.isDemo).toBe(true);
  });

  it('does not link a review on another PR or repo', () => {
    const pr = job({ status: 'succeeded', resultUrl: 'https://github.com/octo/sandbox/pull/14' });
    const other = job({ type: 'code-review', source: 'webhook', repo: 'octo/other', targetNumber: 14, status: 'succeeded' });
    const view = buildPipeline([other, pr]);
    // newest job is `other` (created later), which has no matching auto-pr in its repo
    expect(view.stages.map((s) => s.state)).toEqual(['skipped', 'done', 'done', 'waiting']);
    expect(view.repo).toBe('octo/other');
  });

  it('says a failed attempt that will be retried is temporary, not an error', () => {
    const retrying = job({ status: 'queued', attempts: 1, error: 'The AI service is busy (rate limit reached). Please try again in a minute.' });
    const view = buildPipeline([retrying]);
    expect(view.stages[1]).toMatchObject({ state: 'retrying', detail: RETRYING_TEXT });

    const failed = { ...retrying, status: 'failed' as const, attempts: 3, error: 'The AI model is unavailable right now. Please try again later.' };
    const view2 = buildPipeline([failed]);
    expect(view2.stages[1]).toMatchObject({ state: 'failed', detail: failed.error });
    expect(view2.stages[2].detail).toBe('Not reached: no pull request');
  });

  it('shows a hidden repository as status only, with no links', () => {
    const hidden = job({ type: 'code-review', repo: null, targetNumber: null, status: 'running', source: 'webhook' });
    const view = buildPipeline([hidden]);
    expect(view.hidden).toBe(true);
    expect(view.stages.every((s) => s.href === null)).toBe(true);
    expect(view.stages[2].state).toBe('running');
  });
});

describe('format', () => {
  it('formats durations and clocks', () => {
    expect(formatDuration(null)).toBe('—');
    expect(formatDuration(4200)).toBe('4.2s');
    expect(formatDuration(42_000)).toBe('42s');
    expect(formatDuration(185_000)).toBe('3m 05s');
    expect(formatElapsed(7_900)).toBe('0:07');
    expect(formatElapsed(3_723_000)).toBe('1:02:03');
  });
  it('reads PR numbers from GitHub URLs', () => {
    expect(prNumberFromUrl('https://github.com/o/r/pull/14#pullrequestreview-1')).toBe(14);
    expect(prNumberFromUrl('https://github.com/o/r/commit/abc')).toBeNull();
    expect(prNumberFromUrl(null)).toBeNull();
  });
});

describe('which run the pipeline shows', () => {
  const at = (min: number) => new Date(Date.UTC(2026, 11, 22, 12, min)).toISOString();

  it('shows the last finished run, with its links and when it ended, when nothing is running', () => {
    const pr = job({ type: 'auto-pr', source: 'webhook', targetNumber: 11, status: 'succeeded', resultUrl: 'https://github.com/octo/sandbox/pull/12', createdAt: at(0), finishedAt: at(1) });
    const review = job({ type: 'code-review', source: 'webhook', targetNumber: 12, status: 'succeeded', resultUrl: 'https://github.com/octo/sandbox/pull/12#pullrequestreview-1', createdAt: at(2), finishedAt: at(3) });
    const view = buildPipeline([pr, review]);
    expect(view.live).toBe(false);
    expect(view.endedAt).toBe(at(3));
    expect(view.stages.map((s) => s.href)).toEqual([
      'https://github.com/octo/sandbox/issues/11',
      'https://github.com/octo/sandbox/pull/12',
      'https://github.com/octo/sandbox/pull/12#pullrequestreview-1',
      null,
    ]);
  });

  it('prefers a run in progress over a newer finished job', () => {
    const running = job({ type: 'auto-pr', status: 'running', startedAt: at(5), createdAt: at(5) });
    const newerDone = job({ type: 'auto-document', repo: 'octo/other', targetNumber: 3, status: 'succeeded', createdAt: at(6), finishedAt: at(7) });
    const view = buildPipeline([running, newerDone]);
    expect(view.live).toBe(true);
    expect(view.endedAt).toBeNull();
    expect(view.repo).toBe('octo/sandbox');
    expect(view.stages[1].state).toBe('running');
  });

  it('says what a running stage is doing, from its log, or a sensible default', () => {
    const running = job({ type: 'auto-pr', status: 'running', attempts: 1, startedAt: at(5) });
    expect(buildPipeline([running], 'devhive', () => 'Calling Gemini').stages[1].detail).toBe('Calling Gemini');
    expect(buildPipeline([running]).stages[1].detail).toBe('Writing the change');
    const retried = { ...running, attempts: 2 };
    expect(buildPipeline([retried], 'devhive', () => 'Reading the issue').stages[1].detail).toBe('Reading the issue · attempt 2');
  });
});
