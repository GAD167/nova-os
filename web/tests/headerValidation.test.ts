import { describe, expect, it, vi } from 'vitest';
import {
  INVALID_HEADER_MESSAGE,
  buildSafeHeaders,
  sanitizeAuthToken,
} from '../src/brain/providers';
import {
  isMaskedPlaceholder,
  isValidHeaderValue,
  resolveSecretUpdate,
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
});
