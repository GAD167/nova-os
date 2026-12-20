import type { ProviderId } from '../types/nova';

export class ProviderError extends Error {
  readonly provider: ProviderId;
  readonly status?: number;
  readonly retryable: boolean;

  constructor(
    provider: ProviderId,
    message: string,
    options?: { status?: number; retryable?: boolean },
  ) {
    super(message);
    this.name = 'ProviderError';
    this.provider = provider;
    this.status = options?.status;
    this.retryable = options?.retryable ?? true;
  }
}

export interface ProviderAttempt<T> {
  provider: ProviderId;
  model: string;
  run: (signal: AbortSignal) => Promise<T>;
}

export interface FailoverResult<T> {
  value: T;
  provider: ProviderId;
  model: string;
  latencyMs: number;
  fallbackUsed: boolean;
  attempts: Array<{ provider: ProviderId; model: string; error?: string }>;
}

interface BreakerState {
  consecutiveFailures: number;
  openUntilMs: number;
}

/**
 * Automatic circuit breaker routing across NVIDIA NIM -> Groq -> OpenRouter.
 * Triggers failover on HTTP 429, 5xx, network/CORS errors, or first-byte timeout.
 */
export class ProviderCircuitBreaker {
  private readonly states = new Map<ProviderId, BreakerState>();
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;
  private timeoutMs: number;
  private readonly now: () => number;

  constructor(options?: {
    failureThreshold?: number;
    cooldownMs?: number;
    timeoutMs?: number;
    now?: () => number;
  }) {
    this.failureThreshold = options?.failureThreshold ?? 2;
    this.cooldownMs = options?.cooldownMs ?? 30_000;
    this.timeoutMs = options?.timeoutMs ?? 25_000;
    this.now = options?.now ?? (() => Date.now());
  }

  getTimeoutMs(): number {
    return this.timeoutMs;
  }

  setTimeoutMs(ms: number): void {
    if (Number.isFinite(ms)) {
      this.timeoutMs = Math.max(2_000, Math.min(120_000, Math.round(ms)));
    }
  }

  isOpen(provider: ProviderId): boolean {
    const st = this.states.get(provider);
    if (!st || st.consecutiveFailures < this.failureThreshold) return false;
    if (this.now() >= st.openUntilMs) {
      this.states.set(provider, { consecutiveFailures: 0, openUntilMs: 0 });
      return false;
    }
    return true;
  }

  recordSuccess(provider: ProviderId): void {
    this.states.set(provider, { consecutiveFailures: 0, openUntilMs: 0 });
  }

  recordFailure(provider: ProviderId): void {
    const prev = this.states.get(provider) ?? { consecutiveFailures: 0, openUntilMs: 0 };
    const nextCount = prev.consecutiveFailures + 1;
    this.states.set(provider, {
      consecutiveFailures: nextCount,
      openUntilMs: nextCount >= this.failureThreshold ? this.now() + this.cooldownMs : 0,
    });
  }

  async execute<T>(
    attempts: ProviderAttempt<T>[],
    externalSignal?: AbortSignal,
  ): Promise<FailoverResult<T>> {
    if (attempts.length === 0) {
      throw new Error(
        'No AI provider configured. Open Settings and add your NVIDIA NIM (or Groq / OpenRouter) API key.',
      );
    }

    const log: Array<{ provider: ProviderId; model: string; error?: string }> = [];
    let attemptedAny = false;

    // Try closed-circuit providers first; if all circuits are open, probe in order anyway.
    const candidates = attempts.some((a) => !this.isOpen(a.provider))
      ? attempts.filter((a) => !this.isOpen(a.provider))
      : attempts;

    for (let i = 0; i < candidates.length; i++) {
      const attempt = candidates[i];
      attemptedAny = true;
      const start = this.now();
      const controller = new AbortController();
      const onExternalAbort = () => controller.abort();
      externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
      const timer = setTimeout(() => controller.abort(new Error('first_byte_timeout')), this.timeoutMs);

      try {
        const value = await attempt.run(controller.signal);
        clearTimeout(timer);
        externalSignal?.removeEventListener('abort', onExternalAbort);
        this.recordSuccess(attempt.provider);
        log.push({ provider: attempt.provider, model: attempt.model });
        return {
          value,
          provider: attempt.provider,
          model: attempt.model,
          latencyMs: Math.max(0, this.now() - start),
          fallbackUsed: i > 0 || attempt.provider !== attempts[0].provider,
          attempts: log,
        };
      } catch (err) {
        clearTimeout(timer);
        externalSignal?.removeEventListener('abort', onExternalAbort);

        if (externalSignal?.aborted) {
          throw err;
        }

        const isTimeout =
          controller.signal.aborted ||
          (err instanceof Error && err.name === 'AbortError');
        const message = isTimeout
          ? `Timeout after ${this.timeoutMs}ms waiting for first byte`
          : err instanceof Error
            ? err.message
            : String(err);

        const retryable = err instanceof ProviderError ? err.retryable : true;
        if (retryable) {
          this.recordFailure(attempt.provider);
        }
        log.push({ provider: attempt.provider, model: attempt.model, error: message });

        if (!retryable && i === candidates.length - 1) {
          throw err;
        }
      }
    }

    if (!attemptedAny) {
      throw new Error('All configured AI providers are temporarily unavailable.');
    }

    const summary = log.map((a) => `${a.provider} (${a.model}): ${a.error ?? 'failed'}`).join(' | ');
    throw new Error(`All AI providers failed — ${summary}`);
  }
}

export function isRetryableHttpStatus(status: number): boolean {
  return status === 429 || status === 408 || status >= 500;
}
