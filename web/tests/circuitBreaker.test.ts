import { describe, expect, it } from 'vitest';
import {
  ProviderCircuitBreaker,
  ProviderError,
  isRetryableHttpStatus,
} from '../src/brain/circuitBreaker';

describe('ProviderCircuitBreaker', () => {
  it('fails over from NVIDIA 429 to Groq seamlessly', async () => {
    const breaker = new ProviderCircuitBreaker({ timeoutMs: 2000, failureThreshold: 2 });
    const res = await breaker.execute([
      {
        provider: 'nvidia',
        model: 'meta/llama-3.3-70b-instruct',
        run: async () => {
          throw new ProviderError('nvidia', 'HTTP 429 Rate limited', { status: 429, retryable: true });
        },
      },
      {
        provider: 'groq',
        model: 'openai/gpt-oss-120b',
        run: async () => 'ok-from-groq',
      },
    ]);

    expect(res.provider).toBe('groq');
    expect(res.value).toBe('ok-from-groq');
    expect(res.fallbackUsed).toBe(true);
    expect(res.attempts[0].error).toContain('429');
  });

  it('opens circuit after repeated failures and recovers after cooldown', async () => {
    let clock = 1000;
    const breaker = new ProviderCircuitBreaker({
      failureThreshold: 2,
      cooldownMs: 10_000,
      now: () => clock,
    });

    breaker.recordFailure('nvidia');
    expect(breaker.isOpen('nvidia')).toBe(false);
    breaker.recordFailure('nvidia');
    expect(breaker.isOpen('nvidia')).toBe(true);

    let nvidiaCalled = false;
    const res = await breaker.execute([
      {
        provider: 'nvidia',
        model: 'm1',
        run: async () => {
          nvidiaCalled = true;
          return 'nv';
        },
      },
      {
        provider: 'openrouter',
        model: 'openrouter/free',
        run: async () => 'or',
      },
    ]);
    expect(nvidiaCalled).toBe(false);
    expect(res.provider).toBe('openrouter');
    expect(res.fallbackUsed).toBe(true);

    // Advance past cooldown window
    clock = 12_000;
    expect(breaker.isOpen('nvidia')).toBe(false);
  });

  it('fails over on first-byte timeout', async () => {
    const breaker = new ProviderCircuitBreaker({ timeoutMs: 40 });
    const res = await breaker.execute([
      {
        provider: 'nvidia',
        model: 'slow',
        run: (signal) =>
          new Promise<string>((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })));
          }),
      },
      {
        provider: 'groq',
        model: 'fast',
        run: async () => 'fast-ok',
      },
    ]);

    expect(res.provider).toBe('groq');
    expect(res.value).toBe('fast-ok');
  });

  it('throws descriptive error when no providers are configured', async () => {
    const breaker = new ProviderCircuitBreaker();
    await expect(breaker.execute([])).rejects.toThrow(/No AI provider configured/);
  });

  it('classifies HTTP 429 and 5xx as retryable', () => {
    expect(isRetryableHttpStatus(429)).toBe(true);
    expect(isRetryableHttpStatus(500)).toBe(true);
    expect(isRetryableHttpStatus(503)).toBe(true);
    expect(isRetryableHttpStatus(401)).toBe(false);
    expect(isRetryableHttpStatus(400)).toBe(false);
  });
});
