import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JobSummary, RunRecording } from 'shared';
import { groupLogs } from './logModel';
import { buildPipeline } from './pipeline';
import { buildTimeline, eventsDue, MAX_GAP_MS, recordingLabel, replayView } from './replay';

const t = (seconds: number) => new Date(Date.UTC(2026, 11, 20, 10, 0, seconds)).toISOString();
const metrics = { model: 'gemini', promptTokens: 1, completionTokens: 2, totalTokens: 3, costUsd: null, llmLatencyMs: 4 };
const pr: JobSummary = {
  id: 'pr', type: 'auto-pr', source: 'demo', repo: 'octo/sandbox', targetNumber: 0, status: 'succeeded', attempts: 1, error: null,
  resultUrl: 'https://github.com/octo/sandbox/pull/14', createdAt: t(0), startedAt: t(1), finishedAt: t(30), durationMs: 29_000, metrics,
};
const review: JobSummary = {
  ...pr, id: 'review', type: 'code-review', source: 'webhook', targetNumber: 14,
  resultUrl: 'https://github.com/octo/sandbox/pull/14#pullrequestreview-1', createdAt: t(32), startedAt: t(33), finishedAt: t(40), durationMs: 7_000,
};
const recording: RunRecording = {
  recordedAt: t(0),
  jobs: [pr, review],
  logs: [
    { jobId: 'pr', at: t(0), message: '[auto-pr] Agent initialized (attempt 1).' }, // API clock a second behind the database
    { jobId: 'pr', at: t(20), message: '[auto-pr] 📁 File: src/a.ts' },
    { jobId: 'pr', at: t(20), message: '[auto-pr]    export const a = 1;' },
    { jobId: 'review', at: t(34), message: '[code-review] Agent initialized (attempt 1).' },
    { jobId: 'review', at: t(99), message: '[code-review]    Looks good.' }, // after the job's end
  ],
};
const START = Date.parse('2026-12-26T12:00:00Z');

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('recordingLabel', () => {
  it('names the date of the run', () => {
    expect(recordingLabel(recording.recordedAt, 'en-US', 'UTC')).toBe('Recorded run, Dec 20, 2026');
  });
});

describe('buildTimeline', () => {
  const timeline = buildTimeline(recording);

  it('keeps the order of the run, with every line inside its job', () => {
    expect(timeline.map((e) => (e.kind === 'job' ? `${e.job.id} ${e.phase}` : e.message.replace(/^\[.*?\]\s*/, '')))).toEqual([
      'pr queued', 'pr running', 'Agent initialized (attempt 1).', '📁 File: src/a.ts', 'export const a = 1;', 'pr finished',
      'review queued', 'review running', 'Agent initialized (attempt 1).', 'Looks good.', 'review finished',
    ]);
  });

  it('shortens long waits and never goes back in time', () => {
    const gaps = timeline.map((e, i) => e.offset - (timeline[i - 1]?.offset ?? 0));
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...gaps)).toBe(MAX_GAP_MS);
  });
});

describe('replayView', () => {
  const timeline = buildTimeline(recording);
  const pipelineAt = (shown: number) => buildPipeline(replayView(timeline, shown, START).jobs);

  it('plays the pipeline from queued to done', () => {
    expect(eventsDue(timeline, 0)).toBe(1);
    expect(pipelineAt(1).stages[1]!.state).toBe('queued');
    expect(pipelineAt(2).stages[1]!.state).toBe('running');
    expect(pipelineAt(6).stages.map((s) => s.state)).toEqual(['done', 'done', 'waiting', 'waiting']);
    expect(pipelineAt(8).stages[2]!.state).toBe('running');
    expect(pipelineAt(timeline.length).stages.map((s) => s.state)).toEqual(['done', 'done', 'done', 'waiting']);
  });

  it('does not give the result away early, and counts time from the start of the replay', () => {
    const [running] = replayView(timeline, 2, START).jobs;
    expect(running).toMatchObject({ status: 'running', resultUrl: null, durationMs: null, finishedAt: null, startedAt: new Date(START + 1_000).toISOString() });
    const [done] = replayView(timeline, 6, START).jobs;
    expect(done).toMatchObject({ status: 'succeeded', resultUrl: pr.resultUrl, durationMs: 29_000, metrics });
  });

  it('feeds the run log like a live run', () => {
    const { groups } = groupLogs(replayView(timeline, timeline.length, START).logs);
    expect(groups.map((g) => g.jobId)).toEqual(['review', 'pr']);
    expect(groups[1]!.attempts[0]).toMatchObject({ file: 'src/a.ts', code: ['export const a = 1;'] });
    expect(groups[0]!.attempts[0]!.markdown).toEqual(['Looks good.']);
  });

  it('works without saved logs', () => {
    const bare = buildTimeline({ ...recording, logs: [] });
    const view = replayView(bare, bare.length, START);
    expect(view.logs).toEqual([]);
    expect(view.jobs.map((j) => j.status)).toEqual(['succeeded', 'succeeded']);
  });

  it('sends no requests', () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const again = buildTimeline(recording);
    for (let i = 0; i <= again.length; i++) replayView(again, i, START);
    expect(fetch).not.toHaveBeenCalled();
  });
});
