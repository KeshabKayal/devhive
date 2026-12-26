/**
 * Gemini failures reach anonymous dashboard visitors (live log, agent status,
 * job card). They must see a short message, never the raw API error JSON;
 * the full error stays in the server logs.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueueJob, WsMessage } from 'shared';

const sent: WsMessage[] = [];
vi.mock('../src/ws.js', () => ({ broadcast: (m: WsMessage) => void sent.push(m) }));
vi.mock('../src/github.js', () => ({
  isGitHubConfigured: () => false,
  getIssueDetails: vi.fn(),
  getPullRequestDiff: vi.fn(),
  postIssueComment: vi.fn(),
  postPRReview: vi.fn(),
  createBranch: vi.fn(),
  createOrUpdateFile: vi.fn(),
  createPullRequest: vi.fn(),
  findOpenPullRequest: vi.fn(async () => null),
  findReviewWithMarker: vi.fn(async () => null),
  findCommentWithMarker: vi.fn(async () => null),
  jobMarker: (id: string) => `<!-- devhive-job:${id} -->`,
}));

const { GeminiClient } = await import('../src/ai/client.js');
const { classifyGeminiError, GeminiRequestError, GeminiUnavailableError, GEMINI_PUBLIC_MESSAGES, publicErrorMessage } =
  await import('../src/ai/errors.js');
const { NonRetryableError } = await import('../src/errors.js');
const { setAIClient } = await import('../src/ai.js');
const { runAgentJob } = await import('../src/agents.js');

/** Shaped like the @google/genai ApiError: a status and the raw response body in the message. */
function sdkError(code: number, status: string, message: string, reason?: string) {
  const body = { error: { code, message, status, ...(reason ? { details: [{ reason }] } : {}) } };
  return Object.assign(new Error(JSON.stringify(body)), { status: code });
}

const cases = {
  'model-unavailable': sdkError(404, 'NOT_FOUND', 'models/gemini-2.5-flash-lite is not found for API version v1beta, or is not supported for generateContent.'),
  'rate-limited': sdkError(429, 'RESOURCE_EXHAUSTED', 'You exceeded your current quota, please check your plan and billing details.'),
  'unsupported-location': sdkError(400, 'FAILED_PRECONDITION', 'User location is not supported for the API use.'),
  'invalid-key': sdkError(400, 'INVALID_ARGUMENT', 'API key not valid. Please pass a valid API key.', 'API_KEY_INVALID'),
} as const;

function client(error: Error, maxRetries = 0) {
  return new GeminiClient({
    model: 'gemini-test', timeoutMs: 1_000, maxRetries,
    sleep: async () => {},
    generate: async () => {
      throw error;
    },
  });
}

describe('classifyGeminiError', () => {
  for (const [kind, err] of Object.entries(cases)) {
    it(`recognises ${kind}`, () => {
      expect(classifyGeminiError(err.status, err.message)).toBe(kind);
    });
  }

  it('treats 403 PERMISSION_DENIED as a key problem and anything else as "other"', () => {
    expect(classifyGeminiError(403, '{"error":{"status":"PERMISSION_DENIED"}}')).toBe('invalid-key');
    expect(classifyGeminiError(500, '{"error":{"status":"INTERNAL"}}')).toBe('other');
    expect(classifyGeminiError(undefined, 'fetch failed')).toBe('other');
  });
});

describe('GeminiClient errors', () => {
  it.each(['model-unavailable', 'unsupported-location', 'invalid-key'] as const)(
    '%s fails at once with a short public message and keeps the raw error',
    async (kind) => {
      const raw = cases[kind];
      const err = await client(raw, 3).generate({ purpose: 'test', prompt: 'hi' }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(GeminiRequestError);
      expect(err).toBeInstanceOf(NonRetryableError); // no point retrying the job
      expect((err as InstanceType<typeof GeminiRequestError>).kind).toBe(kind);
      expect(publicErrorMessage(err)).toBe(GEMINI_PUBLIC_MESSAGES[kind]);
      expect((err as Error).message).toContain(raw.message); // full detail for the server log
      expect((err as Error).cause).toBe(raw);
    },
  );

  it('a 429 that outlasts the retries is "rate-limited" and the job stays retryable', async () => {
    const err = await client(cases['rate-limited'], 2).generate({ purpose: 'test', prompt: 'hi' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GeminiUnavailableError);
    expect(err).not.toBeInstanceOf(NonRetryableError);
    expect(publicErrorMessage(err)).toBe(GEMINI_PUBLIC_MESSAGES['rate-limited']);
    expect((err as Error).message).toMatch(/unavailable after 3 attempts: .*RESOURCE_EXHAUSTED/);
  });

  it('leaves DevHive\'s own error messages as they are', () => {
    expect(publicErrorMessage(new NonRetryableError('path guard rejected "package.json"'))).toBe('path guard rejected "package.json"');
  });
});

describe('what dashboard visitors see when Gemini fails', () => {
  const job: QueueJob = {
    id: '9a1c2e4a-0000-4000-8000-0000000000bb', type: 'auto-pr', source: 'demo', attempt: 1, createdAt: new Date().toISOString(),
    payload: {
      action: 'labeled',
      repository: { name: 'sandbox', full_name: 'octo/sandbox', clone_url: '', default_branch: 'main' },
      sender: { login: 'octocat', id: 1 },
      issue: { number: 7, title: 'Add a helper', body: '', labels: [{ name: 'devhive' }], assignees: [] },
    },
  };

  beforeEach(() => {
    sent.length = 0;
  });

  it('daily quota: the log and status say when demos work again', async () => {
    const raw = sdkError(429, 'RESOURCE_EXHAUSTED', 'You exceeded your current quota.');
    raw.message = raw.message.replace('"status"', '"details":[{"violations":[{"quotaId":"GenerateRequestsPerDayPerProjectPerModel-FreeTier"}]}],"status"');
    setAIClient(client(raw, 3));
    await expect(runAgentJob(job, { signal: new AbortController().signal, onLlmCall: async () => {} })).rejects.toBeInstanceOf(NonRetryableError);

    const expected = /^Today's free AI limit is used up\. Demos work again after \d{4}-\d\d-\d\dT0[78]:00:00\.000Z\.$/;
    expect(sent).toContainEqual(expect.objectContaining({ type: 'agent:status', data: expect.objectContaining({ status: 'ERROR', message: expect.stringMatching(expected) }) }));
    expect(JSON.stringify(sent)).not.toContain('quotaId');
  });

  for (const [kind, raw] of Object.entries(cases)) {
    it(`${kind}: the log and status show the short message, not the API's JSON`, async () => {
      setAIClient(client(raw));
      await expect(runAgentJob(job, { signal: new AbortController().signal, onLlmCall: async () => {} })).rejects.toThrow();

      const text = sent.map((m) => (m.type === 'log' ? m.data : m.type === 'agent:status' ? m.data.message : '')).join('\n');
      const expected = GEMINI_PUBLIC_MESSAGES[kind as keyof typeof cases];
      expect(text).toContain(`ERROR: ${expected}`);
      expect(sent).toContainEqual(expect.objectContaining({ type: 'agent:status', data: expect.objectContaining({ status: 'ERROR', message: expected }) }));
      expect(text).not.toContain('{"error"');
      expect(text).not.toContain(raw.message);
    });
  }
});
