import { loadEnv, type Env } from '../src/config/env.js';

export const TEST_SECRET = 'test-webhook-secret-0123456789';
export const TEST_ADMIN_TOKEN = 'test-admin-token-0123456789abcdef';

/** A valid, fully-specified test environment; override any field per test. */
export function testEnv(overrides: Record<string, string | undefined> = {}): Env {
  return loadEnv({
    NODE_ENV: 'test',
    GEMINI_API_KEY: 'test-gemini-key',
    DATABASE_URL: 'postgres://devhive:devhive@localhost:5432/devhive_test',
    GITHUB_WEBHOOK_SECRET: TEST_SECRET,
    GITHUB_TOKEN: 'github_pat_test',
    ADMIN_TOKEN: TEST_ADMIN_TOKEN,
    FRONTEND_URL: 'https://devhive.example.com',
    DEMO_REPO: 'octo/sandbox',
    ...overrides,
  });
}
