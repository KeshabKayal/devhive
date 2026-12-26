import { NonRetryableError } from '../errors.js';
import { errorMessage } from '../logger.js';
import { dailyQuotaMessage, isDailyQuotaError, nextDailyReset } from './quota.js';

export type GeminiErrorKind = 'model-unavailable' | 'daily-quota' | 'rate-limited' | 'unsupported-location' | 'invalid-key' | 'other';

/** Short, visitor-safe text for each kind. The raw error (often JSON) only goes to the server logs. */
export const GEMINI_PUBLIC_MESSAGES: Record<GeminiErrorKind, string> = {
  'model-unavailable': 'The AI model is unavailable right now. Please try again later.',
  'daily-quota': "Today's free AI limit is used up.", // the reset time is added when it is known
  'rate-limited': 'The AI service is busy (rate limit reached). Please try again in a minute.',
  'unsupported-location': "The AI service isn't available in this server's region.",
  'invalid-key': "The AI service rejected the server's API key.",
  other: 'The AI service returned an error. Please try again later.',
};

/** Classifies a Gemini API failure from its HTTP status and raw message. */
export function classifyGeminiError(status: number | undefined, raw: string): GeminiErrorKind {
  if (/user location is not supported/i.test(raw)) return 'unsupported-location';
  if (/api[ _]key[ _](not[ _]valid|invalid|expired)|API_KEY_INVALID|API key expired/i.test(raw)) return 'invalid-key';
  if (status === 401 || status === 403 || /PERMISSION_DENIED|UNAUTHENTICATED/.test(raw)) return 'invalid-key';
  if (isDailyQuotaError(status, raw)) return 'daily-quota';
  if (status === 429 || /RESOURCE_EXHAUSTED/.test(raw)) return 'rate-limited';
  if (status === 404 || /NOT_FOUND/.test(raw)) return 'model-unavailable';
  return 'other';
}

/** The model answered, but not in the shape we asked for. Worth retrying: the next sample may be valid. */
export class InvalidModelOutputError extends Error {
  constructor(message: string) {
    super(`model returned invalid output: ${message}`);
    this.name = 'InvalidModelOutputError';
  }
}

interface GeminiFailure {
  readonly status: number | undefined;
  readonly kind: GeminiErrorKind;
  readonly publicMessage: string;
}

/** A Gemini call failed in a way retrying will not fix (bad key, unknown model, region, daily quota, …). */
export class GeminiRequestError extends NonRetryableError implements GeminiFailure {
  readonly status: number | undefined;
  readonly kind: GeminiErrorKind;
  readonly publicMessage: string;
  /** For 'daily-quota': when the model can be called again. */
  readonly quotaResetAt: Date | null;

  constructor(status: number | undefined, cause: unknown) {
    const raw = errorMessage(cause);
    super(`Gemini request failed (${status ?? 'error'}): ${raw}`, { cause });
    this.name = 'GeminiRequestError';
    this.status = status;
    this.kind = classifyGeminiError(status, raw);
    this.quotaResetAt = this.kind === 'daily-quota' ? nextDailyReset() : null;
    this.publicMessage = this.quotaResetAt ? dailyQuotaMessage(this.quotaResetAt) : GEMINI_PUBLIC_MESSAGES[this.kind];
  }
}

/** Gemini kept failing with retryable errors (429, 5xx, timeouts). The job itself may be retried. */
export class GeminiUnavailableError extends Error implements GeminiFailure {
  readonly status: number | undefined;
  readonly kind: GeminiErrorKind;
  readonly publicMessage: string;

  constructor(attempts: number, status: number | undefined, cause: unknown) {
    const raw = errorMessage(cause);
    super(`Gemini unavailable after ${attempts} attempts: ${raw}`, { cause });
    this.name = 'GeminiUnavailableError';
    this.status = status;
    this.kind = classifyGeminiError(status, raw);
    this.publicMessage = GEMINI_PUBLIC_MESSAGES[this.kind];
  }
}

/**
 * The message to show on the dashboard and store on the job row: the short
 * text for Gemini failures, the error's own message for everything else
 * (those are written by DevHive itself, e.g. path-guard refusals).
 */
export function publicErrorMessage(err: unknown): string {
  if (err instanceof GeminiRequestError || err instanceof GeminiUnavailableError) return err.publicMessage;
  return errorMessage(err);
}
