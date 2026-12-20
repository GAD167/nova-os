import { resolveAutoBackend } from '../config/platform';
import { isValidHeaderValue, redactKeyStatus, stripBearerAndQuotes } from '../config/settings';
import type {
  ActiveBrainBadge,
  ChatMessage,
  ModelInfo,
  ModelSlot,
  NovaSettings,
  OpenAiTool,
  ProviderId,
} from '../types/nova';
import {
  ProviderCircuitBreaker,
  ProviderError,
  isRetryableHttpStatus,
  type ProviderAttempt,
} from './circuitBreaker';

export const FREEAI_DIRECT_URL = 'https://www.freeai.com/api/v1';
export const NVIDIA_DIRECT_URL = 'https://integrate.api.nvidia.com/v1';
export const GROQ_BASE_URL = 'https://api.groq.com/openai/v1';
export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';

export const INVALID_HEADER_MESSAGE =
  'API key or token contains invalid characters. Please re-paste it in Settings.';

/**
 * Validates and trims all HTTP header values before passing them to fetch().
 * Logs ONLY the failing header key (never the secret value) and throws a clear error
 * if any value contains non-printable / non-ISO-8859-1 characters.
 */
export function buildSafeHeaders(
  rawHeaders: Record<string, string | undefined>,
  provider?: ProviderId,
): Record<string, string> {
  const safe: Record<string, string> = {};

  for (const [headerName, rawValue] of Object.entries(rawHeaders)) {
    if (rawValue === undefined) continue;
    const trimmed = rawValue.trim();
    if (!trimmed) continue;

    if (!isValidHeaderValue(trimmed)) {
      console.error(`[NOVA] Header validation failed for header key: "${headerName}"`);
      if (provider) {
        throw new ProviderError(provider, INVALID_HEADER_MESSAGE, { retryable: false });
      }
      throw new Error(INVALID_HEADER_MESSAGE);
    }

    safe[headerName] = trimmed;
  }

  return safe;
}

/**
 * Validates a raw API key or pairing token destined for a specific HTTP header.
 * Returns the trimmed value on success, or throws INVALID_HEADER_MESSAGE while logging
 * only the header key name.
 */
export function sanitizeAuthToken(
  rawToken: string,
  headerName: string,
  provider?: ProviderId,
): string {
  const cleaned = stripBearerAndQuotes(rawToken);
  if (!cleaned) return '';
  if (!isValidHeaderValue(cleaned)) {
    console.error(`[NOVA] Header validation failed for header key: "${headerName}"`);
    if (provider) {
      throw new ProviderError(provider, INVALID_HEADER_MESSAGE, { retryable: false });
    }
    throw new Error(INVALID_HEADER_MESSAGE);
  }
  return cleaned;
}

function formatAuthDiag(apiKey: string): string {
  if (!apiKey) return 'auth=MISSING (save key in Settings)';
  return `auth=sent (${redactKeyStatus(apiKey)}, ${apiKey.length} chars)`;
}

function normalizeProxyProviderBase(rawUrl: string, providerSegment: string): string {
  const base = trimTrailingSlash(rawUrl);
  if (/\.workers\.dev$/i.test(base)) {
    return `${base}/${providerSegment}/v1`;
  }
  return base.endsWith('/v1') ? base : `${base}/v1`;
}

