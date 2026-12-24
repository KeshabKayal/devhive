import { describe, expect, it, vi } from 'vitest';
import { buildReviewContext, changedLines, resolveImport, type RepoFiles } from '../src/review/context.js';

function repo(files: Record<string, string>): RepoFiles & { read: ReturnType<typeof vi.fn> } {
  return {
    paths: Object.keys(files),
    read: vi.fn(async (paths: string[]) => new Map(paths.flatMap((p) => (files[p] === undefined ? [] : [[p, files[p]] as const])))),
  };
}

/** A diff that replaces line `line` of a file (content is irrelevant, only positions are used). */
const edit = (file: string, line: number) =>
  `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -${line} +${line} @@\n-old\n+new\n`;
const build = (diff: string, files: Record<string, string>, maxTokens = 4_000) => buildReviewContext(diff, repo(files), { maxTokens });
const names = (snippets: Awaited<ReturnType<typeof build>>) => snippets.map((s) => `${s.relation} ${s.file} ${s.symbol}`);

describe('changedLines', () => {
  it('tracks added lines, removal points and visible context', () => {
    const diff = '--- a/a.ts\n+++ b/a.ts\n@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three\n@@ -10,2 +10 @@\n ten\n-eleven\n';
    const lines = changedLines(diff).get('a.ts')!;
    expect([...lines.touched]).toEqual([2, 11]);
    expect([...lines.visible]).toEqual([1, 2, 3, 10]);
  });

  it('skips deleted files', () => {
    expect(changedLines('--- a/a.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-x\n').size).toBe(0);
  });
});

describe('resolveImport', () => {
  const paths = new Set(['src/a.ts', 'src/lib/index.ts', 'src/view.tsx', 'src/.env.ts', '.github/x.ts']);
  it.each([
    ['./a.js', 'src/a.ts'],
    ['./a', 'src/a.ts'],
    ['./lib', 'src/lib/index.ts'],
    ['./view.js', 'src/view.tsx'],
    ['@/a', 'src/a.ts'],
    ['express', null],
    ['./missing.js', null],
    ['../../../etc/passwd', null],
    ['../.github/x', null],
  ])('%s → %s', (specifier, expected) => {
    expect(resolveImport('src/main.ts', specifier, paths)).toBe(expected);
  });
});

describe('definitions', () => {
  it('adds imported functions the changed code uses, with their module state, and nothing else', async () => {
    const context = await build(edit('src/main.ts', 4), {
      'src/main.ts': "import { used, unused } from './lib.js';\nexport const x = unused;\n\nexport function f() { return used(); }\n",
      'src/lib.ts': 'const state: string[] = [];\nconst other = 1;\nexport function used() { return state.length; }\nexport const unused = other;\n',
    });
    expect(names(context)).toEqual(['definition src/lib.ts used', 'definition src/lib.ts state']);
    expect(context[0]!.code).toBe('    3 export function used() { return state.length; }');
  });

  it('follows re-exports, aliases and default exports', async () => {
    const context = await build(edit('src/main.ts', 3), {
      'src/main.ts': "import { b as c } from './index.js';\nimport d from './d.js';\nexport const f = () => c() + d();\n",
      'src/index.ts': "export { a as b } from './a.js';\n",
      'src/a.ts': 'export function a() { return 1; }\n',
      'src/d.ts': 'function helper() { return 2; }\nexport default helper;\n',
    });
    expect(names(context)).toEqual(['definition src/a.ts b', 'definition src/d.ts default']);
  });

  it('finds the class behind an injected dependency and trims it to the members used', async () => {
    const filler = Array.from({ length: 40 }, (_, i) => `  m${i}() {\n    return ${i};\n  }`).join('\n');
    const context = await build(edit('src/service.ts', 5), {
      'src/service.ts': "import type { Store } from './store.js';\nexport class Service {\n  constructor(private readonly store: Store) {}\n  run() {\n    this.store.clear();\n  }\n}\n",
      'src/store.ts': `export class Store {\n${filler}\n  async clear() {}\n}\n`,
    });
    expect(names(context)).toEqual(['definition src/store.ts Store']);
    expect(context[0]!.code).toContain('async clear()');
    expect(context[0]!.code).not.toContain('m7()');
  });
});

describe('usages', () => {
  it('adds callers of changed functions and methods', async () => {
    const context = await build(edit('src/a.ts', 3) + edit('src/b.ts', 1), {
      'src/a.ts': 'export class A {\n  load() {\n    return 1;\n  }\n  other() {}\n}\n',
      'src/b.ts': 'export function b() { return 2; }\n',
      'src/c.ts': "import type { A } from './a.js';\nimport { b as run } from './b.js';\nexport function c(a: A) { return a.load(); }\nexport function d() { return run(); }\nexport function e(a: A) { return a.other(); }\n",
      'src/unrelated.ts': 'export const load = (x: { load(): void }) => x.load();\n',
    });
    expect(names(context)).toEqual(['usage src/c.ts load', 'usage src/c.ts b']);
  });

  it('shows where a changed router is mounted', async () => {
    const context = await build(edit('src/routes.ts', 3), {
      'src/routes.ts': "import { Router } from 'express';\nexport const router = Router();\nrouter.put('/x', () => {});\n",
      'src/app.ts': "import { router } from './routes.js';\nexport function app(a: any) {\n  a.use(router);\n}\n",
    });
    expect(names(context)).toEqual(['usage src/app.ts router']);
  });

  it('leaves out callers already visible in the diff', async () => {
    const context = await build(edit('src/a.ts', 1) + edit('src/b.ts', 2), {
      'src/a.ts': 'export function a() {}\n',
      'src/b.ts': "import { a } from './a.js';\na();\n",
    });
    expect(context).toEqual([]);
  });
});

describe('limits', () => {
  const many = Object.fromEntries(
    Array.from({ length: 30 }, (_, i) => [`src/c${i}.ts`, `import { a } from './a.js';\nexport const c${i} = () => a(${'1, '.repeat(50)}1);\n`]),
  );
  const files = { 'src/a.ts': 'export function a(...n: number[]) { return n; }\n', ...many };

  it('stays within the token budget', async () => {
    const context = await build(edit('src/a.ts', 1), files, 500);
    expect(context.length).toBeGreaterThan(0);
    expect(context.length).toBeLessThan(30);
    expect(JSON.stringify(context).length / 4).toBeLessThanOrEqual(510);
    expect(await build(edit('src/a.ts', 1), files, 0)).toEqual([]);
  });

  it('reads a bounded number of files', async () => {
    const source = repo(files);
    await buildReviewContext(edit('src/a.ts', 1), source, { maxTokens: 4_000, maxScannedFiles: 5 });
    expect(new Set(source.read.mock.calls.flatMap(([paths]) => paths as string[])).size).toBeLessThanOrEqual(6);
  });

  it('ignores diffs without code, and files it cannot read', async () => {
    expect(await build(edit('README.md', 1), { 'README.md': 'x' })).toEqual([]);
    expect(await buildReviewContext(edit('src/a.ts', 1), { paths: ['src/a.ts'], read: async () => new Map() }, { maxTokens: 100 })).toEqual([]);
  });
});
