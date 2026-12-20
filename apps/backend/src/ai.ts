import { GeminiClient, type GenerateRequest } from './ai/client.js';
import {
  buildAutoPrPrompt,
  buildDocumentationPrompt,
  buildReviewPrompt,
  parseAutoPrOutput,
  sanitizeComment,
  truncateDiff,
  type AutoPrOutput,
  type IssueInput,
  type PullRequestInput,
} from './ai/prompts.js';

let client: GeminiClient | null = null;
let maxDiffChars = 12_000;

/** Called once at startup with the validated configuration. */
export function configureAI(options: {
  apiKey: string;
  model: string;
  timeoutMs: number;
  maxRetries: number;
  maxDiffChars: number;
}): void {
  client = GeminiClient.fromApiKey(options.apiKey, {
    model: options.model,
    timeoutMs: options.timeoutMs,
    maxRetries: options.maxRetries,
  });
  maxDiffChars = options.maxDiffChars;
}

/** Test hook: use a pre-built client (e.g. one with a fake transport). */
export function setAIClient(c: GeminiClient, options: { maxDiffChars?: number } = {}): void {
  client = c;
  if (options.maxDiffChars) maxDiffChars = options.maxDiffChars;
}

/** Per-call options threaded through from the job: cancellation + metrics. */
export type CallOptions = Pick<GenerateRequest, 'signal' | 'onCall'>;

function requireClient(): GeminiClient {
  if (!client) throw new Error('AI client not configured: call configureAI() at startup');
  return client;
}

export type AutoPRResult = AutoPrOutput;

/** Auto-PR Engineer: issue → one file + PR title/body (validated, not yet path-checked). */
export async function generateCodeForIssue(issue: IssueInput, call: CallOptions): Promise<AutoPRResult> {
  const { system, prompt } = buildAutoPrPrompt(issue);
  const res = await requireClient().generate({ purpose: 'auto-pr', system, prompt, json: true, temperature: 0.2, ...call });
  return parseAutoPrOutput(res.text);
}

/** AI Code Reviewer: PR + diff → Markdown review. */
export async function reviewPullRequest(pr: PullRequestInput, call: CallOptions): Promise<string> {
  const { system, prompt } = buildReviewPrompt({ ...pr, diff: truncateDiff(pr.diff, maxDiffChars) });
  const res = await requireClient().generate({ purpose: 'code-review', system, prompt, temperature: 0.2, ...call });
  return sanitizeComment(res.text);
}

/** Auto-Documenter: merged PR + diff → changelog/README notes. */
export async function generateDocumentation(pr: PullRequestInput, call: CallOptions): Promise<string> {
  const { system, prompt } = buildDocumentationPrompt({ ...pr, diff: truncateDiff(pr.diff, maxDiffChars) });
  const res = await requireClient().generate({ purpose: 'auto-document', system, prompt, temperature: 0.3, ...call });
  return sanitizeComment(res.text);
}
