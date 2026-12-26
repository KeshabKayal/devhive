import type { JobSummary, RunRecording } from 'shared';
import type { LogEntry } from '../useLiveFeed';

/**
 * Replays a saved run (GET /api/demo/recording) in the browser. Everything here
 * comes from that one response: a replay sends no requests and starts no work.
 */

/** Waits longer than this (queueing, the model thinking) are shortened. */
export const MAX_GAP_MS = 2_500;

type Phase = 'queued' | 'running' | 'finished';
type ReplayEvent =
  /** Milliseconds from the start of the replay. */
  | { offset: number; kind: 'job'; job: JobSummary; phase: Phase }
  | { offset: number; kind: 'log'; jobId: string; at: string; message: string };

export type Timeline = ReplayEvent[];

/** "Recorded run, Dec 20, 2026" */
export function recordingLabel(recordedAt: string, locale?: string, timeZone?: string): string {
  const date = new Date(recordedAt).toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric', timeZone });
  return `Recorded run, ${date}`;
}

export function buildTimeline(recording: RunRecording): Timeline {
  const events: Array<{ time: number; event: ReplayEvent }> = [];
  for (const job of recording.jobs) {
    const created = Date.parse(job.createdAt);
    const started = Math.max(created, Date.parse(job.startedAt ?? job.createdAt));
    const finished = Math.max(started, Date.parse(job.finishedAt ?? job.startedAt ?? job.createdAt));
    const add = (time: number, phase: Phase) => events.push({ time, event: { offset: 0, kind: 'job', job, phase } });

    add(created, 'queued');
    add(started, 'running');
    for (const line of recording.logs) {
      if (line.jobId !== job.id) continue;
      // Log times come from the API's clock and job times from the database's: keep lines inside their job.
      const time = Math.min(finished, Math.max(started, Date.parse(line.at)));
      events.push({ time, event: { offset: 0, kind: 'log', ...line } });
    }
    add(finished, 'finished');
  }
  events.sort((a, b) => a.time - b.time); // stable, so lines sent together keep their order

  let offset = 0;
  return events.map(({ time, event }, i) => {
    offset += Math.min(MAX_GAP_MS, time - (events[i - 1]?.time ?? time));
    return { ...event, offset };
  });
}

/** How many events have happened `elapsed` ms into the replay. */
export function eventsDue(timeline: Timeline, elapsed: number): number {
  const next = timeline.findIndex((e) => e.offset > elapsed);
  return next === -1 ? timeline.length : next;
}

const NO_METRICS: JobSummary['metrics'] = {
  model: null, promptTokens: null, completionTokens: null, totalTokens: null, costUsd: null, llmLatencyMs: null,
};

/**
 * What the pipeline and the log show after the first `shown` events. Job times
 * are moved to the replay's own clock so running timers count from zero; log
 * lines keep the time they were recorded.
 */
export function replayView(timeline: Timeline, shown: number, startedAt: number): { jobs: JobSummary[]; logs: LogEntry[] } {
  const jobs = new Map<string, JobSummary>();
  const logs: LogEntry[] = [];
  const at = (offset: number) => new Date(startedAt + offset).toISOString();

  timeline.slice(0, shown).forEach((e, i) => {
    if (e.kind === 'log') {
      logs.push({ id: i + 1, time: new Date(e.at).toLocaleTimeString(), message: e.message, jobId: e.jobId });
      return;
    }
    const before = jobs.get(e.job.id);
    if (e.phase === 'queued') {
      jobs.set(e.job.id, {
        ...e.job, status: 'queued', attempts: 0, error: null, resultUrl: null,
        createdAt: at(e.offset), startedAt: null, finishedAt: null, durationMs: null, metrics: NO_METRICS,
      });
    } else if (before && e.phase === 'running') {
      jobs.set(e.job.id, { ...before, status: 'running', attempts: e.job.attempts, startedAt: at(e.offset) });
    } else if (before) {
      jobs.set(e.job.id, { ...e.job, createdAt: before.createdAt, startedAt: before.startedAt, finishedAt: at(e.offset) });
    }
  });
  return { jobs: [...jobs.values()], logs };
}
