import { createHash } from 'node:crypto';
import { runReview } from '../../apps/backend/src/ai.js';
import { GeminiClient, type RawGenerate } from '../../apps/backend/src/ai/client.js';
import { InvalidModelOutputError } from '../../apps/backend/src/ai/errors.js';
import type { ReviewOutput } from '../../apps/backend/src/ai/findings.js';
import { buildReviewContext, type ContextSnippet } from '../../apps/backend/src/review/context.js';
import type { EvalCase } from './cases.js';
import type { CaseOutcome } from './score.js';
import { cachingTransport, QuotaExhaustedError, type TransportOptions } from './transport.js';

/** Pacing waits happen inside the call, so the client's own timeout must not fire; the transport has one per request. */
const CLIENT_TIMEOUT_MS = 24 * 60 * 60 * 1000;

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

export interface ReviewSettings {
  model: string;
  maxDiffChars: number;
  /** Token budget for repository context; 0 reviews the diff alone. */
  contextTokens: number;
}

export interface RecordedOutcome extends CaseOutcome {
  run: number;
  cached: boolean;
  /** Where the related code came from, as "relation file symbol". */
  context: string[];
  review: Pick<ReviewOutput, 'summary'> | null;
}

/** Review one case through the production code path. */
export async function reviewCase(
  evalCase: EvalCase,
  run: number,
  settings: ReviewSettings,
  transport: TransportOptions,
): Promise<RecordedOutcome> {
  const context = settings.contextTokens > 0 ? await caseContext(evalCase, settings.contextTokens) : [];
  let latencyMs = 0;
  let cached = false;
  const usage = { promptTokens: 0, totalTokens: 0 };
  const llm = new GeminiClient({
    model: settings.model,
    timeoutMs: CLIENT_TIMEOUT_MS,
    maxRetries: 0,
    generate: cachingTransport(transport, run, (info) => ({ latencyMs, cached } = info)),
  });
  const base = () => ({
    caseId: evalCase.id, run, cached, latencyMs, ...usage,
    context: context.map((s) => `${s.relation} ${s.file} ${s.symbol}`),
  });
  try {
    const { review } = await runReview(llm, { title: evalCase.title, body: evalCase.body, diff: evalCase.diff, context }, {
      maxDiffChars: settings.maxDiffChars,
      boundary: sha256(evalCase.id).slice(0, 16),
      onCall: (call) => {
        usage.promptTokens = call.promptTokens ?? 0;
        usage.totalTokens = call.totalTokens ?? 0;
      },
    });
    return { ...base(), findings: review.findings, invalidOutput: false, review: { summary: review.summary } };
  } catch (err) {
    if (err instanceof InvalidModelOutputError) return { ...base(), findings: [], invalidOutput: true, review: null };
    throw quotaCause(err) ?? err;
  }
}

/** What production fetches from GitHub, taken from the fixture's "after" tree. */
export function caseContext(evalCase: EvalCase, maxTokens: number): Promise<ContextSnippet[]> {
  return buildReviewContext(evalCase.diff, {
    paths: [...evalCase.after.keys()],
    read: async (paths) => new Map(paths.flatMap((path) => {
      const text = evalCase.after.get(path);
      return text === undefined ? [] : [[path, text] as const];
    })),
  }, { maxTokens });
}

function quotaCause(err: unknown): QuotaExhaustedError | null {
  for (let e = err; e instanceof Error; e = e.cause) if (e instanceof QuotaExhaustedError) return e;
  return null;
}

/** Every case × run, a few at a time. The first error stops new work; finished answers stay in the cache. */
export async function runCases(options: {
  cases: EvalCase[];
  runs: number;
  concurrency: number;
  review: (evalCase: EvalCase, run: number) => Promise<RecordedOutcome>;
  onProgress?: (done: number, total: number) => void;
}): Promise<RecordedOutcome[][]> {
  const { cases, runs, concurrency, review, onProgress } = options;
  const tasks = Array.from({ length: runs }, (_, run) => cases.map((evalCase) => ({ evalCase, run }))).flat();
  const results: RecordedOutcome[] = new Array(tasks.length);
  let next = 0;
  let done = 0;
  let failure: { error: unknown } | null = null;

  const worker = async () => {
    while (!failure && next < tasks.length) {
      const index = next++;
      const { evalCase, run } = tasks[index]!;
      try {
        results[index] = await review(evalCase, run);
        onProgress?.(++done, tasks.length);
      } catch (error) {
        failure ??= { error };
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  if (failure) throw (failure as { error: unknown }).error;
  return Array.from({ length: runs }, (_, run) => results.slice(run * cases.length, (run + 1) * cases.length));
}

/** Identifies the instructions, schema, generation settings and data layout sent to the model, for a fixed sample PR. */
export async function promptHash(settings: ReviewSettings): Promise<string> {
  let sent = '';
  const capture: RawGenerate = async ({ contents, config: { abortSignal: _signal, ...config } }) => {
    sent = JSON.stringify([contents, config]);
    return { text: JSON.stringify({ summary: '-', positive: '', findings: [] }) };
  };
  const llm = new GeminiClient({ model: 'capture', timeoutMs: 10_000, maxRetries: 0, generate: capture });
  const diff = 'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-a\n+b\n';
  const context: ContextSnippet[] =
    settings.contextTokens > 0 ? [{ file: 'b.ts', startLine: 1, relation: 'usage', symbol: 'b', code: '    1 b' }] : [];
  await runReview(llm, { title: 'title', body: 'body', diff, context }, { maxDiffChars: settings.maxDiffChars, boundary: 'boundary' });
  return sha256(sent).slice(0, 12);
}
