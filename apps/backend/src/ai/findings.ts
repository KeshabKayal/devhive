import { z } from 'zod';
import { InvalidModelOutputError } from './errors.js';

/**
 * Structured output of the code-review agent.
 *
 * The model returns JSON that is validated here; the Markdown posted to GitHub
 * is rendered from it. The eval harness (eval/) scores the same objects, so what
 * is measured is what ships.
 */

export const FINDING_CATEGORIES = {
  'off-by-one': 'wrong boundary, index, range or page arithmetic',
  'missing-await': 'a promise is used, returned or dropped without waiting for it where the result or ordering matters',
  'sql-injection': 'untrusted input is concatenated into a query',
  'null-access': 'a possibly null, undefined or missing value is used as if it were present',
  'race-condition': 'a check-then-act, lost update or shared-state problem under concurrency',
  'swallowed-error': 'a failure is hidden, ignored or reported as success',
  'wrong-condition': 'a boolean expression, comparison, operator, unit or branch is wrong',
  'resource-leak': 'a connection, handle, timer, listener or lock is not released on every path',
  'missing-authorization': 'an operation does not check that the caller may perform it',
  'broken-caller': 'a changed signature, return value or contract breaks code that uses it, or a call violates the contract of what it calls',
  security: 'any other security problem',
  performance: 'a meaningful performance problem',
  other: 'any other defect',
} as const;

export type FindingCategory = keyof typeof FINDING_CATEGORIES;
const CATEGORY_NAMES = Object.keys(FINDING_CATEGORIES) as [FindingCategory, ...FindingCategory[]];

export const SEVERITIES = ['low', 'medium', 'high'] as const;
export type Severity = (typeof SEVERITIES)[number];

export const MAX_FINDINGS = 30;

export const findingSchema = z.object({
  file: z.string().min(1).max(500),
  line: z.number().int().min(1),
  category: z.enum(CATEGORY_NAMES),
  severity: z.enum(SEVERITIES),
  explanation: z.string().min(1).max(4_000),
  suggestedFix: z.string().max(4_000).optional(),
});
export type Finding = z.infer<typeof findingSchema>;

export const reviewOutputSchema = z.object({
  summary: z.string().min(1).max(4_000),
  positive: z.string().max(2_000),
  findings: z.array(findingSchema).max(MAX_FINDINGS),
});
export type ReviewOutput = z.infer<typeof reviewOutputSchema>;

/** JSON Schema sent to the model so its output is constrained to the shape validated above. */
export const reviewJsonSchema: Record<string, unknown> = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    positive: { type: 'string' },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          file: { type: 'string' },
          line: { type: 'integer' },
          category: { type: 'string', enum: CATEGORY_NAMES },
          severity: { type: 'string', enum: [...SEVERITIES] },
          explanation: { type: 'string' },
          suggestedFix: { type: 'string' },
        },
        required: ['file', 'line', 'category', 'severity', 'explanation'],
      },
    },
  },
  required: ['summary', 'positive', 'findings'],
};

export function parseReviewOutput(raw: string): ReviewOutput {
  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  let json: unknown;
  try {
    json = JSON.parse(cleaned);
  } catch {
    throw new InvalidModelOutputError('not valid JSON');
  }
  const parsed = reviewOutputSchema.safeParse(json);
  if (!parsed.success) {
    throw new InvalidModelOutputError(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  }
  return parsed.data;
}

const SEVERITY_LABEL: Record<Severity, string> = { low: '🟢 Low', medium: '🟡 Medium', high: '🔴 High' };

function worstSeverity(findings: Finding[]): Severity {
  return findings.reduce<Severity>(
    (worst, f) => (SEVERITIES.indexOf(f.severity) > SEVERITIES.indexOf(worst) ? f.severity : worst),
    'low',
  );
}

const oneLine = (s: string) => s.replace(/[\r\n`]+/g, ' ').trim();

/** A fence longer than any backtick run in the text, so model output cannot close the block early. */
function codeBlock(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}\n${text}\n${fence}`;
}

/** The review comment posted on the pull request. The verdict and overall severity follow from the findings. */
export function renderReview(review: ReviewOutput): string {
  const { findings } = review;
  const worst = worstSeverity(findings);
  const verdict = findings.length === 0 ? 'Approve' : worst === 'high' ? 'Request changes' : 'Comment';
  const parts = [`**Overall assessment:** ${verdict}`, review.summary.trim()];

  if (findings.length === 0) {
    parts.push('### Issues\n\nNo issues found.');
  } else {
    const items = findings.map((f, i) => {
      const heading = `${i + 1}. **${SEVERITY_LABEL[f.severity]}** · ${f.category} · \`${oneLine(f.file)}:${f.line}\``;
      const body = [f.explanation.trim()];
      if (f.suggestedFix?.trim()) body.push(`Suggested fix:\n\n${codeBlock(f.suggestedFix.trim())}`);
      return `${heading}\n\n${body.join('\n\n').replace(/^(?=.)/gm, '   ')}`;
    });
    parts.push(`### Issues\n\n${items.join('\n\n')}`);
  }
  if (review.positive.trim()) parts.push(`### What's good\n\n${review.positive.trim()}`);
  parts.push(`**Severity:** ${SEVERITY_LABEL[worst]}`);
  return parts.join('\n\n');
}
