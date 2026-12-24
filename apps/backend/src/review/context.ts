import { posix } from 'node:path';
import ts from 'typescript';

/**
 * Repository context for the code reviewer: definitions the changed code imports,
 * and code elsewhere that uses the changed functions.
 *
 * Works on syntax only (ts.createSourceFile), never type-checks or runs anything:
 * the files come from pull requests, and a hostile type can keep the checker busy
 * for minutes while blocking the event loop. The price is that symbols are matched
 * by import and by name, not by type.
 */

/** Read access to the repository at the pull request's head commit. */
export interface RepoFiles {
  /** Every file path in the repository. */
  paths: readonly string[];
  /** Contents of the given files; unreadable or oversized ones are left out. */
  read(paths: string[]): Promise<Map<string, string>>;
}

export interface ContextSnippet {
  file: string;
  startLine: number;
  /** "definition": used by the changed code. "usage": uses the changed code. */
  relation: 'definition' | 'usage';
  symbol: string;
  code: string;
}

export interface ContextOptions {
  maxTokens: number;
  /** Files searched for uses of the changed code, nearest directories first. */
  maxScannedFiles?: number;
}

const CODE_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const DECLARATION_FILE = /\.d\.[cm]?ts$/;
const IGNORED_DIRS = /(?:^|\/)(?:node_modules|dist|build|out|coverage|vendor|\.[^/]+)\//;
const MAX_CHANGED_FILES = 20;
const MAX_SNIPPET_LINES = 60;
const MAX_REEXPORT_DEPTH = 4;
const CHARS_PER_TOKEN = 4;

const isCode = (path: string) => CODE_FILE.test(path) && !DECLARATION_FILE.test(path) && !IGNORED_DIRS.test(path);

export const estimateTokens = (text: string): number => Math.ceil(text.length / CHARS_PER_TOKEN);

// ── Diff ───────────────────────────────────────────────

interface ChangedLines {
  /** Added lines, and the line that follows each removal. */
  touched: Set<number>;
  /** Lines the reviewer already sees in the diff. */
  visible: Set<number>;
}

export function changedLines(diff: string): Map<string, ChangedLines> {
  const files = new Map<string, ChangedLines>();
  let current: ChangedLines | null = null;
  let line = 0;
  let oldLeft = 0;
  let newLeft = 0;
  for (const text of diff.split('\n')) {
    if (oldLeft > 0 || newLeft > 0) {
      if (text.startsWith('+')) {
        current?.touched.add(line);
        current?.visible.add(line++);
        newLeft--;
      } else if (text.startsWith('-')) {
        current?.touched.add(line);
        oldLeft--;
      } else if (!text.startsWith('\\')) {
        current?.visible.add(line++);
        oldLeft--;
        newLeft--;
      }
      continue;
    }
    const header = /^\+\+\+ (?:b\/)?(.+?)\t?$/.exec(text);
    if (header) {
      current = null;
      if (header[1] !== '/dev/null') files.set(header[1]!, (current = { touched: new Set(), visible: new Set() }));
    }
    const hunk = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text);
    if (hunk) {
      oldLeft = Number(hunk[1] ?? 1);
      line = Number(hunk[2]);
      newLeft = Number(hunk[3] ?? 1);
    }
  }
  return files;
}

// ── Syntax helpers ─────────────────────────────────────

const parse = (path: string, text: string) => ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
const lineOf = (source: ts.SourceFile, position: number) => source.getLineAndCharacterOfPosition(position).line + 1;

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}

function overlaps(source: ts.SourceFile, node: ts.Node, lines: Set<number>): boolean {
  const end = lineOf(source, node.end);
  for (let line = lineOf(source, node.getStart(source)); line <= end; line++) if (lines.has(line)) return true;
  return false;
}

/** Names a top-level statement declares. */
function declaredNames(statement: ts.Statement): string[] {
  if (ts.isVariableStatement(statement)) {
    const names: string[] = [];
    for (const { name } of statement.declarationList.declarations) {
      walk(name, (n) => {
        if (ts.isIdentifier(n) && !(ts.isBindingElement(n.parent) && n.parent.propertyName === n)) names.push(n.text);
      });
    }
    return names;
  }
  const named = statement as ts.Statement & { name?: ts.Node };
  return named.name && ts.isIdentifier(named.name) ? [named.name.text] : [];
}

