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
