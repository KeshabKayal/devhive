import path from 'node:path/posix';

/**
 * Decides which repository paths the auto-PR agent may write.
 *
 * The model chooses the filename, and the model reads attacker-controlled issue
 * text, so the filename is untrusted. A prompt-injected issue must not be able
 * to rewrite CI workflows, dependency manifests, lockfiles, secrets or build
 * config. Strategy: allowlist (directory + extension), then a denylist for
 * config-like files that would otherwise slip through.
 */

export const ALLOWED_ROOTS = ['src', 'lib', 'app', 'packages', 'docs', 'test', 'tests', '__tests__', 'examples'] as const;

export const ALLOWED_EXTENSIONS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs',
  '.py', '.go', '.rs', '.java', '.kt', '.rb', '.cs',
  '.css', '.scss', '.html', '.md', '.mdx', '.txt',
]);

/** Exact basenames that are never writable, wherever they live. */
const DENIED_BASENAMES = new Set([
  'package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'pnpm-workspace.yaml',
  'bun.lockb', 'bun.lock', 'deno.json', 'deno.lock', 'cargo.toml', 'cargo.lock', 'go.mod', 'go.sum',
  'requirements.txt', 'pipfile', 'pipfile.lock', 'poetry.lock', 'pyproject.toml', 'setup.py', 'setup.cfg',
  'gemfile', 'gemfile.lock', 'composer.json', 'composer.lock',
  'dockerfile', 'makefile', 'procfile', 'render.yaml', 'vercel.json', 'netlify.toml', 'codeowners',
  'license', 'license.md', 'security.md',
]);

/** Basename patterns for config files (tsconfig.json, vite.config.ts, .eslintrc.cjs, jest.config.js, ...). */
const DENIED_PATTERNS: RegExp[] = [
  /^tsconfig.*\.json$/i,
  /\.config\.[a-z]+$/i,
  /^\.?[a-z]+rc(\.[a-z]+)?$/i,
  /\.lock$/i,
  /^docker-compose/i,
];

/** Directory names that are never writable at any depth. */
const DENIED_SEGMENTS = new Set(['node_modules', 'dist', 'build', 'out', 'vendor', 'coverage']);

export const MAX_PATH_LENGTH = 200;
export const MAX_PATH_DEPTH = 8;

export type PathCheck = { ok: true; path: string } | { ok: false; reason: string };

export function checkWritablePath(input: unknown): PathCheck {
  if (typeof input !== 'string' || input.length === 0) return { ok: false, reason: 'path is empty' };
  if (input.length > MAX_PATH_LENGTH) return { ok: false, reason: `path longer than ${MAX_PATH_LENGTH} characters` };
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(input)) return { ok: false, reason: 'path contains control characters' };
  if (input.includes('\\')) return { ok: false, reason: 'path contains a backslash' };
  if (input.startsWith('/') || /^[a-z]:/i.test(input)) return { ok: false, reason: 'path must be relative' };

  const segments = input.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) {
    return { ok: false, reason: 'path contains empty, "." or ".." segments' };
  }
  const normalized = path.normalize(input);
  if (normalized !== input) return { ok: false, reason: 'path is not normalized' };
  if (segments.length > MAX_PATH_DEPTH) return { ok: false, reason: `path deeper than ${MAX_PATH_DEPTH} levels` };

  // Hidden files/dirs: .github/, .env*, .git/, .npmrc, .husky/, .vscode/ ...
  if (segments.some((s) => s.startsWith('.'))) return { ok: false, reason: 'hidden files and directories are not writable' };
  if (segments.some((s) => DENIED_SEGMENTS.has(s.toLowerCase()))) {
    return { ok: false, reason: 'build output and dependency directories are not writable' };
  }

  const root = segments[0] ?? '';
  if (segments.length < 2 || !(ALLOWED_ROOTS as readonly string[]).includes(root)) {
    return { ok: false, reason: `files must live under one of: ${ALLOWED_ROOTS.join(', ')}` };
  }

  const base = segments[segments.length - 1] ?? '';
  const lowerBase = base.toLowerCase();
  if (DENIED_BASENAMES.has(lowerBase) || DENIED_PATTERNS.some((re) => re.test(base))) {
    return { ok: false, reason: `${base} is a manifest, lockfile or config file and is not writable` };
  }
  if (lowerBase.includes('.env')) return { ok: false, reason: 'environment files are not writable' };

  const ext = path.extname(lowerBase);
  if (!ALLOWED_EXTENSIONS.has(ext)) return { ok: false, reason: `extension "${ext || '(none)'}" is not allowed` };

  return { ok: true, path: input };
}