const hasModifier = (node: ts.Node, kind: ts.SyntaxKind) =>
  ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((m) => m.kind === kind);

interface Import {
  local: string;
  /** Exported name, "default", or "*" for a namespace import. */
  imported: string;
  specifier: string;
}

function importsOf(source: ts.SourceFile): Import[] {
  const imports: Import[] = [];
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const specifier = statement.moduleSpecifier.text;
    const clause = statement.importClause;
    if (clause?.name) imports.push({ local: clause.name.text, imported: 'default', specifier });
    const bindings = clause?.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) imports.push({ local: bindings.name.text, imported: '*', specifier });
    if (bindings && ts.isNamedImports(bindings)) {
      for (const e of bindings.elements) imports.push({ local: e.name.text, imported: (e.propertyName ?? e.name).text, specifier });
    }
  }
  return imports;
}

/** Resolves relative and "@/"-style imports against the file list, the way TypeScript maps ".js" to ".ts". */
export function resolveImport(from: string, specifier: string, paths: ReadonlySet<string>): string | null {
  let bases: string[];
  if (specifier.startsWith('.')) bases = [posix.join(posix.dirname(from), specifier)];
  else if (/^[@~]\//.test(specifier)) bases = [`src/${specifier.slice(2)}`, specifier.slice(2)];
  else return null;
  for (const base of bases) {
    const stem = base.replace(/\.([cm]?)jsx?$/, '');
    const candidates = [
      base,
      ...['.ts', '.tsx', '.mts', '.cts'].map((ext) => stem + ext),
      ...['.ts', '.tsx', '.js', '.jsx', '.mjs'].map((ext) => base + ext),
      ...['.ts', '.tsx', '.js'].map((ext) => `${base}/index${ext}`),
    ];
    const found = candidates.find((candidate) => paths.has(candidate) && isCode(candidate));
    if (found) return found;
  }
  return null;
}

// ── What changed ───────────────────────────────────────

interface Changes {
  /** Top-level names whose declaration (or a statement acting on them) changed. */
  symbols: Set<string>;
  /** Changed class or interface members, with the name of their container. */
  members: Array<{ container: string; name: string }>;
  /** Names used by the changed code, including the types of variables it uses. */
  used: Set<string>;
  /** Property names the changed code accesses, to pick class members worth showing. */
  accessed: Set<string>;
}

function analyzeChanges(source: ts.SourceFile, touched: Set<number>): Changes {
  const changes: Changes = { symbols: new Set(), members: [], used: new Set(), accessed: new Set() };
  const topLevel = new Set(source.statements.flatMap(declaredNames));
  const changedNodes: ts.Node[] = [];

  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement) || !overlaps(source, statement, touched)) continue;
    const container = ts.isClassDeclaration(statement) || ts.isInterfaceDeclaration(statement) ? statement : null;
    const members = container ? [...container.members].filter((m) => overlaps(source, m, touched)) : [];
    if (container?.name && members.length > 0) {
      for (const member of members) {
        changedNodes.push(member);
        if (ts.isConstructorDeclaration(member)) changes.symbols.add(container.name.text);
        else if (member.name && ts.isIdentifier(member.name)) changes.members.push({ container: container.name.text, name: member.name.text });
      }
      continue;
    }
    changedNodes.push(statement);
    for (const name of declaredNames(statement)) changes.symbols.add(name);
    if (ts.isExpressionStatement(statement)) {
      // e.g. router.get(...): whoever uses `router` is affected.
      let target: ts.Expression = statement.expression;
      while (ts.isCallExpression(target) || ts.isPropertyAccessExpression(target)) target = target.expression;
      if (ts.isIdentifier(target) && topLevel.has(target.text)) changes.symbols.add(target.text);
    }
  }

  for (const node of changedNodes) {
    walk(node, (n) => {
      if (ts.isPropertyAccessExpression(n)) changes.accessed.add(n.name.text);
      if (ts.isIdentifier(n)) changes.used.add(n.text);
    });
  }
  // `this.sessions.clear()` says nothing about SessionStore; the declaration of `sessions` does.
  walk(source, (n) => {
    if (!ts.isParameter(n) && !ts.isPropertyDeclaration(n) && !ts.isVariableDeclaration(n)) return;
    if (!ts.isIdentifier(n.name) || !changes.used.has(n.name.text)) return;
    if (n.type) walk(n.type, (t) => void (ts.isIdentifier(t) && changes.used.add(t.text)));
    if (n.initializer && ts.isNewExpression(n.initializer) && ts.isIdentifier(n.initializer.expression)) {
      changes.used.add(n.initializer.expression.text);
    }
  });
  return changes;
}

