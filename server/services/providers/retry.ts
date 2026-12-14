import { LLMProviderError } from './types.ts';

/**
 * Bounded transient retry for LLM provider calls.
 *
 * Only transient failures are retried: HTTP 429/500/502/503/504, network
 * errors (ECONNRESET/ETIMEDOUT/ECONNREFUSED/ENOTFOUND/EAI_AGAIN, fetch
 * failures), and provider timeouts. Authentication, safety, malformed
 * request/response, quota exhaustion, and other non-transient failures are
 * never retried — repeating them cannot succeed and only adds latency.
 *
 * Worst case added latency with defaults: 3 attempts total, backoff
 * 250 ms then 500 ms plus bounded jitter (≤ 250 ms each) → ≤ ~1.25 s.
 */

export interface TransientRetryOptions {
  /** Total attempts including the first try. Default 3 (2 retries). */
  attempts?: number;
  /** Base backoff in ms; delay doubles per retry. Default 250. */
  baseDelayMs?: number;
  /** Hard cap for a single backoff delay (excluding jitter). Default 2000. */
  maxDelayMs?: number;
  /** Override transient classification. Default: isTransientProviderError. */
  isTransient?: (err: unknown) => boolean;
  /** Injectable sleep for deterministic tests. */
  sleep?: (ms: number) => Promise<void>;
  /** Injectable jitter source in [0,1). Default Math.random. */
  random?: () => number;
  /** Called before each retry sleep (attempt is the upcoming attempt number). */
  onRetry?: (info: { attempt: number; delayMs: number; error: unknown }) => void;
}

export interface TransientRetryResult<T> {
  value: T;
  /** Number of attempts actually made (1 = succeeded first try). */
  attempts: number;
}

const TRANSIENT_STATUS_CODES = new Set([429, 500, 502, 503, 504]);
const TRANSIENT_ERROR_CODES = new Set([
  'ECONNRESET',
  'ETIMEDOUT',
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
]);

function errorStatusCode(err: any): number | null {
  const raw = err?.statusCode ?? err?.status ?? err?.response?.status ?? err?.cause?.status;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function isTransientProviderError(err: unknown): boolean {
  if (err instanceof LLMProviderError) {
    return err.retryable;
  }
  const anyErr = err as any;
  const code = String(anyErr?.code || anyErr?.cause?.code || '');
  if (TRANSIENT_ERROR_CODES.has(code)) return true;

  const status = errorStatusCode(anyErr);
  if (status !== null) {
    return TRANSIENT_STATUS_CODES.has(status);
  }

  const message = String(anyErr?.message || err || '').toLowerCase();
  // Quota exhaustion does not heal within a sub-second backoff window.
  if (message.includes('quota') || message.includes('resource_exhausted')) return false;
  if (
    message.includes('timeout') ||
    message.includes('timed out') ||
    message.includes('aborted') ||
    message.includes('fetch failed') ||
    message.includes('network') ||
    message.includes('econnreset') ||
    message.includes('etimedout') ||
    message.includes('socket') ||
    message.includes('high demand') ||
    message.includes('unavailable') ||
    message.includes('rate limit') ||
    message.includes('too many requests')
  ) {
    return true;
  }
  for (const s of TRANSIENT_STATUS_CODES) {
    if (message.includes(String(s))) return true;
  }
  return false;
}

export async function withTransientRetry<T>(
  fn: (attempt: number) => Promise<T>,
  options: TransientRetryOptions = {}
): Promise<TransientRetryResult<T>> {
  const maxAttempts = Math.max(1, Math.floor(options.attempts ?? 3));
  const baseDelayMs = Math.max(0, options.baseDelayMs ?? 250);
  const maxDelayMs = Math.max(baseDelayMs, options.maxDelayMs ?? 2000);
  const isTransient = options.isTransient ?? isTransientProviderError;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const random = options.random ?? Math.random;

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const value = await fn(attempt);
      return { value, attempts: attempt };
    } catch (err) {
      lastError = err;
      if (attempt >= maxAttempts || !isTransient(err)) {
        throw err;
      }
      const backoff = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
      const jitter = Math.floor(random() * baseDelayMs);
      const delayMs = backoff + jitter;
      options.onRetry?.({ attempt: attempt + 1, delayMs, error: err });
      await sleep(delayMs);
    }
  }
  throw lastError;
}
