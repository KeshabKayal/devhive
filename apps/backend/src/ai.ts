import { GeminiClient, type GenerateRequest } from './ai/client.js';
import { parseReviewOutput, renderReview, reviewJsonSchema, type ReviewOutput } from './ai/findings.js';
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
let contextTokens = 0;

/** Called once at startup with the validated configuration. */
export function configureAI(options: {
  apiKey: string;
  model: string;
  timeoutMs: number;
  maxRetries: number;
  maxDiffChars: number;
  /** Token budget for repository context in reviews; 0 reviews the diff alone. */
  reviewContextTokens?: number;
}): void {
  client = GeminiClient.fromApiKey(options.apiKey, {
    model: options.model,
    timeoutMs: options.timeoutMs,
    maxRetries: options.maxRetries,
  });
  maxDiffChars = options.maxDiffChars;
  contextTokens = options.reviewContextTokens ?? 0;
}

/** 0 when repository context is switched off. */
export const reviewContextTokens = (): number => contextTokens;

/** Test hook: use a pre-built client (e.g. one with a fake transport). */
export function setAIClient(c: GeminiClient, options: { maxDiffChars?: number; reviewContextTokens?: number } = {}): void {
  client = c;
  contextTokens = options.reviewContextTokens ?? 0;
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

export interface ReviewResult {
  review: ReviewOutput;
  /** The review rendered for GitHub. */
  markdown: string;
}

/**
 * PR + diff → validated findings and the Markdown rendered from them.
 * Both the live agent and the eval harness (eval/) go through this function.
 */
export async function runReview(
  llm: GeminiClient,
  pr: PullRequestInput,
  options: CallOptions & { maxDiffChars: number; /** Fixed data boundary, for reproducible prompts. */ boundary?: string },
): Promise<ReviewResult> {
  const { maxDiffChars: limit, boundary, ...call } = options;
  const { system, prompt } = buildReviewPrompt({ ...pr, diff: truncateDiff(pr.diff, limit) }, boundary);
  const res = await llm.generate({
    purpose: 'code-review',
    system,
    prompt,
    jsonSchema: reviewJsonSchema,
    temperature: 0.2,
    ...call,
  });
  const review = parseReviewOutput(res.text);
  return { review, markdown: sanitizeComment(renderReview(review)) };
}

/** AI Code Reviewer: PR + diff → Markdown review. */
export async function reviewPullRequest(pr: PullRequestInput, call: CallOptions): Promise<string> {
  return (await runReview(requireClient(), pr, { maxDiffChars, ...call })).markdown;
}

/** Auto-Documenter: merged PR + diff → changelog/README notes. */
export async function generateDocumentation(pr: PullRequestInput, call: CallOptions): Promise<string> {
  const { system, prompt } = buildDocumentationPrompt({ ...pr, diff: truncateDiff(pr.diff, maxDiffChars) });
  const res = await requireClient().generate({ purpose: 'auto-document', system, prompt, temperature: 0.3, ...call });
  return sanitizeComment(res.text);
}