// ── Retrieval ──────────────────────────────────────────

class Repo {
  readonly paths: ReadonlySet<string>;
  private readonly sources = new Map<string, ts.SourceFile | null>();

  constructor(private readonly files: RepoFiles) {
    this.paths = new Set(files.paths);
  }

  async load(paths: string[]): Promise<void> {
    const missing = [...new Set(paths)].filter((path) => !this.sources.has(path) && this.paths.has(path) && isCode(path));
    if (missing.length === 0) return;
    const contents = await this.files.read(missing);
    for (const path of missing) {
      const text = contents.get(path);
      this.sources.set(path, text === undefined ? null : parse(path, text));
    }
  }

  get(path: string): ts.SourceFile | null {
    return this.sources.get(path) ?? null;
  }

  /** Finds the file and statement that declare an exported name, following re-exports. */
  async findExport(path: string, name: string, depth = 0): Promise<{ source: ts.SourceFile; statement: ts.Statement } | null> {
    await this.load([path]);
    const source = this.get(path);
    if (!source || depth > MAX_REEXPORT_DEPTH) return null;
    const local = (wanted: string) => source.statements.find((s) => !ts.isImportDeclaration(s) && declaredNames(s).includes(wanted));

    if (name === 'default') {
      const statement = source.statements.find(
        (s) => hasModifier(s, ts.SyntaxKind.DefaultKeyword) || (ts.isExportAssignment(s) && !s.isExportEquals),
      );
      if (statement && ts.isExportAssignment(statement) && ts.isIdentifier(statement.expression)) {
        const target = local(statement.expression.text);
        if (target) return { source, statement: target };
      }
      if (statement) return { source, statement };
    } else {
      const statement = local(name);
      if (statement) return { source, statement };
    }

    for (const s of source.statements) {
      if (!ts.isExportDeclaration(s)) continue;
      const element = s.exportClause && ts.isNamedExports(s.exportClause) ? s.exportClause.elements.find((e) => e.name.text === name) : undefined;
      if (s.exportClause && !element) continue;
      const original = element ? (element.propertyName ?? element.name).text : name;
      const target = s.moduleSpecifier && ts.isStringLiteral(s.moduleSpecifier) ? resolveImport(path, s.moduleSpecifier.text, this.paths) : null;
      const found = target ? await this.findExport(target, original, depth + 1) : null;
      if (found) return found;
      const statement = s.moduleSpecifier ? undefined : local(original);
      if (statement) return { source, statement };
    }
    return null;
  }
}

