import type { JobType, WebhookPayload } from 'shared';

/** Map a GitHub event + payload to the agent job it should start, if any. */
export function resolveJobType(event: string, payload: WebhookPayload): JobType | null {
  const { action, issue, pull_request } = payload;

  if (event === 'issues' && issue && (action === 'opened' || action === 'assigned' || action === 'labeled')) {
    return 'auto-pr';
  }
  if (event === 'pull_request' && pull_request) {
    if (!pull_request.merged && (action === 'opened' || action === 'synchronize' || action === 'reopened')) {
      return 'code-review';
    }
    if (action === 'closed' && pull_request.merged) return 'auto-document';
  }
  return null;
}

/**
 * Key identifying one logical unit of work. A second job with the same key is
 * refused while the first is queued, running or has succeeded, so:
 * - issues "opened" + "assigned" (+ "labeled") start at most one auto-pr;
 * - a review runs once per pushed head commit;
 * - a merged PR is documented once.
 */
export function dedupeKeyFor(type: JobType, payload: WebhookPayload): string | null {
  const repo = payload.repository.full_name.toLowerCase();
  switch (type) {
    case 'auto-pr':
      return payload.issue ? `auto-pr:${repo}#${payload.issue.number}` : null;
    case 'code-review':
      return payload.pull_request
        ? `code-review:${repo}#${payload.pull_request.number}@${payload.pull_request.head?.sha ?? 'unknown'}`
        : null;
    case 'auto-document':
      return payload.pull_request ? `auto-document:${repo}#${payload.pull_request.number}` : null;
  }
}

export function targetNumberFor(payload: WebhookPayload): number | null {
  return payload.issue?.number ?? payload.pull_request?.number ?? null;
}
