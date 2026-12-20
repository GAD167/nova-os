import { describe, expect, it } from 'vitest';
import {
  MemoryStore,
  inferMemoryCategory,
  matchMemoryCommand,
} from '../src/memory/memoryStore';
import { checkMemoryPrivacy } from '../src/memory/privacyGuard';
import { DEFAULT_SETTINGS } from '../src/config/settings';
import {
  buildSyncPayload,
  decryptSyncBundle,
  encryptSyncBundle,
} from '../src/sync/encryptedSync';

describe('Sprint 5 — Local Privacy Guard & Long-Term Memory', () => {
  it('blocks API keys, passwords, OTPs, and sensitive numbers while allowing normal facts', () => {
    expect(checkMemoryPrivacy('my password is supersecret123').allowed).toBe(false);
    expect(checkMemoryPrivacy('otp is 482910').allowed).toBe(false);
    expect(checkMemoryPrivacy('key nvapi-1234567890abcdef').allowed).toBe(false);
    expect(checkMemoryPrivacy('card 4532 1488 0343 6467').allowed).toBe(false);
    expect(checkMemoryPrivacy('aadhaar 1234 5678 9012').allowed).toBe(false);

    expect(checkMemoryPrivacy('My cardiac prototype uses an ESP32 and percussion motor').allowed).toBe(true);
    expect(inferMemoryCategory('My cardiac prototype uses ESP32')).toBe('project');
    expect(inferMemoryCategory('I prefer concise Tanglish replies')).toBe('preference');
  });

  it('parses natural voice/text memory commands cleanly', () => {
    expect(matchMemoryCommand('Remember that I prefer dark themes')).toEqual({
      type: 'remember',
      text: 'I prefer dark themes',
    });
    expect(matchMemoryCommand('What do you remember about cardiac?')).toEqual({
      type: 'recall',
      query: 'cardiac',
    });
    expect(matchMemoryCommand('Forget dark themes')).toEqual({
      type: 'forget',
      query: 'dark themes',
    });
    expect(matchMemoryCommand('Clear memory')).toEqual({ type: 'clear' });
    expect(matchMemoryCommand('tell me a joke')).toBeNull();
  });

  it('supports add, search, update, forget, and blocks sensitive writes', async () => {
    const store = new MemoryStore();
    await store.clear();

    const blocked = await store.add('my api key is gsk_abcdef1234567890');
    expect(blocked.ok).toBe(false);

    const added = await store.add('NOVA project targets Windows and Android');
    expect(added.ok).toBe(true);
    expect((await store.search('Windows')).length).toBe(1);

    await store.update(added.item!.id, 'NOVA project targets Windows Laptop and Android PWA');
    expect((await store.search('Android PWA')).length).toBe(1);

    const removed = await store.forgetMatching('Android PWA');
    expect(removed).toBe(1);
    expect((await store.list()).length).toBe(0);
  });
});

describe('Sprint 5 — AES-GCM Encrypted Sync (.nova-sync)', () => {
  it('strips API keys by default and round-trips cleanly via PBKDF2 + AES-GCM', async () => {
    const settings = {
      ...structuredClone(DEFAULT_SETTINGS),
      freeAiApiKey: 'secret-freeai-key',
      groqApiKey: 'gsk_secret123',
      replyLanguage: 'tanglish' as const,
    };

    const stripped = buildSyncPayload({
      settings,
      memories: [
        { id: 'm1', text: 'Uses VS Code', category: 'preference', createdAt: 1, updatedAt: 1 },
      ],
      includeApiKeys: false,
    });
    expect(stripped.includesApiKeys).toBe(false);
    expect(stripped.settings.freeAiApiKey).toBeUndefined();
    expect(stripped.settings.groqApiKey).toBeUndefined();

    const envelope = await encryptSyncBundle(stripped, 'MyStrongPass99');
    expect(envelope.format).toBe('nova-sync-aes-gcm-v1');
    expect(envelope.ciphertextB64).not.toContain('Uses VS Code');

    const decoded = await decryptSyncBundle(envelope, 'MyStrongPass99');
    expect(decoded.memories[0].text).toBe('Uses VS Code');
    expect(decoded.settings.replyLanguage).toBe('tanglish');
    expect(decoded.settings.freeAiApiKey).toBeUndefined();

    await expect(decryptSyncBundle(envelope, 'WrongPassphrase')).rejects.toThrow(
      /Wrong passphrase/,
    );
  });

  it('includes API keys only when explicitly opted in', () => {
    const settings = {
      ...structuredClone(DEFAULT_SETTINGS),
      freeAiApiKey: 'secret-freeai-key',
    };
    const withKeys = buildSyncPayload({
      settings,
      memories: [],
      includeApiKeys: true,
    });
    expect(withKeys.includesApiKeys).toBe(true);
    expect(withKeys.settings.freeAiApiKey).toBe('secret-freeai-key');
  });
});
