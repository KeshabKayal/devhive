import type { JobSummary } from 'shared';
import { prNumberFromUrl } from './format';

export type StageKey = 'issue' | 'pr' | 'review' | 'docs';
export type StageState = 'waiting' | 'queued' | 'running' | 'retrying' | 'done' | 'failed' | 'skipped';

export interface Stage {
  key: StageKey;
  label: string;
  state: StageState;
  /** One short line under the state. */
  detail: string;
  href: string | null;
  linkLabel: string | null;
  /** For a running clock. */
  startedAt: string | null;
  /** When its job was accepted; null while the stage has none. */
  createdAt: string | null;
  durationMs: number | null;
  attempts: number;
}

export interface PipelineView {
  stages: Stage[];
  /** connectors[i] links stages[i] → stages[i + 1]; true once the next stage has been handed work. */
  connectors: boolean[];
  /** The run shown, or null when nothing has happened yet. */
  repo: string | null;
  isDemo: boolean;
  hidden: boolean;
  /** Some job of the shown run is queued or running. */
  live: boolean;
  /** When the shown run last finished a job (for "Last run, 5 min ago"); null while live. */
  endedAt: string | null;
}

/** What a running job is doing now ("Calling Gemini"), from its log; null if no log has arrived. */
export type ActivityOf = (job: JobSummary) => string | null;

const WORKING_TEXT: Record<StageKey, string> = {
  issue: 'Reading the issue',
  pr: 'Writing the change',
  review: 'Reviewing the diff',
  docs: 'Writing the changelog',
};

export const RETRYING_TEXT = 'Temporary problem, retrying automatically';
export const WAITING_FOR_WORKER_TEXT = 'Waiting for a worker, your run is saved';
/** A free worker picks a job up within about 2 seconds, so a longer wait needs explaining. */
const WAITING_FOR_WORKER_MS = 15_000;

/** The line under a stage's state; explains a demo that has been queued for a while. */
export function detailAt(stage: Stage, isDemo: boolean, now: number): string {
  const slow =
    isDemo && stage.state === 'queued' && stage.createdAt !== null &&
    now - new Date(stage.createdAt).getTime() > WAITING_FOR_WORKER_MS;
  return slow ? WAITING_FOR_WORKER_TEXT : stage.detail;
}

function stateOf(job: JobSummary): StageState {
  switch (job.status) {
    case 'queued':
      // Back in the queue after a failed attempt (or a deploy): it will run again.
      return job.error ? 'retrying' : 'queued';
    case 'running':
      return 'running';
    case 'succeeded':
      return 'done';
    case 'failed':
      return 'failed';
  }
}

function fromJob(
  key: StageKey,
  label: string,
  job: JobSummary,
  done: { detail: string; linkLabel: string | null },
  activityOf?: ActivityOf,
): Stage {
  const state = stateOf(job);
  const doing = state === 'running' ? (activityOf?.(job) ?? WORKING_TEXT[key]) : '';
  const detail =
    state === 'retrying' ? RETRYING_TEXT
    : state === 'failed' ? (job.error ?? 'Failed')
    : state === 'queued' ? 'Queued'
    : state === 'running' ? (job.attempts > 1 ? `${doing} · attempt ${job.attempts}` : doing)
    : done.detail;
  return {
    key,
    label,
    state,
    detail,
    href: state === 'done' ? job.resultUrl : null,
    linkLabel: state === 'done' && job.resultUrl ? done.linkLabel : null,
    startedAt: job.startedAt,
    createdAt: job.createdAt,
    durationMs: job.durationMs,
    attempts: job.attempts,
  };
}

function waiting(key: StageKey, label: string, detail: string): Stage {
  return { key, label, state: 'waiting', detail, href: null, linkLabel: null, startedAt: null, createdAt: null, durationMs: null, attempts: 0 };
}

const newest = (jobs: readonly JobSummary[]) =>
  [...jobs].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];

const isActive = (j: JobSummary) => j.status === 'queued' || j.status === 'running';

/**
 * The pipeline for the most recent run: Issue → Pull request → Review → Docs.
 * Jobs are linked through the PR: the auto-pr job's result URL names the PR,
 * and review/docs jobs target that PR number in the same repository.
 *
 * The run shown is the one in progress, if any; otherwise the most recent
 * finished run, so a first visit shows real results instead of an empty diagram.
 */