function trimTrailingSlash(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

export function resolveFreeAiBaseUrl(settings: NovaSettings): string {
  const auto = resolveAutoBackend({ relayWorkerUrl: settings.relayWorkerUrl });
  if (auto.platform === 'android' && auto.useRelay) {
    return auto.freeAiBaseUrl;
  }
  if (settings.freeAiRouteMode === 'proxy' && settings.freeAiProxyUrl.trim()) {
    return normalizeProxyProviderBase(settings.freeAiProxyUrl, 'freeai');
  }
  if (settings.freeAiRouteMode === 'proxy') {
    return auto.freeAiBaseUrl;
  }
  return FREEAI_DIRECT_URL;
}

export function resolveNvidiaBaseUrl(settings: NovaSettings): string {
  const auto = resolveAutoBackend({ relayWorkerUrl: settings.relayWorkerUrl });
  if (auto.platform === 'android' && auto.useRelay) {
    return auto.nvidiaBaseUrl;
  }
  if (settings.nvidiaRouteMode === 'companion' && settings.companionProxyUrl.trim()) {
    const base = trimTrailingSlash(settings.companionProxyUrl);
    return base.endsWith('/v1') ? base : `${base}/v1`;
  }
  if (settings.nvidiaRouteMode === 'relay' && settings.relayWorkerUrl.trim()) {
    const base = trimTrailingSlash(settings.relayWorkerUrl);
    return base.endsWith('/v1') ? base : `${base}/v1`;
  }
  if (settings.nvidiaRouteMode === 'companion') {
    return auto.nvidiaBaseUrl;
  }
  return NVIDIA_DIRECT_URL;
}

export function getProviderBaseUrl(provider: ProviderId, settings: NovaSettings): string {
  if (provider === 'freeai') return resolveFreeAiBaseUrl(settings);
  if (provider === 'nvidia') return resolveNvidiaBaseUrl(settings);
  if (provider === 'groq') return GROQ_BASE_URL;
  return OPENROUTER_BASE_URL;
}

export function getProviderApiKey(provider: ProviderId, settings: NovaSettings): string {
  if (provider === 'freeai') return settings.freeAiApiKey.trim();
  if (provider === 'nvidia') return settings.nvidiaApiKey.trim();
  if (provider === 'groq') return settings.groqApiKey.trim();
  return settings.openRouterApiKey.trim();
}

export function resolveSelectableModels(
  models: ModelInfo[],
  filter?: (model: ModelInfo) => boolean,
): ModelInfo[] {
  if (!filter) return models;
  const filtered = models.filter(filter);
  return filtered.length > 0 ? filtered : models;
}

/**
 * Picks the best valid model from a fetched list for a given slot.
 * Keeps `currentModel` if it is non-empty and still present; otherwise auto-selects
 * the first matching instruct/chat/slot model (falling back to the first fetched model).
 */
export function pickPreferredModel(
  models: ModelInfo[],
  slot: ModelSlot,
  currentModel: string,
): string {
  const trimmed = currentModel.trim();
  if (models.length === 0) return trimmed;
  if (trimmed && models.some((m) => m.id === trimmed)) {
    return trimmed;
  }

  const nonChatRe =
    /(embed|rerank|reward|guard|parse|ocr|clip|whisper|tts|audio|retriever|detector|calibration|gliner|pii)/i;
  const instructChatRe = /(instruct|chat|-it\b|llama|qwen|gemma|mistral|nemotron|minimax|kimi)/i;
  const codingRe = /(deepseek|coder|reasoning|kimi|ultra|code|starcoder|qwen|nemotron|instruct|chat)/i;
  const visionRe = /(vision|-vl\b|_vl\b|vl-|vlm|omni|multimodal|paligemma|neva|vila|kosmos|pixtral|llava|gemma-3)/i;

  if (slot === 'vision') {
    const vlm = models.find((m) => visionRe.test(m.id) && !nonChatRe.test(m.id));
    if (vlm) return vlm.id;
  }

  if (slot === 'reasoning') {
    const reasoner = models.find(
      (m) => /(reasoning|think|r1|ultra|deepseek|kimi|auto\/reasoning)/i.test(m.id) && !nonChatRe.test(m.id),
    );
    if (reasoner) return reasoner.id;
  }

  if (slot === 'coding') {
    const preferredCoder = models.find(
      (m) => /(deepseek|[-_]coder|\bcoder\b|auto\/coding|reasoning|ultra|kimi)/i.test(m.id) && !nonChatRe.test(m.id),
    );
    if (preferredCoder) return preferredCoder.id;
    const coder = models.find((m) => codingRe.test(m.id) && !nonChatRe.test(m.id));
    if (coder) return coder.id;
  }

  if (slot === 'fast') {
    const textChat = models.find(
      (m) => instructChatRe.test(m.id) && !nonChatRe.test(m.id) && !visionRe.test(m.id),
    );
    if (textChat) return textChat.id;
  }

  const chat = models.find((m) => instructChatRe.test(m.id) && !nonChatRe.test(m.id));
  if (chat) return chat.id;

  const anyInstruct = models.find((m) => /(instruct|chat)/i.test(m.id));
  if (anyInstruct) return anyInstruct.id;

  return models[0].id;
}

export async function fetchAvailableModels(
  provider: ProviderId,
  settings: NovaSettings,
): Promise<ModelInfo[]> {
  const baseUrl = getProviderBaseUrl(provider, settings);
  const rawKey = getProviderApiKey(provider, settings);

  if (!rawKey && (provider === 'freeai' || provider === 'groq' || provider === 'openrouter')) {
    throw new Error(`Enter and save your ${provider.toUpperCase()} API key first.`);
  }
  if (!rawKey && provider === 'nvidia' && settings.nvidiaRouteMode === 'direct') {
    throw new Error('Enter your NVIDIA NIM API key (nvapi-...) first.');
  }

  const apiKey = sanitizeAuthToken(rawKey, 'Authorization', provider);
  const headers = buildSafeHeaders(
    {
      Authorization: apiKey ? `Bearer ${apiKey}` : undefined,
    },
    provider,
  );

  let res: Response;
  try {
    res = await fetch(`${baseUrl}/models`, { method: 'GET', headers });
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'Network error';
    if (provider === 'nvidia' && settings.nvidiaRouteMode === 'direct') {
      throw new Error(
        `CORS/Network blocked direct NVIDIA NIM request (${reason}). Switch Route Mode to Companion Proxy (Phase 2) or Cloudflare Relay URL.`,
      );
    }
    throw new Error(`Could not reach ${provider.toUpperCase()} at ${baseUrl}: ${reason}`);
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    const diag = res.status === 401 ? ` [${formatAuthDiag(apiKey)} · ${baseUrl}]` : '';
    throw new Error(`${provider.toUpperCase()} HTTP ${res.status}${diag}: ${text.slice(0, 180) || res.statusText}`);
  }

  const json = (await res.json()) as { data?: Array<{ id: string; name?: string }> };
  const rows = Array.isArray(json.data) ? json.data : [];

  const models = rows
    .filter((m) => typeof m.id === 'string' && m.id.length > 0)
    .map((m) => ({ id: m.id, label: m.name ?? m.id }))
    .sort((a, b) => a.id.localeCompare(b.id));

  if (provider === 'openrouter') {
    const freeOnly = models.filter((m) => m.id === 'openrouter/free' || m.id.endsWith(':free'));
    if (freeOnly.length > 0) return freeOnly;
  }

  return models;
}

export interface StreamChatOptions {
  messages: ChatMessage[];
  slot: ModelSlot;
  settings: NovaSettings;
  breaker: ProviderCircuitBreaker;
  signal?: AbortSignal;
  temperature?: number;
  maxTokens?: number;
  tools?: OpenAiTool[];
  onToken: (delta: string) => void;
  onBrainChange?: (badge: ActiveBrainBadge) => void;
}

async function openChatStream(
  provider: ProviderId,
  baseUrl: string,
  rawApiKey: string,
  model: string,
  messages: ChatMessage[],
  temperature: number,
  maxTokens: number,
  signal: AbortSignal,
  tools?: OpenAiTool[],
): Promise<Response> {
  // Sanitize & validate headers BEFORE try/catch so invalid header errors surface cleanly
  // instead of being rewritten as generic network/CORS errors.
  const apiKey = sanitizeAuthToken(rawApiKey, 'Authorization', provider);
  const headers = buildSafeHeaders(
    {
      'Content-Type': 'application/json',
      Authorization: apiKey ? `Bearer ${apiKey}` : undefined,
      'HTTP-Referer':
        provider === 'openrouter'
          ? typeof window !== 'undefined'
            ? window.location.origin
            : 'https://nova-os.local'
          : undefined,
      'X-Title': provider === 'openrouter' ? 'NOVA OS' : undefined,
    },
    provider,
  );

  const payload: Record<string, unknown> = {
    model,
    messages,
    temperature,
    max_tokens: maxTokens,
    stream: true,
  };
  if (tools && tools.length > 0) {
    payload.tools = tools;
  }

  let res: Response;
  try {
    res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify(payload),
    });
  } catch (err) {
    if (signal.aborted) {
      throw err;
    }
    const reason = err instanceof Error ? err.message : 'Network error';
    const hint =
      (provider === 'nvidia' && baseUrl === NVIDIA_DIRECT_URL) ||
      (provider === 'freeai' && baseUrl === FREEAI_DIRECT_URL)
        ? ' (likely browser CORS block — use local proxy or companion proxy)'
        : '';
    throw new ProviderError(provider, `${reason}${hint}`, { retryable: true });
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const snippet = errText.slice(0, 180) || res.statusText;
    const diag = res.status === 401 ? ` [${formatAuthDiag(apiKey)}]` : '';
    throw new ProviderError(provider, `HTTP ${res.status}${diag}: ${snippet}`, {
      status: res.status,
      retryable: isRetryableHttpStatus(res.status),
    });
  }

  if (!res.body) {
    throw new ProviderError(provider, 'Response body was empty (no stream available)', {
      retryable: true,
    });
  }

  return res;
}

