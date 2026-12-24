import type { JobStatus, JobType } from 'shared';
import type { LogEntry } from '../useLiveFeed';

/**
 * Turns the flat live log into one view per job and attempt.
 *
 * The API streams agent progress as plain lines ("[auto-pr] PR created: …").
 * Model output is echoed line by line with a three-space indent, capped at
 * 60 lines, and without blank lines. This parser rebuilds the generated file,
 * the review text and the links from those lines. It only reads what the API
 * already sends; nothing here changes the protocol.
 */

export interface LinkRef {
  label: string;
  url: string;
}

export interface AttemptView {
  attempt: number;
  /** Issue or PR title the agent is working on. */
  title: string | null;
  /** Latest progress line, as the API wrote it. */
  step: string | null;
  /** What the agent is doing now, in a few words ("Reading the diff"), or null if unknown. */
  activity: string | null;
  file: string | null;
  prTitle: string | null;
  /** Generated code (auto-pr). */
  code: string[];
  /** Review or documentation Markdown (code-review, auto-document). */
  markdown: string[];
  /** Lines the API left out of the echo ("… 12 more lines"). */
  omittedLines: number;
  links: LinkRef[];
  error: string | null;
  /** The path guard refused the file the model picked. */
  refused: string | null;
  /** The attempt found the result of an earlier one instead of redoing it. */
  reused: boolean;
}

export interface JobLogGroup {
  jobId: string;
  type: JobType | null;
  attempts: AttemptView[];
  /** Every raw line of the job, in order. */
  lines: LogEntry[];
  /** id of the newest line, for ordering groups. */
  lastLineId: number;
}

const PREFIX = /^\[(auto-pr|code-review|auto-document)\] ?([\s\S]*)$/;
// Emoji the API puts in front of some lines. The dashboard uses its own icons instead.
const LEADING_SYMBOLS = /^(?:(?:\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}]|\uFE0F|\u200D)+\s*)+/u;

export function stripSymbols(text: string): string {
  return text.replace(LEADING_SYMBOLS, '');
}

export function splitLine(message: string): { type: JobType | null; body: string } {
  const m = PREFIX.exec(message);
  return m ? { type: m[1] as JobType, body: m[2] } : { type: null, body: message };
}

function newAttempt(attempt: number): AttemptView {
  return {
    attempt,
    title: null,
    step: null,
    activity: null,
    file: null,
    prTitle: null,
    code: [],
    markdown: [],
    omittedLines: 0,
    links: [],
    error: null,
    refused: null,
    reused: false,
  };
}

function applyLine(view: AttemptView, type: JobType | null, body: string): void {
  // Echoed model output: three spaces, then the line (its own indentation kept).
  if (body.startsWith('   ')) {
    const content = body.slice(3);
    const omitted = /^… (\d+) more lines$/.exec(content);
    if (omitted) view.omittedLines = Number(omitted[1]);
    else if (type === 'auto-pr') view.code.push(content);
    else view.markdown.push(content);
    return;
  }

  const text = stripSymbols(body.trim());
  let m: RegExpExecArray | null;
  if ((m = /^ERROR: ([\s\S]*)$/.exec(text))) {
    view.error = m[1];
    return;
  }
  if ((m = /^Analyzing issue: "(.*)"$/.exec(text)) || (m = /^(?:Reviewing|Documenting merged) PR: "(.*)"$/.exec(text))) {
    view.title = m[1];
  } else if ((m = /^File: (.+)$/.exec(text))) {
    view.file = m[1];
  } else if ((m = /^PR Title: (.+)$/.exec(text))) {
    view.prTitle = m[1];
  } else if ((m = /^PR created: (\S+)$/.exec(text))) {
    view.links.push({ label: 'Pull request', url: m[1] });
  } else if ((m = /^File committed: (\S+)$/.exec(text))) {
    view.links.push({ label: 'Commit', url: m[1] });
  } else if ((m = /^Posted: (\S+)$/.exec(text))) {
    view.links.push({ label: type === 'auto-document' ? 'Docs comment' : 'Review', url: m[1] });
  } else if ((m = /^Already done by an earlier attempt: (\S+)$/.exec(text))) {
    view.reused = true;
    view.links.push({ label: 'Earlier result', url: m[1] });
  } else if ((m = /^Refused to write "(.*)": (.*)$/.exec(text))) {
    view.refused = `${m[1]}: ${m[2]}`;
  }
  view.step = text.replace(/\.\.\.$/, '…');
  view.activity = describeStep(text, type) ?? view.activity;
}