export function buildPipeline(jobs: readonly JobSummary[], triggerLabel = 'devhive', activityOf?: ActivityOf): PipelineView {
  const latest = newest(jobs.filter(isActive)) ?? newest(jobs);
  if (!latest) {
    return {
      stages: [
        waiting('issue', 'Issue', `Label an issue “${triggerLabel}”`),
        waiting('pr', 'Pull request', 'Written by the agent'),
        waiting('review', 'Review', 'Posted on every PR'),
        waiting('docs', 'Docs', 'Written when a PR merges'),
      ],
      connectors: [false, false, false],
      repo: null,
      isDemo: false,
      hidden: false,
      live: false,
      endedAt: null,
    };
  }

  // A job on a repository hidden from public viewers: show its status only.
  const hidden = latest.repo === null;
  const sameRepo = (j: JobSummary) => !hidden && j.repo === latest.repo;

  let autoPr: JobSummary | undefined;
  let prNumber: number | null = null;
  if (latest.type === 'auto-pr') {
    autoPr = latest;
    prNumber = prNumberFromUrl(latest.resultUrl);
  } else {
    prNumber = latest.targetNumber;
    autoPr = prNumber === null ? undefined : jobs.find((j) => j.type === 'auto-pr' && sameRepo(j) && prNumberFromUrl(j.resultUrl) === prNumber);
  }
  const forPr = (type: JobSummary['type']) =>
    prNumber === null ? undefined : newest(jobs.filter((j) => j.type === type && sameRepo(j) && j.targetNumber === prNumber));
  const review = latest.type === 'code-review' ? latest : forPr('code-review');
  const docs = latest.type === 'auto-document' ? latest : forPr('auto-document');

  const repo = latest.repo;
  const issueNumber = autoPr && autoPr.targetNumber ? autoPr.targetNumber : null;

  const issue: Stage = autoPr
    ? {
        ...waiting('issue', 'Issue', ''),
        state: 'done',
        detail: autoPr.source === 'demo' ? 'Demo task' : issueNumber ? `#${issueNumber} labelled` : 'Labelled',
        href: repo && issueNumber ? `https://github.com/${repo}/issues/${issueNumber}` : null,
        linkLabel: repo && issueNumber ? `#${issueNumber}` : null,
      }
    : { ...waiting('issue', 'Issue', 'Not used: the PR was opened by a person'), state: 'skipped' };

  const pr: Stage = autoPr
    ? fromJob('pr', 'Pull request', autoPr, { detail: prNumber ? `PR #${prNumber} opened` : 'Opened', linkLabel: prNumber ? `#${prNumber}` : 'Open' }, activityOf)
    : {
        ...waiting('pr', 'Pull request', ''),
        state: 'done',
        detail: prNumber ? `PR #${prNumber}` : 'Opened',
        href: repo && prNumber ? `https://github.com/${repo}/pull/${prNumber}` : null,
        linkLabel: repo && prNumber ? `#${prNumber}` : null,
      };

  const prOpen = pr.state === 'done';
  const noPr = pr.state === 'failed' ? 'Not reached: no pull request' : null;
  const reviewStage = review
    ? fromJob('review', 'Review', review, { detail: 'Review posted', linkLabel: 'Review' }, activityOf)
    : waiting('review', 'Review', noPr ?? (prOpen ? 'Starts when GitHub reports the PR' : 'Posted on every PR'));
  const docsStage = docs
    ? fromJob('docs', 'Docs', docs, { detail: 'Changelog posted', linkLabel: 'Comment' }, activityOf)
    : waiting('docs', 'Docs', noPr ?? 'Written when the PR merges');

  const runJobs = [autoPr, review, docs, latest].filter((j): j is JobSummary => j !== undefined);
  const live = runJobs.some(isActive);
  const endedAt = live
    ? null
    : (runJobs.map((j) => j.finishedAt ?? j.createdAt).sort().at(-1) ?? null);

  return {
    stages: [issue, pr, reviewStage, docsStage],
    connectors: [Boolean(autoPr), Boolean(review), Boolean(docs)],
    repo,
    isDemo: latest.source === 'demo' || autoPr?.source === 'demo',
    hidden,
    live,
    endedAt,
  };
}