/**
 * Picks the fastest instruct/chat model from a fetched Groq /models list.
 */
export function pickFastestGroqModel(models: ModelInfo[], currentModel = ''): string {
  const nonChat = /(whisper|tts|orpheus|guard|embed|audio|safeguard)/i;
  const chatModels = models.filter((m) => !nonChat.test(m.id));
  const pool = chatModels.length > 0 ? chatModels : models;
  if (pool.length === 0) return currentModel.trim() || 'openai/gpt-oss-20b';

  const preferredPatterns = [
    /llama-3\.1-8b-instant/i,
    /gpt-oss-20b/i,
    /qwen.*(27b|32b|14b|8b)/i,
    /llama-3\.3-70b/i,
    /gpt-oss-120b/i,
  ];
  for (const re of preferredPatterns) {
    const match = pool.find((m) => re.test(m.id));
    if (match) return match.id;
  }
  if (currentModel.trim() && pool.some((m) => m.id === currentModel.trim())) {
    return currentModel.trim();
  }
  return pool[0].id;
}

/**
 * Ordered list of enabled providers for failover:
 * - Fast Voice slot: Groq first when key is present (ultra-low latency) -> FreeAI -> OpenRouter -> Optional NVIDIA
 * - Coding / Reasoning / Vision slots: FreeAI first -> Groq -> OpenRouter -> Optional NVIDIA
 */
