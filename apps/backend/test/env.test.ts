import { describe, expect, it } from 'vitest';
import { EnvValidationError, loadEnv } from '../src/config/env.js';

const base = {
  GEMINI_API_KEY: 'test-gemini-key',
  DATABASE_URL: 'postgres://user:pass@localhost:5432/devhive',
};

const prod = {
  ...base,
  NODE_ENV: 'production',
  GITHUB_TOKEN: 'github_pat_test',
  GITHUB_WEBHOOK_SECRET: 'a-webhook-secret-of-decent-length',
  ADMIN_TOKEN: 'an-admin-token-that-is-long-enough',
  FRONTEND_URL: 'https://devhive.vercel.app',
};

function problemsFor(source: Record<string, string | undefined>): string[] {
  try {
    loadEnv(source);
  } catch (err) {
    expect(err).toBeInstanceOf(EnvValidationError);
    return (err as EnvValidationError).problems;
  }
  return [];
}

describe('loadEnv', () => {
  it('accepts a minimal development config and applies defaults', () => {
    const env = loadEnv(base);
    expect(env.NODE_ENV).toBe('development');
    expect(env.PORT).toBe(3001);
    expect(env.GEMINI_TIMEOUT_MS).toBe(60_000);
    expect(env.MAX_QUEUE_SIZE).toBe(50);
    expect(env.FRONTEND_ORIGINS).toEqual(['http://localhost:5173']);
    expect(env.DATABASE_SSL).toBe('disable');
    expect(env.allowUnsignedWebhooks).toBe(true);
  });

  it('defaults to a current Gemini model and lets GEMINI_MODEL override it', () => {
    expect(loadEnv(base).GEMINI_MODEL).toBe('gemini-3.5-flash-lite');
    expect(loadEnv({ ...base, GEMINI_MODEL: '' }).GEMINI_MODEL).toBe('gemini-3.5-flash-lite');
    expect(loadEnv({ ...base, GEMINI_MODEL: 'gemini-3.5-flash' }).GEMINI_MODEL).toBe('gemini-3.5-flash');
  });

  it('reports every missing required variable at once', () => {
    const problems = problemsFor({});
    expect(problems).toContain('GEMINI_API_KEY is required');
    expect(problems).toContain('DATABASE_URL is required');
  });

  it('refuses to start in production without a webhook secret', () => {
    const problems = problemsFor({ ...prod, GITHUB_WEBHOOK_SECRET: undefined });
    expect(problems.some((p) => p.startsWith('GITHUB_WEBHOOK_SECRET'))).toBe(true);
  });

  it('requires a webhook secret in test mode too (only development may skip verification)', () => {
    const problems = problemsFor({ ...base, NODE_ENV: 'test' });
    expect(problems.some((p) => p.startsWith('GITHUB_WEBHOOK_SECRET'))).toBe(true);
  });

  it('treats an empty string as missing', () => {
    const problems = problemsFor({ ...prod, GITHUB_WEBHOOK_SECRET: '   ' });
    expect(problems.some((p) => p.startsWith('GITHUB_WEBHOOK_SECRET'))).toBe(true);
  });

  it('requires ADMIN_TOKEN, FRONTEND_URL and GITHUB_TOKEN in production', () => {
    const problems = problemsFor({ ...prod, ADMIN_TOKEN: undefined, FRONTEND_URL: undefined, GITHUB_TOKEN: undefined });
    expect(problems.map((p) => p.split(' ')[0])).toEqual(
      expect.arrayContaining(['ADMIN_TOKEN', 'FRONTEND_URL', 'GITHUB_TOKEN']),
    );
  });

  it('rejects short secrets and malformed values', () => {
    const problems = problemsFor({
      ...prod,
      ADMIN_TOKEN: 'short',
      GITHUB_WEBHOOK_SECRET: 'short',
      FRONTEND_URL: 'devhive.vercel.app',
      DEMO_REPO: 'not a repo',
      PORT: 'abc',
    });
    const keys = problems.map((p) => p.split(' ')[0]);
    expect(keys).toEqual(
      expect.arrayContaining(['ADMIN_TOKEN', 'GITHUB_WEBHOOK_SECRET', 'FRONTEND_URL', 'DEMO_REPO', 'PORT']),
    );
  });

  it('parses a valid production config', () => {
    const env = loadEnv({
      ...prod,
      FRONTEND_URL: 'https://devhive.vercel.app/, https://devhive-git-main.vercel.app',
      RENDER_EXTERNAL_URL: 'https://devhive-api.onrender.com',
      DEMO_REPO: 'octo/sandbox',
    });
    expect(env.isProduction).toBe(true);
    expect(env.allowUnsignedWebhooks).toBe(false);
    expect(env.DATABASE_SSL).toBe('require');
    expect(env.FRONTEND_ORIGINS).toEqual(['https://devhive.vercel.app', 'https://devhive-git-main.vercel.app']);
    expect(env.PUBLIC_BASE_URL).toBe('https://devhive-api.onrender.com');
    expect(env.DEMO_REPO).toBe('octo/sandbox');
  });

  it('never allows unsigned webhooks in development once a secret is set', () => {
    const env = loadEnv({ ...base, GITHUB_WEBHOOK_SECRET: 'a-webhook-secret-of-decent-length' });
    expect(env.allowUnsignedWebhooks).toBe(false);
  });

  it('requires a CA certificate for DATABASE_SSL=verify', () => {
    const problems = problemsFor({ ...prod, DATABASE_SSL: 'verify' });
    expect(problems.some((p) => p.startsWith('DATABASE_CA_CERT'))).toBe(true);
  });
});

