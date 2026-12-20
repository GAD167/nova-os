import type { NovaSettings } from '../types/nova';

const STORAGE_KEY = 'nova_os_settings_v1';

export const DEFAULT_SETTINGS: NovaSettings = {
  nvidiaApiKey: '',
  nvidiaRouteMode: 'companion',
  companionProxyUrl: 'http://127.0.0.1:8765/proxy/nvidia',
  relayWorkerUrl: '',
  nvidiaModels: {
    fast: 'meta/llama-3.3-70b-instruct',
    coding: 'deepseek-ai/deepseek-v4.1-flash',
    vision: 'meta/llama-3.2-11b-vision-instruct',
  },

  groqApiKey: '',
  groqModel: 'openai/gpt-oss-120b',

  openRouterApiKey: '',
  openRouterModel: 'openrouter/free',

  replyLanguage: 'english',
  translatorSourceLang: 'ta-IN',
  translatorTargetLang: 'en-US',
  voiceName: '',
  speechRate: 1.04,

  clapEnabled: false,
  voiceWakeEnabled: false,
  clapSnrThreshold: 6.5,
  clapAmbientFloor: 0.008,
  clapZcrThreshold: 0.16,

  gestureEnabled: false,
  qualityTier: 'auto',
};

export function loadSettings(): NovaSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return structuredClone(DEFAULT_SETTINGS);
    const parsed = JSON.parse(raw) as Partial<NovaSettings>;
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      nvidiaModels: {
        ...DEFAULT_SETTINGS.nvidiaModels,
        ...(parsed.nvidiaModels ?? {}),
      },
    };
  } catch {
    return structuredClone(DEFAULT_SETTINGS);
  }
}

export function saveSettings(settings: NovaSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Storage may be full or disabled in strict private browsing.
  }
}

/**
 * Returns a redacted summary safe for UI diagnostics (never prints raw API keys).
 */
export function redactKeyStatus(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return 'Not set';
  if (trimmed.length <= 8) return 'Set (****)';
  return `Set (…${trimmed.slice(-4)})`;
}
