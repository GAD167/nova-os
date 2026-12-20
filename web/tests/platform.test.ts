import { describe, expect, it } from 'vitest';
import { detectPlatform, resolveAutoBackend } from '../src/config/platform';

describe('Sprint 4 — auto-platform backend routing', () => {
  it('detects Android vs Laptop accurately', () => {
    expect(detectPlatform('Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/130.0')).toBe('android');
    expect(detectPlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0')).toBe('laptop');
  });

  it('routes Laptop dev mode to Vite proxy and standalone prod to 127.0.0.1:8765', () => {
    expect(
      resolveAutoBackend({
        relayWorkerUrl: 'https://nova.workers.dev',
        userAgent: 'Windows NT 10.0',
        devMode: true,
      }),
    ).toMatchObject({
      platform: 'laptop',
      freeAiBaseUrl: '/api/freeai/v1',
      nvidiaBaseUrl: '/api/nvidia/v1',
      useRelay: false,
    });

    expect(
      resolveAutoBackend({
        relayWorkerUrl: 'https://nova.workers.dev',
        userAgent: 'Windows NT 10.0',
        devMode: false,
      }),
    ).toMatchObject({
      platform: 'laptop',
      freeAiBaseUrl: 'http://127.0.0.1:8765/proxy/freeai/v1',
      nvidiaBaseUrl: 'http://127.0.0.1:8765/proxy/nvidia/v1',
      useRelay: false,
    });
  });

  it('routes Android automatically to the Cloudflare Relay URL when configured', () => {
    expect(
      resolveAutoBackend({
        relayWorkerUrl: 'https://nova-relay.example.workers.dev/',
        userAgent: 'Linux; Android 14',
        devMode: false,
      }),
    ).toEqual({
      platform: 'android',
      companionBaseUrl: 'http://127.0.0.1:8765',
      freeAiBaseUrl: 'https://nova-relay.example.workers.dev/freeai/v1',
      nvidiaBaseUrl: 'https://nova-relay.example.workers.dev/nvidia/v1',
      useRelay: true,
    });
  });
});
