import { describe, expect, it } from 'vitest';
import {
  pickPreferredModel,
  resolveFreeAiBaseUrl,
  resolveProviderOrder,
  resolveSelectableModels,
} from '../src/brain/providers';
import { DEFAULT_SETTINGS } from '../src/config/settings';
import type { ModelInfo, NovaSettings } from '../src/types/nova';

const SAMPLE_MODELS: ModelInfo[] = [
  { id: 'bigcode/starcoder2-15b' },
  { id: 'meta/llama-3.2-11b-vision-instruct' },
  { id: 'meta/llama-3.3-70b-instruct' },
  { id: 'nvidia/nv-embedqa-e5-v5' },
  { id: 'qwen/qwen3-coder-480b' },
];

describe('model selection helpers', () => {
  it('falls back to all fetched models when a filter excludes everything', () => {
    const filtered = resolveSelectableModels(SAMPLE_MODELS, (m) => m.id.includes('nonexistent'));
    expect(filtered).toEqual(SAMPLE_MODELS);
    expect(filtered.length).toBe(5);
  });

  it('keeps saved model if it is still available', () => {
    expect(pickPreferredModel(SAMPLE_MODELS, 'fast', 'meta/llama-3.3-70b-instruct')).toBe(
      'meta/llama-3.3-70b-instruct',
    );
  });

  it('auto-selects best slot model when saved model is empty or retired', () => {
    expect(pickPreferredModel(SAMPLE_MODELS, 'fast', 'retired/old-model')).toBe(
      'meta/llama-3.3-70b-instruct',
    );
    expect(pickPreferredModel(SAMPLE_MODELS, 'coding', '')).toBe('qwen/qwen3-coder-480b');
    expect(pickPreferredModel(SAMPLE_MODELS, 'vision', 'retired/old-vlm')).toBe(
      'meta/llama-3.2-11b-vision-instruct',
    );
  });

  it('skips embedding/retriever models when auto-selecting vision', () => {
    const withEmbedVlm: ModelInfo[] = [
      { id: 'nvidia/llama-3.2-nemoretriever-1b-vlm-embed-v1' },
      { id: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning' },
    ];
    expect(pickPreferredModel(withEmbedVlm, 'vision', '')).toBe(
      'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
    );
  });

  it('falls back to the very first model when no instruct/chat keywords match', () => {
    const minimal: ModelInfo[] = [{ id: 'vendor/alpha-1' }, { id: 'vendor/beta-2' }];
    expect(pickPreferredModel(minimal, 'fast', '')).toBe('vendor/alpha-1');
  });

  it('routes Groq first for fast voice when present, keeping FreeAI first for coding/reasoning', () => {
    const cfg: NovaSettings = {
      ...structuredClone(DEFAULT_SETTINGS),
      freeAiApiKey: 'freeai-key',
      freeAiProxyUrl: '/api/freeai/v1',
      groqApiKey: 'gsk-key',
      openRouterApiKey: 'sk-or-key',
      nvidiaApiKey: 'nvapi-key',
    };

    expect(resolveFreeAiBaseUrl(cfg)).toBe('/api/freeai/v1');
    expect(resolveProviderOrder(cfg, 'fast').map((p) => p.provider)).toEqual([
      'groq',
      'freeai',
      'openrouter',
      'nvidia',
    ]);
    expect(resolveProviderOrder(cfg, 'coding')[0]).toEqual({
      provider: 'freeai',
      model: 'auto/coding:free',
    });
    expect(resolveProviderOrder(cfg, 'reasoning')[0]).toEqual({
      provider: 'freeai',
      model: 'auto/reasoning:free',
    });
  });

  it('excludes unconfigured optional NVIDIA even when proxy URL is set', () => {
    const cfg: NovaSettings = {
      ...structuredClone(DEFAULT_SETTINGS),
      freeAiApiKey: 'freeai-key',
      nvidiaApiKey: '',
    };
    expect(resolveProviderOrder(cfg, 'fast').map((p) => p.provider)).toEqual(['freeai']);
  });
});