/** Source text of whole lines, so it can be shown with line numbers. */
function snippet(
  source: ts.SourceFile,
  node: ts.Node,
  relation: ContextSnippet['relation'],
  symbol: string,
  focus?: { members?: Set<string>; line?: number },
): ContextSnippet {
  const lines = source.text.split('\n');
  const first = lineOf(source, node.getStart(source, true));
  const last = lineOf(source, node.end);
  let keep = (_line: number) => true;

  if (last - first + 1 > MAX_SNIPPET_LINES) {
    if (ts.isClassDeclaration(node) && focus?.members) {
      const shown = new Set<number>([first, last]);
      for (const member of node.members) {
        const name = member.name && ts.isIdentifier(member.name) ? member.name.text : null;
        const relevant = ts.isConstructorDeclaration(member) || ts.isPropertyDeclaration(member) || (name !== null && focus.members.has(name));
        const start = lineOf(source, member.getStart(source, true));
        const end = lineOf(source, member.end);
        if (relevant) for (let l = start; l <= end; l++) shown.add(l);
      }
      keep = (line) => shown.has(line);
    } else {
      const centre = focus?.line ?? first;
      const from = Math.max(first, Math.min(centre - MAX_SNIPPET_LINES / 2, last - MAX_SNIPPET_LINES + 1));
      keep = (line) => line === first || (line >= from && line < from + MAX_SNIPPET_LINES);
    }
  }

  const out: string[] = [];
  for (let line = first; line <= last; line++) {
    if (keep(line)) out.push(`${String(line).padStart(5)} ${lines[line - 1]!.replace(/\r$/, '')}`);
    else if (out.at(-1) !== '      …') out.push('      …');
  }
  return { file: source.fileName, startLine: first, relation, symbol, code: out.join('\n') };
}

async function definitions(repo: Repo, path: string, changes: Changes, changed: Map<string, ChangedLines>) {
  const direct: ContextSnippet[] = [];
  const supporting: ContextSnippet[] = [];
  const source = repo.get(path);
  if (!source) return { direct, supporting };

  for (const { local, imported, specifier } of importsOf(source)) {
    if (!changes.used.has(local)) continue;
    const target = resolveImport(path, specifier, repo.paths);
    if (!target) continue;
    for (const name of imported === '*' ? changes.accessed : [imported]) {
      const found = await repo.findExport(target, name);
      if (!found || isVisible(found.source, found.statement, changed)) continue;
      direct.push(snippet(found.source, found.statement, 'definition', name, { members: changes.accessed }));

      // Helpers and module-level state the definition itself relies on.
      const names = new Set<string>();
      walk(found.statement, (n) => void (ts.isIdentifier(n) && names.add(n.text)));
      for (const statement of found.source.statements) {
        if (statement === found.statement || ts.isImportDeclaration(statement)) continue;
        const helper = declaredNames(statement).find((n) => names.has(n));
        if (helper && !isVisible(found.source, statement, changed)) {
          supporting.push(snippet(found.source, statement, 'definition', helper));
        }
      }
    }
  }
  return { direct, supporting };
}

function isVisible(source: ts.SourceFile, node: ts.Node, changed: Map<string, ChangedLines>): boolean {
  const visible = changed.get(source.fileName)?.visible;
  if (!visible) return false;
  const last = lineOf(source, node.end);
  for (let line = lineOf(source, node.getStart(source)); line <= last; line++) if (!visible.has(line)) return false;
  return true;
}

/** Places in `source` that use code changed in `target`. */
async function usages(repo: Repo, source: ts.SourceFile, target: string, changes: Changes, changed: Map<string, ChangedLines>) {
  const names = new Map<string, string>();
  const namespaces = new Set<string>();
  const wantedMembers = new Set<string>();
  const containers = new Set(changes.members.map((m) => m.container));

  for (const { local, imported, specifier } of importsOf(source)) {
    const from = resolveImport(source.fileName, specifier, repo.paths);
    if (!from) continue;
    if (imported === '*') {
      if (from === target) namespaces.add(local);
      continue;
    }
    if (from !== target && !mayReExport(repo.get(from))) continue;
    const found = await repo.findExport(from, imported);
    if (found?.source.fileName !== target) continue;
    for (const name of declaredNames(found.statement)) {
      if (changes.symbols.has(name)) names.set(local, name);
      if (containers.has(name)) for (const m of changes.members) if (m.container === name) wantedMembers.add(m.name);
    }
  }
  if (names.size === 0 && namespaces.size === 0 && wantedMembers.size === 0) return [];

  const visible = changed.get(source.fileName)?.visible;
  const found = new Map<ts.Node, ContextSnippet>();
  walk(source, (n) => {
    if (!ts.isIdentifier(n)) return;
    const parent = n.parent;
    const property = ts.isPropertyAccessExpression(parent) && parent.name === n ? parent : null;
    const symbol = property
      ? wantedMembers.has(n.text) ||
        (ts.isIdentifier(property.expression) && namespaces.has(property.expression.text) && changes.symbols.has(n.text))
        ? n.text
        : undefined
      : names.get(n.text);
    const line = lineOf(source, n.getStart(source));
    if (!symbol || visible?.has(line)) return;

    let enclosing: ts.Node = n;
    while (enclosing.parent && !ts.isSourceFile(enclosing.parent)) {
      enclosing = enclosing.parent;
      if (ts.isClassElement(enclosing)) break;
    }
    if (ts.isImportDeclaration(enclosing) || ts.isExportDeclaration(enclosing) || found.has(enclosing)) return;
    found.set(enclosing, snippet(source, enclosing, 'usage', symbol, { line }));
  });
  return [...found.values()];
}