/**
 * A progress line from the API → what the agent is doing, in a few words.
 * Matches the messages in apps/backend/src/agents.ts; unknown lines give null,
 * so the previous activity stays.
 */
export function describeStep(text: string, type: JobType | null): string | null {
  if (/^Fetching issue|^Fetched issue|^Could not fetch issue|^Analyzing issue/.test(text)) return 'Reading the issue';
  if (/^Fetching diff|^Fetched diff|^Could not fetch diff|^Reviewing PR|^Documenting merged PR/.test(text)) return 'Reading the diff';
  if (/^Found .+ related snippet|^Could not load related code/.test(text)) return 'Reading related code';
  if (/^Calling Gemini/.test(text)) return 'Calling Gemini';
  if (/^File: |^PR Title: /.test(text)) return 'Checking the change';
  if (/^Refused to write/.test(text)) return 'Refused an unsafe file';
  if (/^Creating branch|^Branch created|^Branch already exists/.test(text)) return 'Creating a branch';
  if (/^Pushing |^File committed/.test(text)) return 'Committing the file';
  if (/^Opening pull request|^PR created|^A PR already exists/.test(text)) return 'Opening the pull request';
  if (/^Posting review/.test(text)) return 'Posting the review';
  if (/^Posting documentation/.test(text)) return 'Posting the changelog';
  if (/^Posted: /.test(text)) return type === 'auto-document' ? 'Posting the changelog' : 'Posting the review';
  if (/^Already done by an earlier attempt/.test(text)) return 'Reusing the earlier result';
  if (/^Job completed/.test(text)) return 'Finishing';
  return null;
}

export function groupLogs(logs: readonly LogEntry[]): { groups: JobLogGroup[]; system: LogEntry[] } {
  const byJob = new Map<string, JobLogGroup>();
  const system: LogEntry[] = [];

  for (const entry of logs) {
    if (!entry.jobId) {
      system.push(entry);
      continue;
    }
    const { type, body } = splitLine(entry.message);
    let group = byJob.get(entry.jobId);
    if (!group) {
      group = { jobId: entry.jobId, type, attempts: [], lines: [], lastLineId: entry.id };
      byJob.set(entry.jobId, group);
    }
    group.type ??= type;
    group.lines.push(entry);
    group.lastLineId = entry.id;

    const started = /^Agent initialized \(attempt (\d+)\)/.exec(body);
    if (started) {
      group.attempts.push(newAttempt(Number(started[1])));
      continue;
    }
    if (group.attempts.length === 0) group.attempts.push(newAttempt(1));
    applyLine(group.attempts[group.attempts.length - 1], type, body);
  }

  const groups = [...byJob.values()].sort((a, b) => b.lastLineId - a.lastLineId);
  return { groups, system };
}

/**
 * How to present an attempt's error. A failed attempt that will be retried is
 * not an error for the visitor; only the final failure is.
 * - temporary: a later attempt exists, or the job went back to the queue
 * - final: the job failed for good
 * - pending: the worker has not decided yet (the job update is a moment behind the log)
 */
export function errorOutcome(
  status: JobStatus | undefined,
  attempt: number,
  latestAttempt: number,
): 'temporary' | 'final' | 'pending' {
  if (attempt < latestAttempt) return 'temporary';
  if (status === 'queued') return 'temporary';
  if (status === 'failed') return 'final';
  if (status === 'running' || status === undefined) return 'pending';
  return 'final';
}

/** Extension → highlighter language. Only JS/TS get highlighted; anything else is shown plain. */
export function languageFor(file: string | null): 'typescript' | 'plain' {
  return file && /\.(?:[cm]?[jt]sx?)$/i.test(file) ? 'typescript' : 'plain';
}
