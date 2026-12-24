import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { FINDING_CATEGORIES, type FindingCategory } from '../../apps/backend/src/ai/findings.js';
import { EVAL_DIR } from './cases.js';

/** The answer key. Only the scorer and the report use it; nothing here may reach a prompt. */

const category = z.enum(Object.keys(FINDING_CATEGORIES) as [FindingCategory, ...FindingCategory[]]);

/**
 * Where the evidence is: "local" in the diff; "cross" in a file that imports or is
 * imported by the changed code; "unlinked" in a file with no such link to it.
 */
const evidence = z.enum(['local', 'cross', 'unlinked']);

const bugSchema = z.object({
  name: z.string(),
  kind: z.literal('bug'),
  file: z.string(),
  startLine: z.number().int().min(1),
  endLine: z.number().int().min(1),
  category,
  acceptedCategories: z.array(category).min(1),
  evidence,
  why: z.string().min(1),
});
const cleanSchema = z.object({ name: z.string(), kind: z.literal('clean'), evidence, why: z.string().min(1) });
const answerSchema = z.discriminatedUnion('kind', [bugSchema, cleanSchema]);

export type BugAnswer = z.infer<typeof bugSchema>;
export type Answer = z.infer<typeof answerSchema>;

export function loadAnswers(): Record<string, Answer> {
  return z.record(z.string(), answerSchema).parse(JSON.parse(readFileSync(join(EVAL_DIR, 'answers.json'), 'utf8')));
}
