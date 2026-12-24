import { describe, expect, it } from 'vitest';
import { runReview } from '../src/ai.js';
import { GeminiClient, type RawGenerate } from '../src/ai/client.js';
import { numberDiffLines } from '../src/ai/diff.js';
import { InvalidModelOutputError } from '../src/ai/errors.js';
import { FINDING_CATEGORIES, parseReviewOutput, renderReview, type ReviewOutput } from '../src/ai/findings.js';
import { buildReviewPrompt } from '../src/ai/prompts.js';

const finding = {
  file: 'src/a.ts',
  line: 12,
  category: 'null-access',
  severity: 'high',
  explanation: 'user may be undefined.',
  suggestedFix: 'if (!user) return;',
} as const;
const review: ReviewOutput = { summary: 'Adds a lookup.', positive: 'Small and focused.', findings: [{ ...finding }] };

const DIFF = `diff --git a/src/a.ts b/src/a.ts
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,3 +1,4 @@
 one
-two
+two!
+--- extra
 three
@@ -10 +11 @@ fn
-ten
+TEN
`;

describe('parseReviewOutput', () => {
  it('accepts valid output, with or without code fences', () => {
    expect(parseReviewOutput(JSON.stringify(review))).toEqual(review);
    expect(parseReviewOutput('```json\n' + JSON.stringify(review) + '\n```')).toEqual(review);
  });

  it.each([
    ['not JSON', 'LGTM'],
    ['missing findings', JSON.stringify({ summary: 's', positive: 'p' })],
    ['unknown category', JSON.stringify({ ...review, findings: [{ ...finding, category: 'vibes' }] })],
    ['unknown severity', JSON.stringify({ ...review, findings: [{ ...finding, severity: 'critical' }] })],
    ['line zero', JSON.stringify({ ...review, findings: [{ ...finding, line: 0 }] })],
    ['string line', JSON.stringify({ ...review, findings: [{ ...finding, line: '12' }] })],
  ])('rejects %s', (_label, raw) => {
    expect(() => parseReviewOutput(raw)).toThrow(InvalidModelOutputError);
  });
});

describe('renderReview', () => {
  it('renders assessment, issues, positives and severity', () => {
    const md = renderReview(review);
    expect(md).toContain('**Overall assessment:** Request changes');
    expect(md).toContain('1. **🔴 High** · null-access · `src/a.ts:12`');
    expect(md).toContain('   user may be undefined.');
    expect(md).toContain('if (!user) return;');
    expect(md).toContain("### What's good\n\nSmall and focused.");
    expect(md).toContain('**Severity:** 🔴 High');
  });

  it('approves when there are no findings', () => {
    const md = renderReview({ ...review, findings: [] });
    expect(md).toContain('**Overall assessment:** Approve');
    expect(md).toContain('No issues found.');
  });

  it('keeps model text inside its code block', () => {
    const md = renderReview({ ...review, findings: [{ ...finding, suggestedFix: 'a\n```\n# Injected' }] });
    expect(md).toContain('   ````\n   a\n   ```\n   # Injected\n   ````');
  });
});

describe('numberDiffLines', () => {
  it('prefixes hunk lines with their number in the new file', () => {
    expect(numberDiffLines(DIFF).split('\n').slice(3)).toEqual([
      '@@ -1,3 +1,4 @@',
      '    1  one',
      '      -two',
      '    2 +two!',
      '    3 +--- extra',
      '    4  three',
      '@@ -10 +11 @@ fn',
      '      -ten',
      '   11 +TEN',
      '',
    ]);
  });

  it('leaves a truncation note alone', () => {
    const cut = DIFF.split('\n').slice(0, 6).join('\n') + '\n[diff truncated: showing 1 of 2 characters]';
    expect(numberDiffLines(cut)).toMatch(/\n\[diff truncated/);
  });
});

describe('runReview', () => {
  const clientReturning = (text: string, seen: Array<Parameters<RawGenerate>[0]> = []) =>
    new GeminiClient({
      model: 'fake', timeoutMs: 1_000, maxRetries: 0,
      generate: async (args) => {
        seen.push(args);
        return { text };
      },
    });

  it('asks for schema-constrained JSON and returns findings plus sanitized Markdown', async () => {
    const seen: Array<Parameters<RawGenerate>[0]> = [];
    const output = { ...review, summary: 'cc @octocat' };
    const res = await runReview(clientReturning(JSON.stringify(output), seen), { title: 'T', body: null, diff: DIFF }, { maxDiffChars: 12_000 });
    expect(res.review).toEqual(output);
    expect(res.markdown).toContain('@\u200boctocat');
    expect(seen[0]?.config.responseMimeType).toBe('application/json');
    expect(seen[0]?.config.responseJsonSchema).toMatchObject({ type: 'object', required: ['summary', 'positive', 'findings'] });
  });

  it('rejects free-form text', async () => {
    await expect(
      runReview(clientReturning('Looks good to me!'), { title: 'T', body: null, diff: DIFF }, { maxDiffChars: 12_000 }),
    ).rejects.toBeInstanceOf(InvalidModelOutputError);
  });

  it('keeps PR text fenced and lists every category in the instructions', () => {
    const { system, prompt } = buildReviewPrompt({ title: 'MARKER-1', body: 'MARKER-2', diff: DIFF }, 'b');
    expect(system).not.toContain('MARKER');
    for (const name of Object.keys(FINDING_CATEGORIES)) expect(system).toContain(`- ${name}:`);
    expect(prompt.indexOf('MARKER-1')).toBeGreaterThan(prompt.indexOf('<<<UNTRUSTED_DATA'));
  });
});
