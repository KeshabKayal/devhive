import { GoogleGenAI } from '@google/genai';
import { NonRetryableError } from '../errors.js';
import { errorMessage } from '../logger.js';
import type { LlmCallRecord } from '../jobs/store.js';
import { GeminiRequestError, GeminiUnavailableError } from './errors.js';
import { isDailyQuotaError } from './quota.js';

/** The subset of the Gemini SDK we use; injectable so tests can fake it. */
export type RawGenerate = (args: {
  model: string;
  contents: string;
  config: {
    abortSignal: AbortSignal;
    systemInstruction?: string;
    responseMimeType?: string;
    responseJsonSchema?: unknown;
    maxOutputTokens?: number;
    temperature?: number;
  };
}) => Promise<{
  text?: string;
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number };
}>;

export interface GenerateRequest {
  /** What the call is for (e.g. "auto-pr"), stored with the metrics. */
  purpose: string;
  system?: string;
  prompt: string;
  /** Ask the model for application/json output. */
  json?: boolean;
  /** JSON Schema the output must follow (implies `json`). */
  jsonSchema?: Record<string, unknown>;
  maxOutputTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
  onCall?: (call: LlmCallRecord) => Promise<void> | void;
}

export interface GenerateResult {
  text: string;
  model: string;
  attempts: number;
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  latencyMs: number;
}

export interface GeminiClientOptions {
  generate: RawGenerate;
  model: string;
  timeoutMs: number;
  /** Retries after the first attempt. */
  maxRetries: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
}

const RETRYABLE_STATUS = new Set([408, 429, 500, 502, 503, 504]);

export class LlmTimeoutError extends Error {
  constructor(ms: number) {
    super(`model call timed out after ${ms}ms`);
    this.name = 'LlmTimeoutError';
  }
}

function statusOf(err: unknown): number | undefined {
  const s = (err as { status?: unknown })?.status;
  return typeof s === 'number' ? s : undefined;
}

/** 429 / 5xx / timeouts / network errors are worth retrying; other 4xx and a used-up daily quota are not. */
export function isRetryable(err: unknown): boolean {
  if (err instanceof LlmTimeoutError) return true;
  const status = statusOf(err);
  if (isDailyQuotaError(status, errorMessage(err))) return false;
  if (status !== undefined) return RETRYABLE_STATUS.has(status);
  return !(err instanceof NonRetryableError); // network failure, empty response, etc.
}

/** Exponential backoff with "equal jitter": between 50% and 100% of min(max, base * 2^attempt). */
export function backoffDelay(attempt: number, baseMs: number, maxMs: number, random: () => number): number {
  const ceiling = Math.min(maxMs, baseMs * 2 ** attempt);
  return Math.round(ceiling / 2 + (ceiling / 2) * random());
}

const abortableSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(signal?.reason);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });

/**
 * Gemini wrapper with a per-attempt timeout, exponential backoff on 429/5xx,
 * cancellation, and a metrics callback for every attempt (success or failure).
 */
export class GeminiClient {
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly sleep: NonNullable<GeminiClientOptions['sleep']>;
  private readonly random: () => number;

  constructor(private readonly o: GeminiClientOptions) {
    this.baseDelayMs = o.baseDelayMs ?? 1_000;
    this.maxDelayMs = o.maxDelayMs ?? 30_000;
    this.sleep = o.sleep ?? abortableSleep;
    this.random = o.random ?? Math.random;
  }

  static fromApiKey(apiKey: string, opts: Omit<GeminiClientOptions, 'generate'>): GeminiClient {
    const sdk = new GoogleGenAI({ apiKey });
    return new GeminiClient({ ...opts, generate: (args) => sdk.models.generateContent(args) });
  }

  get model(): string {
    return this.o.model;
  }

  async generate(req: GenerateRequest): Promise<GenerateResult> {
    const { model, timeoutMs, maxRetries } = this.o;
    let lastError: unknown;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      req.signal?.throwIfAborted();
      const controller = new AbortController();
      const onParentAbort = () => controller.abort(req.signal?.reason);
      req.signal?.addEventListener('abort', onParentAbort, { once: true });
      const timer = setTimeout(() => controller.abort(new LlmTimeoutError(timeoutMs)), timeoutMs);
      const started = Date.now();

      try {
        const res = await this.o.generate({
          model,
          contents: req.prompt,
          config: {
            abortSignal: controller.signal,
            ...(req.system ? { systemInstruction: req.system } : {}),
            ...(req.json || req.jsonSchema ? { responseMimeType: 'application/json' } : {}),
            ...(req.jsonSchema ? { responseJsonSchema: req.jsonSchema } : {}),
            ...(req.maxOutputTokens ? { maxOutputTokens: req.maxOutputTokens } : {}),
            ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
          },
        });
        const latencyMs = Date.now() - started;
        const text = res.text?.trim() ?? '';
        const usage = res.usageMetadata ?? {};
        const result: GenerateResult = {
          text,
          model,
          attempts: attempt + 1,
          promptTokens: usage.promptTokenCount ?? null,
          completionTokens: usage.candidatesTokenCount ?? null,
          totalTokens: usage.totalTokenCount ?? null,
          latencyMs,
        };
        await req.onCall?.({
          purpose: req.purpose,
          model,
          attempt: attempt + 1,
          status: text ? 'ok' : 'error',
          promptTokens: result.promptTokens,
          completionTokens: result.completionTokens,
          totalTokens: result.totalTokens,
          costUsd: null, // priced in Phase 5 from a per-model rate table
          latencyMs,
          error: text ? null : 'empty response',
        });
        if (!text) throw new Error('model returned an empty response');
        return result;
      } catch (rawErr) {
        // The SDK surfaces our abort as a generic AbortError; recover the real reason.
        const err = controller.signal.aborted ? (controller.signal.reason ?? rawErr) : rawErr;
        if (!(err instanceof Error && err.message === 'model returned an empty response')) {
          await req.onCall?.({
            purpose: req.purpose,
            model,
            attempt: attempt + 1,
            status: 'error',
            promptTokens: null,
            completionTokens: null,
            totalTokens: null,
            costUsd: null,
            latencyMs: Date.now() - started,
            error: errorMessage(err).slice(0, 500),
          });
        }
        if (req.signal?.aborted) throw req.signal.reason;
        if (!isRetryable(err)) {
          throw new GeminiRequestError(statusOf(err), err);
        }
        lastError = err;
        if (attempt < maxRetries) {
          await this.sleep(backoffDelay(attempt, this.baseDelayMs, this.maxDelayMs, this.random), req.signal);
        }
      } finally {
        clearTimeout(timer);
        req.signal?.removeEventListener('abort', onParentAbort);
      }
    }

    throw new GeminiUnavailableError(maxRetries + 1, statusOf(lastError), lastError);
  }
}
