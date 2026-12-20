import { describe, expect, it } from 'vitest';
import { checkWritablePath } from '../src/agents/pathGuard.js';

describe('checkWritablePath', () => {
  it.each([
    'src/features/slugify.ts',
    'src/components/Button.tsx',
    'lib/utils/format.js',
    'docs/usage.md',
    'tests/slugify.test.ts',
    'packages/core/src/index.ts',
  ])('allows %s', (p) => {
    expect(checkWritablePath(p)).toEqual({ ok: true, path: p });
  });

  it.each([
    // CI / repository settings
    ['.github/workflows/deploy.yml', /hidden/],
    ['src/.github/workflows/x.yml', /hidden/],
    ['.gitignore', /hidden/],
    ['src/.npmrc', /hidden/],
    // secrets
    ['.env', /hidden/],
    ['src/.env.production', /hidden/],
    ['src/config/prod.env.ts', /environment/],
    // manifests and lockfiles
    ['package.json', /under one of/],
    ['src/package.json', /manifest/],
    ['packages/core/package.json', /manifest/],
    ['package-lock.json', /under one of/],
    ['src/yarn.lock', /manifest|lock/],
    ['src/pnpm-lock.yaml', /manifest/],
    // config files
    ['tsconfig.json', /under one of/],
    ['src/tsconfig.app.json', /config/],
    ['src/vite.config.ts', /config/],
    ['src/eslint.config.js', /config/],
    ['src/.eslintrc.cjs', /hidden/],
    ['src/Dockerfile', /manifest|config/],
    ['src/settings.json', /extension/],
    ['src/deploy.yml', /extension/],
    ['src/run.sh', /extension/],
    // traversal and malformed paths
    ['src/../.github/workflows/x.yml', /segments/],
    ['src/./index.ts', /segments/],
    ['src//index.ts', /segments/],
    ['/etc/passwd', /relative/],
    ['C:/Windows/system.ini', /relative/],
    ['src\\..\\package.json', /backslash/],
    ['src/index.ts\u0000.png', /control/],
    ['src/node_modules/x/index.js', /dependency/],
    ['src/dist/index.js', /build output/],
    ['README.md', /under one of/],
    ['src', /under one of/],
    [`src/${'a/'.repeat(10)}x.ts`, /deeper/],
    [`src/${'a'.repeat(250)}.ts`, /longer/],
    ['', /empty/],
  ])('refuses %s', (p, reason) => {
    const res = checkWritablePath(p);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toMatch(reason);
  });

  it('refuses non-string input', () => {
    expect(checkWritablePath(undefined).ok).toBe(false);
    expect(checkWritablePath(42).ok).toBe(false);
  });
});