export function resolveProviderOrder(
  settings: NovaSettings,
  slot: ModelSlot,
): Array<{ provider: ProviderId; model: string }> {
  const order: Array<{ provider: ProviderId; model: string }> = [];

  const freeAiEntry = settings.freeAiApiKey.trim()
    ? {
        provider: 'freeai' as const,
        model: settings.freeAiModels[slot] || settings.freeAiModels.fast || 'auto/chat:free',
      }
    : null;
  const groqEntry = settings.groqApiKey.trim()
    ? {
        provider: 'groq' as const,
        model: settings.groqModel.trim() || 'openai/gpt-oss-20b',
      }
    : null;
  const openRouterEntry = settings.openRouterApiKey.trim()
    ? {
        provider: 'openrouter' as const,
        model: settings.openRouterModel.trim() || 'openrouter/free',
      }
    : null;
  const nvidiaEntry = settings.nvidiaApiKey.trim()
    ? {
        provider: 'nvidia' as const,
        model: settings.nvidiaModels[slot] || settings.nvidiaModels.fast,
      }
    : null;

  if (slot === 'vision' && settings.visionProvider !== 'auto') {
    const selected =
      settings.visionProvider === 'freeai'
        ? freeAiEntry
        : settings.visionProvider === 'groq'
          ? groqEntry
          : settings.visionProvider === 'openrouter'
            ? openRouterEntry
            : nvidiaEntry;
    if (selected) {
      const overrideModel = settings.visionModel.trim() || selected.model;
      order.push({ provider: selected.provider, model: overrideModel });
    }
    for (const fallback of [freeAiEntry, groqEntry, openRouterEntry, nvidiaEntry]) {
      if (fallback && !order.some((o) => o.provider === fallback.provider)) {
        order.push(fallback);
      }
    }
    return order;
  }

  if (slot === 'fast' && groqEntry) {
    order.push(groqEntry);
    if (freeAiEntry) order.push(freeAiEntry);
  } else {
    if (freeAiEntry) order.push(freeAiEntry);
    if (groqEntry) order.push(groqEntry);
  }

  if (openRouterEntry) order.push(openRouterEntry);
  if (nvidiaEntry) order.push(nvidiaEntry);

  return order;
}

export async function streamChatCompletion(options: StreamChatOptions): Promise<{
  fullText: string;
  badge: ActiveBrainBadge;
}> {
  const { messages, slot, settings, breaker, signal, tools, onToken, onBrainChange } = options;
  const temperature = options.temperature ?? 0.45;
  const maxTokens = options.maxTokens ?? 1024;

  const attempts: ProviderAttempt<Response>[] = resolveProviderOrder(settings, slot).map(
    ({ provider, model }) => ({
      provider,
      model,
      run: (sig) =>
        openChatStream(
          provider,
          getProviderBaseUrl(provider, settings),
          getProviderApiKey(provider, settings),
          model,
          messages,
          temperature,
          maxTokens,
          sig,
          tools,
        ),
    }),
  );

  const failover = await breaker.execute(attempts, signal);
  const badge: ActiveBrainBadge = {
    provider: failover.provider,
    model: failover.model,
    latencyMs: failover.latencyMs,
    fallbackUsed: failover.fallbackUsed,
  };
  onBrainChange?.(badge);

  const reader = failover.value.body!.getReader();
  const decoder = new TextDecoder();
  let sseBuffer = '';
  let fullText = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    sseBuffer += decoder.decode(value, { stream: true });

    const lines = sseBuffer.split(/\r?\n/);
    sseBuffer = lines.pop() ?? '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const payload = trimmed.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;

      try {
        const json = JSON.parse(payload) as {
          choices?: Array<{ delta?: { content?: string }; text?: string }>;
        };
        const delta = json.choices?.[0]?.delta?.content ?? json.choices?.[0]?.text ?? '';
        if (delta) {
          fullText += delta;
          onToken(delta);
        }
      } catch {
        // Ignore partial non-JSON heartbeat lines
      }
    }
  }

  return { fullText, badge };
}
