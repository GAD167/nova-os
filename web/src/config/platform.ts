export type NovaPlatform = 'android' | 'laptop';

export function detectPlatform(userAgent?: string): NovaPlatform {
  const ua = userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '');
  return /android/i.test(ua) ? 'android' : 'laptop';
}

export function isViteDevHost(): boolean {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname;
  return Boolean(import.meta.env?.DEV) && (host === 'localhost' || host === '127.0.0.1');
}

export interface AutoBackendTargets {
  platform: NovaPlatform;
  companionBaseUrl: string;
  freeAiBaseUrl: string;
  nvidiaBaseUrl: string;
  useRelay: boolean;
}

/**
 * Smart backend auto-routing:
 * - On Laptop in Vite dev mode: /api/freeai/v1 and /api/nvidia/v1 (Vite proxy)
 * - On Laptop standalone (127.0.0.1:8765): http://127.0.0.1:8765/proxy/{provider}/v1
 * - On Android: automatically falls back to the configured Cloudflare Worker Relay URL
 */
export function resolveAutoBackend(options: {
  relayWorkerUrl: string;
  userAgent?: string;
  devMode?: boolean;
}): AutoBackendTargets {
  const platform = detectPlatform(options.userAgent);
  const relay = options.relayWorkerUrl.trim().replace(/\/+$/, '');
  const devMode = options.devMode ?? isViteDevHost();

  if (platform === 'android' && relay) {
    return {
      platform,
      companionBaseUrl: 'http://127.0.0.1:8765',
      freeAiBaseUrl: `${relay}/freeai/v1`,
      nvidiaBaseUrl: `${relay}/nvidia/v1`,
      useRelay: true,
    };
  }

  if (platform === 'laptop' && devMode) {
    return {
      platform,
      companionBaseUrl: 'http://127.0.0.1:8765',
      freeAiBaseUrl: '/api/freeai/v1',
      nvidiaBaseUrl: '/api/nvidia/v1',
      useRelay: false,
    };
  }

  return {
    platform,
    companionBaseUrl: 'http://127.0.0.1:8765',
    freeAiBaseUrl: 'http://127.0.0.1:8765/proxy/freeai/v1',
    nvidiaBaseUrl: 'http://127.0.0.1:8765/proxy/nvidia/v1',
    useRelay: false,
  };
}