describe('Azure App Service settings', () => {
  it('derives the public URL from WEBSITE_HOSTNAME', () => {
    // New apps get a unique, region-scoped default host name; WEBSITE_HOSTNAME carries the real one.
    const env = loadEnv({ ...prod, WEBSITE_HOSTNAME: 'devhive-api-a1b2c3d4e5f6g7h8.eastasia-01.azurewebsites.net', WEBSITES_CONTAINER_STOP_TIME_LIMIT: '90' });
    expect(env.PUBLIC_BASE_URL).toBe('https://devhive-api-a1b2c3d4e5f6g7h8.eastasia-01.azurewebsites.net');
    expect(env.warnings).toEqual([]);
  });

  it('prefers an explicit PUBLIC_API_URL (custom domain)', () => {
    const env = loadEnv({ ...prod, WEBSITE_HOSTNAME: 'x.azurewebsites.net', PUBLIC_API_URL: 'https://api.example.com/' });
    expect(env.PUBLIC_BASE_URL).toBe('https://api.example.com');
  });

  it('refuses to start when the stop limit is shorter than the shutdown takes', () => {
    const problems = problemsFor({ ...prod, SHUTDOWN_GRACE_MS: '60000', WEBSITES_CONTAINER_STOP_TIME_LIMIT: '30' });
    expect(problems).toEqual([expect.stringMatching(/WEBSITES_CONTAINER_STOP_TIME_LIMIT \(30s\) must be at least .* = 75s/)]);
  });

  it('accepts a stop limit that covers grace + overhead', () => {
    expect(problemsFor({ ...prod, SHUTDOWN_GRACE_MS: '60000', WEBSITES_CONTAINER_STOP_TIME_LIMIT: '90' })).toEqual([]);
  });

  it('rejects stop limits above Azure’s maximum', () => {
    expect(problemsFor({ ...prod, WEBSITES_CONTAINER_STOP_TIME_LIMIT: '300' })).toEqual([
      expect.stringMatching(/WEBSITES_CONTAINER_STOP_TIME_LIMIT must be at most 120/),
    ]);
  });

  it('warns (but starts) on Azure when the stop limit is not visible', () => {
    const env = loadEnv({ ...prod, WEBSITE_HOSTNAME: 'x.azurewebsites.net' });
    expect(env.warnings).toEqual([expect.stringMatching(/Azure's default is 5s; make sure the app setting is at least 40s/)]);
  });

  it('does not warn off Azure', () => {
    expect(loadEnv(prod).warnings).toEqual([]);
  });
});
