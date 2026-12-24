import { z } from 'zod';

/**
 * Environment configuration, validated once at startup.
 *
 * Rules that matter for production safety:
 * - GITHUB_WEBHOOK_SECRET is mandatory unless NODE_ENV=development. Signature
 *   verification is never skipped outside development.
 * - ADMIN_TOKEN, FRONTEND_URL and GITHUB_TOKEN are mandatory in production.
 * - Any problem is reported all at once, with every offending variable named.
 */

const NODE_ENVS = ['development', 'test', 'production'] as const;

const emptyToUndefined = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);

const optionalString = z.preprocess(emptyToUndefined, z.string().optional());
const intWithDefault = (def: number, min = 1) =>
  z.preprocess(emptyToUndefined, z.coerce.number().int().min(min).default(def));

/**
 * Time the shutdown sequence needs after the grace period: aborting the job and
 * waiting for it to unwind (≤5 s), closing WebSockets, stopping pg-boss (≤5 s)
 * and the pool. The process force-exits at SHUTDOWN_GRACE_MS + this.
 */
export const SHUTDOWN_OVERHEAD_MS = 15_000;

/** Azure App Service's own default and maximum for WEBSITES_CONTAINER_STOP_TIME_LIMIT (seconds). */
const AZURE_DEFAULT_STOP_SECONDS = 5;
const AZURE_MAX_STOP_SECONDS = 120;

/** Also used by the eval harness, so it measures what production runs by default. */
export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_MAX_DIFF_CHARS = 12_000;
export const DEFAULT_REVIEW_CONTEXT_MAX_TOKENS = 3_000;

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

const baseSchema = z.object({
  NODE_ENV: z.preprocess(emptyToUndefined, z.enum(NODE_ENVS).default('development')),
  PORT: intWithDefault(3001),
  LOG_LEVEL: z.preprocess(emptyToUndefined, z.enum(['debug', 'info', 'warn', 'error']).default('info')),

  // Gemini
  GEMINI_API_KEY: z.string({ error: 'is required' }).min(1, 'is required'),
  GEMINI_MODEL: z.preprocess(emptyToUndefined, z.string().default(DEFAULT_GEMINI_MODEL)),
  GEMINI_TIMEOUT_MS: intWithDefault(60_000, 1_000),
  GEMINI_MAX_RETRIES: intWithDefault(4, 0),

  // GitHub
  GITHUB_TOKEN: optionalString,
  GITHUB_WEBHOOK_SECRET: optionalString,
  DEVHIVE_TRIGGER_LABEL: z.preprocess(emptyToUndefined, z.string().default('devhive')),

  // Database / queue
  DATABASE_URL: z.string({ error: 'is required' }).url('must be a postgres:// connection URL'),
  DATABASE_SSL: z.preprocess(emptyToUndefined, z.enum(['disable', 'require', 'verify']).optional()),
  DATABASE_CA_CERT: optionalString,
  MAX_QUEUE_SIZE: intWithDefault(50),
  MAX_DIFF_CHARS: intWithDefault(DEFAULT_MAX_DIFF_CHARS, 1_000),
  /** Give the reviewer related code from outside the diff (imported definitions, callers). */
  REVIEW_CONTEXT: z.preprocess(emptyToUndefined, z.enum(['on', 'off']).default('off')),
  REVIEW_CONTEXT_MAX_TOKENS: intWithDefault(DEFAULT_REVIEW_CONTEXT_MAX_TOKENS, 100),
  /** How long a running job may keep going after SIGTERM before it is aborted and requeued. */
  SHUTDOWN_GRACE_MS: intWithDefault(25_000, 0),

  // Web / access control
  FRONTEND_URL: optionalString,
  PUBLIC_API_URL: optionalString,
  RENDER_EXTERNAL_URL: optionalString,
  /** Set by Azure App Service: the app's default host name, e.g. devhive-api-a1b2c3.eastasia-01.azurewebsites.net (new apps get a unique one). */
  WEBSITE_HOSTNAME: optionalString,
  /** Azure App Service: seconds between SIGTERM and SIGKILL (default 5, max 120). */
  WEBSITES_CONTAINER_STOP_TIME_LIMIT: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(1).max(AZURE_MAX_STOP_SECONDS, `must be at most ${AZURE_MAX_STOP_SECONDS} (Azure's maximum)`).optional(),
  ),
  ADMIN_TOKEN: optionalString,
  TRUST_PROXY: intWithDefault(1, 0),

  // Public demo
  DEMO_REPO: z.preprocess(
    emptyToUndefined,
    z.string().regex(REPO_RE, 'must look like owner/repo').optional(),
  ),
  DEMO_REPO_BRANCH: z.preprocess(emptyToUndefined, z.string().default('main')),
  DEMO_RATE_PER_IP_HOUR: intWithDefault(3),
  DEMO_RATE_GLOBAL_DAY: intWithDefault(20),
});

