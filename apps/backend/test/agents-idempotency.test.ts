/**
 * A job interrupted by a deploy is retried on the new container. The retry must
 * not repeat GitHub writes the first attempt already made.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueueJob } from 'shared';

vi.mock('../src/github.js', () => ({
  isGitHubConfigured: () => true,
  getIssueDetails: vi.fn(async () => ({ title: 'Add a helper', body: 'Please add src/utils/sum.ts', comments: [] })),
  repositoryFiles: vi.fn(),
  getPullRequestDiff: vi.fn(async () => 'diff --git a/src/a.ts b/src/a.ts\n+export const a = 1;'),
  postIssueComment: vi.fn(async () => 'https://github.com/octo/sandbox/pull/11#issuecomment-new'),
  postPRReview: vi.fn(async () => 'https://github.com/octo/sandbox/pull/11#pullrequestreview-new'),
  createBranch: vi.fn(async () => {}),
  createOrUpdateFile: vi.fn(async () => 'https://github.com/octo/sandbox/commit/abc'),
  createPullRequest: vi.fn(async () => ({ number: 12, url: 'https://github.com/octo/sandbox/pull/12' })),
  findOpenPullRequest: vi.fn(async () => null),
  findReviewWithMarker: vi.fn(async () => null),
  findCommentWithMarker: vi.fn(async () => null),
  jobMarker: (id: string) => `<!-- devhive-job:${id} -->`,
}));

const github = await import('../src/github.js');
const { runAgentJob } = await import('../src/agents.js');
const { setAIClient } = await import('../src/ai.js');
const { GeminiClient } = await import('../src/ai/client.js');

const JOB_ID = '9a1c2e4a-0000-4000-8000-0000000000aa';
const MARKER = `<!-- devhive-job:${JOB_ID} -->`;
const repository = { name: 'sandbox', full_name: 'octo/sandbox', clone_url: '', default_branch: 'main' };
const sender = { login: 'octocat', id: 1 };
const pull_request = { number: 11, title: 'Add a', body: null, head: { ref: 'f', sha: 'abc' }, base: { ref: 'main' }, merged: false, diff_url: '' };

const reviewJob = (attempt: number, type: QueueJob['type'] = 'code-review'): QueueJob => ({
  id: JOB_ID, type, source: 'webhook', attempt, createdAt: new Date().toISOString(),
  payload: { action: 'opened', repository, sender, pull_request },
});
const autoPrJob = (attempt: number): QueueJob => ({
  id: JOB_ID, type: 'auto-pr', source: 'webhook', attempt, createdAt: new Date().toISOString(),
  payload: { action: 'labeled', repository, sender, issue: { number: 7, title: 'Add a helper', body: '', labels: [{ name: 'devhive' }], assignees: [] } },
});
const ctx = () => ({ signal: new AbortController().signal, onLlmCall: async () => {} });

let modelCalls = 0;
beforeEach(() => {
  vi.clearAllMocks();
  modelCalls = 0;
  setAIClient(new GeminiClient({
    model: 'fake', timeoutMs: 1_000, maxRetries: 0,
    generate: async ({ config }) => {
      modelCalls++;
      if (config.responseJsonSchema) return { text: JSON.stringify({ summary: 'Looks good.', positive: 'Small.', findings: [] }) };
      return config.responseMimeType === 'application/json'
        ? { text: JSON.stringify({ filename: 'src/utils/sum.ts', code: 'export const sum = (a: number, b: number) => a + b;', prTitle: 'feat: add sum', prBody: 'Adds sum.' }) }
        : { text: '**Assessment:** looks good.' };
    },
  }));
});

describe('code review / documentation retries', () => {
  it('tags what it posts with the job marker', async () => {
    await runAgentJob(reviewJob(1), ctx());
    expect(vi.mocked(github.postPRReview).mock.calls[0]?.[3]).toContain(MARKER);
    await runAgentJob(reviewJob(1, 'auto-document'), ctx());
    expect(vi.mocked(github.postIssueComment).mock.calls[0]?.[3]).toContain(MARKER);
  });

  it('does not post a second review when an earlier attempt already did', async () => {
    vi.mocked(github.findReviewWithMarker).mockResolvedValueOnce('https://github.com/octo/sandbox/pull/11#pullrequestreview-old');
    const result = await runAgentJob(reviewJob(2), ctx());
    expect(result.resultUrl).toBe('https://github.com/octo/sandbox/pull/11#pullrequestreview-old');
    expect(github.findReviewWithMarker).toHaveBeenCalledWith('octo', 'sandbox', 11, MARKER);
    expect(github.postPRReview).not.toHaveBeenCalled();
    expect(modelCalls).toBe(0); // and no tokens spent
  });

  it('does not post a second documentation comment', async () => {
    vi.mocked(github.findCommentWithMarker).mockResolvedValueOnce('https://github.com/octo/sandbox/pull/11#issuecomment-old');
    const result = await runAgentJob(reviewJob(2, 'auto-document'), ctx());
    expect(result.resultUrl).toContain('issuecomment-old');
    expect(github.postIssueComment).not.toHaveBeenCalled();
  });
});

describe('auto-pr retries', () => {
  it('returns the PR an earlier attempt opened instead of regenerating', async () => {
    vi.mocked(github.findOpenPullRequest).mockResolvedValueOnce('https://github.com/octo/sandbox/pull/12');
    const result = await runAgentJob(autoPrJob(2), ctx());
    expect(result.resultUrl).toBe('https://github.com/octo/sandbox/pull/12');
    expect(github.findOpenPullRequest).toHaveBeenCalledWith('octo', 'sandbox', 'devhive/issue-7');
    expect(github.createOrUpdateFile).not.toHaveBeenCalled();
    expect(github.createPullRequest).not.toHaveBeenCalled();
    expect(modelCalls).toBe(0);
  });

  it('reports the existing PR (not the commit) if the PR already exists mid-run', async () => {
    vi.mocked(github.createPullRequest).mockRejectedValueOnce(new Error('Validation Failed: A pull request already exists for octo:devhive/issue-7.'));
    vi.mocked(github.findOpenPullRequest).mockResolvedValueOnce('https://github.com/octo/sandbox/pull/12');
    const result = await runAgentJob(autoPrJob(1), ctx());
    expect(result.resultUrl).toBe('https://github.com/octo/sandbox/pull/12');
  });

  it('opens a PR tagged with the job marker on a first attempt', async () => {
    const result = await runAgentJob(autoPrJob(1), ctx());
    expect(result.resultUrl).toBe('https://github.com/octo/sandbox/pull/12');
    expect(github.findOpenPullRequest).not.toHaveBeenCalled();
    expect(vi.mocked(github.createPullRequest).mock.calls[0]?.[3]).toContain(MARKER);
  });
});
