import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { loadAnswers, type BugAnswer } from '../src/answers.js';
import { FIXTURES_DIR, loadCase, loadSplits, readTree } from '../src/cases.js';

const ids = readdirSync(FIXTURES_DIR).sort();
const answers = loadAnswers();
const splits = loadSplits();
const bugs = Object.entries(answers).filter((entry): entry is [string, BugAnswer] => entry[1].kind === 'bug');

/** New-file line numbers covered by the diff's hunks, per file. */
function diffLines(diff: string): Map<string, Set<number>> {
  const files = new Map<string, Set<number>>();
  let current = new Set<number>();
  for (const line of diff.split('\n')) {
    const file = /^\+\+\+ b\/(.+)$/.exec(line);
    if (file) files.set(file[1]!, (current = new Set()));
    const hunk = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk) for (let i = 0; i < Number(hunk[2] ?? 1); i++) current.add(Number(hunk[1]) + i);
  }
  return files;
}

describe('fixture set', () => {
  it('has 40 bugs and 12 clean PRs, split 16+4 / 24+8', () => {
    const count = (list: string[]) => ({
      bug: list.filter((id) => answers[id]?.kind === 'bug').length,
      clean: list.filter((id) => answers[id]?.kind === 'clean').length,
    });
    expect(Object.keys(answers).sort()).toEqual(ids);
    expect([...splits.dev, ...splits.heldout].sort()).toEqual(ids);
    expect(count(splits.dev)).toEqual({ bug: 16, clean: 4 });
    expect(count(splits.heldout)).toEqual({ bug: 24, clean: 8 });
  });

  it('covers every requested category in both splits, with at least 15 bugs needing another file', () => {
    const categories = [
      'broken-caller', 'missing-authorization', 'missing-await', 'null-access', 'off-by-one',
      'race-condition', 'resource-leak', 'sql-injection', 'swallowed-error', 'wrong-condition',
    ];
    for (const split of [splits.dev, splits.heldout]) {
      const covered = new Set(bugs.filter(([id]) => split.includes(id)).map(([, a]) => a.category));
      expect([...covered].sort()).toEqual(categories);
    }
    expect(bugs.filter(([, a]) => a.evidence !== 'local').length).toBeGreaterThanOrEqual(15);
  });

  it('places every answer on lines shown in the diff, with its own category accepted', () => {
    for (const [id, a] of bugs) {
      const lines = diffLines(loadCase(id).diff).get(a.file);
      expect(lines?.has(a.startLine) && lines.has(a.endLine), `${id} ${a.file}:${a.startLine}-${a.endLine}`).toBe(true);
      expect(a.endLine).toBeGreaterThanOrEqual(a.startLine);
      expect(a.acceptedCategories).toContain(a.category);
    }
  });

  it('has no text that gives the answer away', () => {
    const hints = /\b(bugs?|buggy|fixme|todo|xxx|hack|vulnerab\w*|insecure|unsafe|race condition|injection|leaks?|off.by.one|oops|broken|wrong|mistake|planted|eval)\b/i;
    for (const id of ids) {
      const { title, body, after } = loadCase(id);
      const before = readTree(join(FIXTURES_DIR, id, 'before'));
      for (const text of [title, body, ...after.keys(), ...after.values(), ...before.values()]) {
        expect(hints.exec(text)?.[0], id).toBeUndefined();
      }
    }
  });
});

describe('fixture files', () => {
  it('has diffs that match before and after', { timeout: 60_000 }, () => {
    for (const id of ids) {
      const { stdout } = spawnSync(
        'git',
        ['-c', 'core.autocrlf=false', '-c', 'core.abbrev=7', '-c', 'diff.algorithm=myers', 'diff', '--no-index', '--no-color', '--no-ext-diff', 'before', 'after'],
        { cwd: join(FIXTURES_DIR, id), encoding: 'utf8' },
      );
      const expected = stdout.replace(/^(diff --git |--- |\+\+\+ ).*$/gm, (header) => header.replace(/( [ab])\/(?:before|after)\//g, '$1/'));
      expect(loadCase(id).diff, id).toBe(expected);
    }
  });

  it('compiles before and after in strict mode', { timeout: 60_000 }, () => {
    const files = ids.flatMap((id) =>
      ['before', 'after'].flatMap((side) =>
        [...readTree(join(FIXTURES_DIR, id, side)).keys()].filter((p) => p.endsWith('.ts')).map((p) => join(FIXTURES_DIR, id, side, p)),
      ),
    );
    const program = ts.createProgram(files, {
      target: ts.ScriptTarget.ES2023,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      types: ['node'],
    });
    const errors = ts.getPreEmitDiagnostics(program).map((d) => `${d.file?.fileName}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
    expect(errors).toEqual([]);
  });
});
