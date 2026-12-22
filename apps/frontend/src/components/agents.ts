import { FileText, GitPullRequestArrow, ScanSearch, type LucideIcon } from 'lucide-react';
import type { JobSummary, JobType } from 'shared';

/** One name per agent, the same as its pipeline stage, everywhere on the page. */
export const AGENTS: Record<JobType, { label: string; icon: LucideIcon }> = {
  'auto-pr': { label: 'Pull request', icon: GitPullRequestArrow },
  'code-review': { label: 'Review', icon: ScanSearch },
  'auto-document': { label: 'Docs', icon: FileText },
};

export type DisplayStatus = 'queued' | 'running' | 'retrying' | 'done' | 'failed';

/** A job back in the queue with an error is waiting for an automatic retry. */
export function displayStatus(job: Pick<JobSummary, 'status' | 'error'>): DisplayStatus {
  if (job.status === 'queued') return job.error ? 'retrying' : 'queued';
  if (job.status === 'succeeded') return 'done';
  return job.status;
}

export const STATUS_LABEL: Record<DisplayStatus, string> = {
  queued: 'Queued',
  running: 'Running',
  retrying: 'Retrying',
  done: 'Done',
  failed: 'Failed',
};

/** "octo/sandbox#14", "demo task", or "private repository" when hidden from public viewers. */
export function targetOf(job: Pick<JobSummary, 'repo' | 'targetNumber' | 'source' | 'type'>): { repo: string | null; ref: string } {
  if (!job.repo) return { repo: null, ref: 'Private repository' };
  if (job.source === 'demo' && job.type === 'auto-pr') return { repo: job.repo, ref: 'demo task' };
  return { repo: job.repo, ref: job.targetNumber ? `#${job.targetNumber}` : '' };
}