const mayReExport = (source: ts.SourceFile | null) => source?.statements.some((s) => ts.isExportDeclaration(s)) ?? true;

/** Shared leading directories first, so a capped scan covers the most related files. */
function byProximity(paths: string[], changedPaths: string[]): string[] {
  const closeness = (path: string) => {
    const parts = path.split('/');
    return Math.max(...changedPaths.map((c) => {
      const other = c.split('/');
      let shared = 0;
      while (shared < parts.length - 1 && parts[shared] === other[shared]) shared++;
      return shared;
    }));
  };
  return paths
    .map((path) => ({ path, score: closeness(path) }))
    .sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : 1))
    .map(({ path }) => path);
}

export async function buildReviewContext(diff: string, files: RepoFiles, options: ContextOptions): Promise<ContextSnippet[]> {
  const changed = changedLines(diff);
  const changedPaths = [...changed.keys()].filter(isCode).slice(0, MAX_CHANGED_FILES);
  if (changedPaths.length === 0 || options.maxTokens <= 0) return [];

  const repo = new Repo(files);
  await repo.load(changedPaths);
  const analyzed = changedPaths.flatMap((path) => {
    const source = repo.get(path);
    return source ? [{ path, changes: analyzeChanges(source, changed.get(path)!.touched) }] : [];
  });
  // One request for all directly imported files instead of one per import.
  await repo.load(analyzed.flatMap(({ path }) =>
    importsOf(repo.get(path)!).flatMap(({ specifier }) => resolveImport(path, specifier, repo.paths) ?? []),
  ));

  const direct: ContextSnippet[] = [];
  const supporting: ContextSnippet[] = [];
  for (const { path, changes } of analyzed) {
    const found = await definitions(repo, path, changes, changed);
    direct.push(...found.direct);
    supporting.push(...found.supporting);
  }

  const callers: ContextSnippet[] = [];
  const targets = analyzed.filter(({ changes }) => changes.symbols.size > 0 || changes.members.length > 0);
  if (targets.length > 0) {
    const candidates = byProximity(files.paths.filter(isCode), changedPaths).slice(0, options.maxScannedFiles ?? 80);
    await repo.load(candidates);
    for (const candidate of candidates) {
      const source = repo.get(candidate);
      if (!source) continue;
      for (const { path, changes } of targets) {
        if (path !== candidate) callers.push(...(await usages(repo, source, path, changes, changed)));
      }
    }
  }
  return fitBudget([...interleave(direct, callers), ...supporting], options.maxTokens);
}

/** Alternates the two lists so neither can use up the budget alone. */
function interleave<T>(a: T[], b: T[]): T[] {
  return Array.from({ length: Math.max(a.length, b.length) }, (_, i) => [a[i], b[i]])
    .flat()
    .filter((item): item is NonNullable<typeof item> => item !== undefined) as T[];
}

function fitBudget(snippets: ContextSnippet[], maxTokens: number): ContextSnippet[] {
  const seen = new Set<string>();
  const kept: ContextSnippet[] = [];
  let left = maxTokens;
  for (const s of snippets) {
    const key = `${s.file}:${s.startLine}`;
    const cost = estimateTokens(JSON.stringify(s));
    if (seen.has(key) || cost > left) continue;
    seen.add(key);
    kept.push(s);
    left -= cost;
  }
  return kept;
}
