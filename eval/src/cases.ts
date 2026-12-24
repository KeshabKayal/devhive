import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

/**
 * Loads what the reviewer may see: PR text, diff and repository files.
 * The answers live in answers.json and are loaded only by answers.ts.
 */

export const EVAL_DIR = fileURLToPath(new URL('..', import.meta.url));
export const FIXTURES_DIR = join(EVAL_DIR, 'fixtures');

export const SPLITS = ['dev', 'heldout'] as const;
export type Split = (typeof SPLITS)[number];

const prSchema = z.object({ title: z.string().min(1), body: z.string().min(1) });
const splitSchema = z.object({ dev: z.array(z.string()), heldout: z.array(z.string()) });

export interface EvalCase {
  id: string;
  title: string;
  body: string;
  diff: string;
  /** Path → content of the repository after the change. */
  after: Map<string, string>;
}

export function readTree(root: string): Map<string, string> {
  const files = new Map<string, string>();
  if (!existsSync(root)) return files;
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files.set(relative(root, path).split(sep).join('/'), readFileSync(path, 'utf8'));
  }
  return new Map([...files].sort(([a], [b]) => (a < b ? -1 : 1)));
}

export function loadCase(id: string): EvalCase {
  const dir = join(FIXTURES_DIR, id);
  const pr = prSchema.parse(JSON.parse(readFileSync(join(dir, 'pr.json'), 'utf8')));
  return { id, ...pr, diff: readFileSync(join(dir, 'change.diff'), 'utf8'), after: readTree(join(dir, 'after')) };
}

export function loadSplits(): Record<Split, string[]> {
  return splitSchema.parse(JSON.parse(readFileSync(join(EVAL_DIR, 'split.json'), 'utf8')));
}
