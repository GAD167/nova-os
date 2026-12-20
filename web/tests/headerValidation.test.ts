import { describe, expect, it, vi } from 'vitest';
import {
  INVALID_HEADER_MESSAGE,
  buildSafeHeaders,
  fetchAvailableModels,
  resolveFreeAiBaseUrl,
  sanitizeAuthToken,
} from '../src/brain/providers';
import {
  DEFAULT_SETTINGS,
  isMaskedPlaceholder,
  isValidHeaderValue,
  resolveSecretUpdate,
  stripBearerAndQuotes,
} from '../src/config/settings';

describe('header & secret sanitization', () => {
  it('trims valid ASCII tokens and accepts printable ASCII headers', () => {
    expect(isValidHeaderValue('  nvapi-abc123_XYZ  ')).toBe(true);
    expect(sanitizeAuthToken('  nvapi-abc123  ', 'Authorization')).toBe('nvapi-abc123');

    const headers = buildSafeHeaders({
      'Content-Type': ' application/json ',
      Authorization: '  Bearer nvapi-test-123  ',
      'X-Nova-Token': undefined,
    });
    expect(headers).toEqual({
      'Content-Type': 'application/json',
      Authorization: 'Bearer nvapi-test-123',
    });
  });

  it('rejects non-ISO-8859-1 characters and logs ONLY the header key name', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const badSecret = 'nvapi-••••-secret-999';

    expect(isValidHeaderValue(badSecret)).toBe(false);
    expect(() => sanitizeAuthToken(badSecret, 'Authorization', 'nvidia')).toThrow(
      INVALID_HEADER_MESSAGE,
    );
    expect(spy).toHaveBeenCalledTimes(1);
    const logged = String(spy.mock.calls[0][0]);
    expect(logged).toContain('Authorization');
    expect(logged).not.toContain(badSecret);
    expect(logged).not.toContain('secret-999');

    spy.mockRestore();
  });

  it('rejects zero-width spaces and emojis inside buildSafeHeaders', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() =>
      buildSafeHeaders({ 'X-Pairing-Token': 'tok\u200Babc' }),
    ).toThrow(INVALID_HEADER_MESSAGE);
    expect(String(spy.mock.calls[0][0])).toContain('X-Pairing-Token');
    expect(String(spy.mock.calls[0][0])).not.toContain('tok');
    spy.mockRestore();
  });

  it('never allows masked placeholder dots to overwrite saved secrets', () => {
    expect(isMaskedPlaceholder('••••••••')).toBe(true);
    expect(isMaskedPlaceholder('****')).toBe(true);
    expect(isMaskedPlaceholder('nvapi-real1234')).toBe(false);

    expect(resolveSecretUpdate('', 'nvapi-real1234')).toEqual({
      value: 'nvapi-real1234',
      ignoredMasked: false,
    });
    expect(resolveSecretUpdate('••••••••', 'nvapi-real1234')).toEqual({
      value: 'nvapi-real1234',
      ignoredMasked: true,
    });
    expect(resolveSecretUpdate('••••', '')).toEqual({
      value: '',
      ignoredMasked: true,
    });
  });

  it('strips accidental Bearer prefix and wrapping quotes when pasting tokens', () => {
    expect(stripBearerAndQuotes('  Bearer fai_demo_1234  ')).toBe('fai_demo_1234');
    expect(stripBearerAndQuotes('"bearer fai_demo_1234"')).toBe('fai_demo_1234');
    expect(stripBearerAndQuotes("'fai_demo_1234'")).toBe('fai_demo_1234');
    expect(sanitizeAuthToken('Bearer fai_demo_1234', 'Authorization', 'freeai')).toBe(
      'fai_demo_1234',
    );
    expect(resolveSecretUpdate('Bearer fai_new_5678', 'fai_old_1234')).toEqual({
      value: 'fai_new_5678',
      ignoredMasked: false,
    });
  });

  it('fails cleanly before network call when FreeAI key is missing and normalizes bare workers.dev URLs', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const settings = {
      ...structuredClone(DEFAULT_SETTINGS),
      freeAiApiKey: '',
      freeAiRouteMode: 'proxy' as const,
      freeAiProxyUrl: 'https://nova-os-relay.example.workers.dev',
    };

    expect(resolveFreeAiBaseUrl(settings)).toBe(
      'https://nova-os-relay.example.workers.dev/freeai/v1',
    );
    await expect(fetchAvailableModels('freeai', settings)).rejects.toThrow(
      /Enter and save your FREEAI API key first/i,
    );
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});
