import type { NovaSettings } from '../types/nova';

const STORAGE_KEY = 'nova_os_settings_v1';

export function getDefaultFreeAiProxyUrl(): string {
  if (
    typeof window !== 'undefined' &&
    Boolean(import.meta.env?.DEV) &&
    (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')
  ) {
    return '/api/freeai/v1';
  }
  return 'http://127.0.0.1:8765/proxy/freeai';
}

export function getDefaultCompanionProxyUrl(): string {
  if (
    typeof window !== 'undefined' &&
    Boolean(import.meta.env?.DEV) &&
    (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')
  ) {
    return '/api/nvidia/v1';
  }
  return 'http://127.0.0.1:8765/proxy/nvidia';
}

export const DEFAULT_SETTINGS: NovaSettings = {
  freeAiApiKey: '',
  freeAiRouteMode: 'proxy',
  freeAiProxyUrl: getDefaultFreeAiProxyUrl(),
  freeAiModels: {
    fast: 'auto/chat:free',
    coding: 'auto/coding:free',
    reasoning: 'auto/reasoning:free',
    vision: 'auto/chat:free',
  },

  groqApiKey: '',
  groqModel: 'openai/gpt-oss-120b',

  openRouterApiKey: '',
  openRouterModel: 'openrouter/free',

  nvidiaApiKey: '',
  nvidiaRouteMode: 'companion',
  companionProxyUrl: getDefaultCompanionProxyUrl(),
  relayWorkerUrl: '',
  nvidiaModels: {
    fast: 'meta/llama-3.3-70b-instruct',
    coding: 'deepseek-ai/deepseek-v4.1-flash',
    reasoning: 'deepseek-ai/deepseek-v4.1-flash',
    vision: 'meta/llama-3.2-11b-vision-instruct',
  },

  firstByteTimeoutMs: 25_000,
  voiceSilenceMs: 850,
  visionProvider: 'auto',
  visionModel: '',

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

export const PRINTABLE_ASCII_RE = /^[\x20-\x7E]+$/;
const MASKED_CHAR_RE = /[•●◦∙·∗]/;
const ONLY_MASK_RE = /^[*\u2022\u25CF\u25E6\u2219\u00B7\u2217\s]+$/;

/**
 * Returns true if the string looks like masked placeholder dots (e.g. "••••" or "****")
 * that must never be persisted as a real API key.
 */
export function isMaskedPlaceholder(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  return MASKED_CHAR_RE.test(trimmed) || ONLY_MASK_RE.test(trimmed);
}

/**
 * Returns true when a value contains only printable ASCII (ISO-8859-1 safe) characters
 * suitable for HTTP RequestInit headers.
 */
export function isValidHeaderValue(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length > 0 && PRINTABLE_ASCII_RE.test(trimmed);
}

/**
 * Trims surrounding whitespace and rejects masked placeholders.
 * Does NOT silently strip internal non-ASCII characters so invalid keys fail validation clearly.
 */
export function normalizeSecretInput(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || isMaskedPlaceholder(trimmed)) return '';
  return trimmed;
}

/**
 * Resolves a Settings password-field update safely:
 * - Empty input keeps the existing saved secret (unless explicitly cleared elsewhere).
 * - Masked placeholder dots ("••••") are ignored and never overwrite a real secret.
 */
export function resolveSecretUpdate(inputValue: string, existingValue: string): {
  value: string;
  ignoredMasked: boolean;
} {
  const trimmed = inputValue.trim();
  if (!trimmed) {
    return { value: isMaskedPlaceholder(existingValue) ? '' : existingValue.trim(), ignoredMasked: false };
  }
  if (isMaskedPlaceholder(trimmed)) {
    return { value: isMaskedPlaceholder(existingValue) ? '' : existingValue.trim(), ignoredMasked: true };
  }
  return { value: trimmed, ignoredMasked: false };
}

export function loadSettings(): NovaSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return {
        ...structuredClone(DEFAULT_SETTINGS),
        freeAiProxyUrl: getDefaultFreeAiProxyUrl(),
        companionProxyUrl: getDefaultCompanionProxyUrl(),
      };
    }
    const parsed = JSON.parse(raw) as Partial<NovaSettings>;
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      freeAiApiKey: normalizeSecretInput(parsed.freeAiApiKey ?? ''),
      freeAiProxyUrl:
        typeof parsed.freeAiProxyUrl === 'string' && parsed.freeAiProxyUrl.trim()
          ? parsed.freeAiProxyUrl.trim()
          : getDefaultFreeAiProxyUrl(),
      freeAiModels: {
        ...DEFAULT_SETTINGS.freeAiModels,
        ...(parsed.freeAiModels ?? {}),
      },
      companionProxyUrl:
        typeof parsed.companionProxyUrl === 'string' && parsed.companionProxyUrl.trim()
          ? parsed.companionProxyUrl.trim()
          : getDefaultCompanionProxyUrl(),
      nvidiaApiKey: normalizeSecretInput(parsed.nvidiaApiKey ?? ''),
      groqApiKey: normalizeSecretInput(parsed.groqApiKey ?? ''),
      openRouterApiKey: normalizeSecretInput(parsed.openRouterApiKey ?? ''),
      nvidiaModels: {
        ...DEFAULT_SETTINGS.nvidiaModels,
        ...(parsed.nvidiaModels ?? {}),
      },
      firstByteTimeoutMs:
        typeof parsed.firstByteTimeoutMs === 'number' && Number.isFinite(parsed.firstByteTimeoutMs)
          ? Math.max(2_000, Math.min(120_000, Math.round(parsed.firstByteTimeoutMs)))
          : DEFAULT_SETTINGS.firstByteTimeoutMs,
      voiceSilenceMs:
        typeof parsed.voiceSilenceMs === 'number' && Number.isFinite(parsed.voiceSilenceMs)
          ? Math.max(400, Math.min(2_500, Math.round(parsed.voiceSilenceMs)))
          : DEFAULT_SETTINGS.voiceSilenceMs,
      visionProvider:
        parsed.visionProvider === 'freeai' ||
        parsed.visionProvider === 'groq' ||
        parsed.visionProvider === 'openrouter' ||
        parsed.visionProvider === 'nvidia'
          ? parsed.visionProvider
          : 'auto',
      visionModel: typeof parsed.visionModel === 'string' ? parsed.visionModel.trim() : '',
    };
  } catch {
    return structuredClone(DEFAULT_SETTINGS);
  }
}

export function saveSettings(settings: NovaSettings): void {
  try {
    const existing = loadSettings();
    const persistKey = (candidate: string, previous: string): string => {
      const trimmed = candidate.trim();
      if (!trimmed) return '';
      if (isMaskedPlaceholder(trimmed)) return previous;
      return trimmed;
    };
    const sanitized: NovaSettings = {
      ...settings,
      freeAiApiKey: persistKey(settings.freeAiApiKey, existing.freeAiApiKey),
      nvidiaApiKey: persistKey(settings.nvidiaApiKey, existing.nvidiaApiKey),
      groqApiKey: persistKey(settings.groqApiKey, existing.groqApiKey),
      openRouterApiKey: persistKey(settings.openRouterApiKey, existing.openRouterApiKey),
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(sanitized));
  } catch {
    // Storage may be full or disabled in strict private browsing.
  }
}

/**
 * Returns a redacted summary safe for UI diagnostics (never prints raw API keys).
 */
export function redactKeyStatus(key: string): string {
  const trimmed = key.trim();
  if (!trimmed || isMaskedPlaceholder(trimmed)) return 'Not set';
  if (trimmed.length <= 8) return 'Set (****)';
  return `Set (…${trimmed.slice(-4)})`;
}