/**
 * Cross-field rules. These run on the raw values (not the parsed result) so they
 * are reported together with basic type errors instead of being skipped.
 */
function crossFieldProblems(raw: Record<string, string | undefined>): string[] {
  const get = (k: string) => {
    const v = raw[k];
    return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined;
  };
  const nodeEnv = get('NODE_ENV') ?? 'development';
  const prod = nodeEnv === 'production';
  const dev = nodeEnv === 'development';
  const problems: string[] = [];

  const secret = get('GITHUB_WEBHOOK_SECRET');
  if (!dev && !secret) {
    problems.push('GITHUB_WEBHOOK_SECRET is required outside NODE_ENV=development (webhook signatures are always verified)');
  }
  if (secret && secret.length < 16) problems.push('GITHUB_WEBHOOK_SECRET must be at least 16 characters');

  const admin = get('ADMIN_TOKEN');
  if (admin && admin.length < 24) problems.push('ADMIN_TOKEN must be at least 24 characters');

  if (prod) {
    if (!admin) problems.push('ADMIN_TOKEN is required in production');
    if (!get('FRONTEND_URL')) problems.push('FRONTEND_URL is required in production (used for CORS and WebSocket origin checks)');
    if (!get('GITHUB_TOKEN')) problems.push('GITHUB_TOKEN is required in production');
  }
  for (const origin of splitOrigins(get('FRONTEND_URL'))) {
    if (!isHttpOrigin(origin)) problems.push(`FRONTEND_URL "${origin}" is not an http(s) origin like https://app.example.com`);
  }
  const publicUrl = get('PUBLIC_API_URL');
  if (publicUrl && !isHttpOrigin(publicUrl.replace(/\/+$/, ''))) {
    problems.push('PUBLIC_API_URL must be an http(s) URL without a path, like https://api.example.com');
  }
  // The platform must wait longer than our own shutdown takes, or a running job is
  // SIGKILLed mid-write instead of finishing or being requeued cleanly.
  const stopLimit = Number(get('WEBSITES_CONTAINER_STOP_TIME_LIMIT'));
  const grace = Number(get('SHUTDOWN_GRACE_MS') ?? 25_000);
  if (Number.isInteger(stopLimit) && stopLimit > 0 && Number.isFinite(grace) && grace + SHUTDOWN_OVERHEAD_MS > stopLimit * 1000) {
    const needed = Math.ceil((grace + SHUTDOWN_OVERHEAD_MS) / 1000);
    problems.push(
      `WEBSITES_CONTAINER_STOP_TIME_LIMIT (${stopLimit}s) ` +
        `must be at least SHUTDOWN_GRACE_MS + ${SHUTDOWN_OVERHEAD_MS / 1000}s = ${needed}s, or running jobs are killed mid-deploy. ` +
        `Raise it (max ${AZURE_MAX_STOP_SECONDS}) or lower SHUTDOWN_GRACE_MS.`,
    );
  }
  if (get('DATABASE_SSL') === 'verify' && !get('DATABASE_CA_CERT')) {
    problems.push('DATABASE_CA_CERT is required when DATABASE_SSL=verify');
  }
  return problems;
}

