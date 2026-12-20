import type { AgentStatusUpdate, JobSummary } from 'shared';

/**
 * What anonymous dashboard visitors may see. Only the configured demo
 * repository is public; anything else (if the token can reach other repos)
 * is shown as status only: no repository name, links, errors or output.
 */
export function isPublicRepo(repo: string | null | undefined, demoRepo: string | undefined): boolean {
  return Boolean(repo && demoRepo && repo.toLowerCase() === demoRepo.toLowerCase());
}

export function redactJob(job: JobSummary): JobSummary {
  return {
    ...job,
    repo: null,
    targetNumber: null,
    resultUrl: null,
    error: job.error ? 'failed (details hidden)' : null,
  };
}

export function publicJobView(job: JobSummary, demoRepo: string | undefined): JobSummary {
  return isPublicRepo(job.repo, demoRepo) ? job : redactJob(job);
}

export function redactStatus(update: AgentStatusUpdate): AgentStatusUpdate {
  const generic: Record<AgentStatusUpdate['status'], string> = {
    IDLE: 'Idle',
    WORKING: 'Working on a private repository',
    SUCCESS: 'Completed',
    ERROR: 'Failed',
  };
  return { ...update, message: generic[update.status] };
}