/**
 * On Azure the stop limit may not be visible inside the container (Azure does not
 * inject every WEBSITES_* setting), so a missing value is a warning, not an error.
 */
function startupWarnings(e: z.infer<typeof baseSchema>): string[] {
  const warnings: string[] = [];
  if (e.WEBSITE_HOSTNAME && e.WEBSITES_CONTAINER_STOP_TIME_LIMIT === undefined) {
    const needed = Math.ceil((e.SHUTDOWN_GRACE_MS + SHUTDOWN_OVERHEAD_MS) / 1000);
    warnings.push(
      `Running on Azure App Service but WEBSITES_CONTAINER_STOP_TIME_LIMIT is not visible to the app. ` +
        `Azure's default is ${AZURE_DEFAULT_STOP_SECONDS}s; make sure the app setting is at least ${needed}s, ` +
        `otherwise running jobs are killed mid-deploy (they are retried, but their GitHub writes may be partial).`,
    );
  }
  return warnings;
}

function splitOrigins(value: string | undefined): string[] {
  return (value ?? '').split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean);
}

function isHttpOrigin(value: string): boolean {
  try {
    const u = new URL(value);
    return (u.protocol === 'https:' || u.protocol === 'http:') && u.pathname === '/' && !u.search && !u.hash;
  } catch {
    return false;
  }
}

type Parsed = z.infer<typeof baseSchema>;

export interface Env extends Omit<Parsed, 'FRONTEND_URL' | 'DATABASE_SSL'> {
  /** Allowed browser origins (CORS + WebSocket). Never empty. */
  FRONTEND_ORIGINS: string[];
  DATABASE_SSL: 'disable' | 'require' | 'verify';
  /** Public base URL of this API, used as the GitHub webhook target. */
  PUBLIC_BASE_URL: string | undefined;
  isProduction: boolean;
  isDevelopment: boolean;
  /** Non-fatal configuration concerns, logged once at startup. */
  warnings: string[];
  /** True when signatures may be skipped (development without a secret). */
  allowUnsignedWebhooks: boolean;
}

export class EnvValidationError extends Error {
  constructor(public readonly problems: string[]) {
    super(
      `Invalid environment configuration:\n${problems.map((p) => `  - ${p}`).join('\n')}\n` +
        'See apps/backend/.env.example for every variable and what it is for.',
    );
    this.name = 'EnvValidationError';
  }
}

/** Parse and validate an environment. Pure: pass process.env in production, a plain object in tests. */
export function loadEnv(source: Record<string, string | undefined>): Env {
  const result = baseSchema.safeParse(source);
  const problems = crossFieldProblems(source);
  if (!result.success) {
    for (const i of result.error.issues) {
      const key = i.path.join('.') || '(root)';
      const message = i.code === 'invalid_type' && source[key] === undefined ? 'is required' : i.message;
      problems.push(`${key} ${message}`);
    }
  }
  if (!result.success || problems.length > 0) {
    throw new EnvValidationError([...new Set(problems)].sort());
  }

  const e = result.data;
  const isProduction = e.NODE_ENV === 'production';
  const isDevelopment = e.NODE_ENV === 'development';
  const origins = splitOrigins(e.FRONTEND_URL);

  return {
    ...e,
    FRONTEND_ORIGINS: origins.length > 0 ? origins : ['http://localhost:5173'],
    DATABASE_SSL: e.DATABASE_SSL ?? (isProduction ? 'require' : 'disable'),
    PUBLIC_BASE_URL: (
      e.PUBLIC_API_URL ??
      e.RENDER_EXTERNAL_URL ??
      (e.WEBSITE_HOSTNAME ? `https://${e.WEBSITE_HOSTNAME}` : undefined)
    )?.replace(/\/+$/, ''),
    warnings: startupWarnings(e),
    isProduction,
    isDevelopment,
    allowUnsignedWebhooks: isDevelopment && !e.GITHUB_WEBHOOK_SECRET,
  };
}
