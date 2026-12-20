import { describe, expect, it } from 'vitest';
import {
  buildMistakeFixPrompt,
  computeLineDiff,
  parseFixProposal,
  renderDiffCardHtml,
} from '../src/coder/diffCard';
import { resolveProviderOrder } from '../src/brain/providers';
import { DEFAULT_SETTINGS } from '../src/config/settings';
import type { NovaSettings } from '../src/types/nova';
import {
  buildVisionPayload,
  computePaddedCropBox,
  computeScaledDimensions,
} from '../src/vision/imageCompressor';
import { matchVisionVoiceTrigger } from '../src/vision/visionTriggers';

describe('Sprint 2 — Vision image pipeline & routing', () => {
  it('resizes images proportionally capped at 1024px max edge', () => {
    expect(computeScaledDimensions(2048, 1024, 1024)).toEqual({ width: 1024, height: 512 });
    expect(computeScaledDimensions(800, 1600, 1024)).toEqual({ width: 512, height: 1024 });
    expect(computeScaledDimensions(640, 480, 1024)).toEqual({ width: 640, height: 480 });
  });

  it('computes padded crop box clamped safely inside image bounds', () => {
    expect(computePaddedCropBox([{ x: 10, y: 15 }, { x: 200, y: 180 }], 1920, 1080, 24)).toEqual({
      x: 0,
      y: 0,
      width: 224,
      height: 204,
    });
    expect(computePaddedCropBox([{ x: 1910, y: 1070 }, { x: 1918, y: 1078 }], 1920, 1080, 24)).toEqual({
      x: 1886,
      y: 1046,
      width: 34,
      height: 34,
    });
  });

  it('formats OpenAI-compatible multimodal Vision payload', () => {
    const msg = buildVisionPayload('What is this?', 'data:image/jpeg;base64,AAA');
    expect(msg.role).toBe('user');
    expect(Array.isArray(msg.content)).toBe(true);
    expect(msg.content).toEqual([
      { type: 'text', text: 'What is this?' },
      { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAA' } },
    ]);
  });

  it('honors dedicated visionProvider and visionModel override first', () => {
    const cfg: NovaSettings = {
      ...structuredClone(DEFAULT_SETTINGS),
      freeAiApiKey: 'free-key',
      nvidiaApiKey: 'nv-key',
      visionProvider: 'nvidia',
      visionModel: 'custom/vlm-model',
    };
    const order = resolveProviderOrder(cfg, 'vision');
    expect(order[0]).toEqual({ provider: 'nvidia', model: 'custom/vlm-model' });
    expect(order[1].provider).toBe('freeai');
  });
});

describe('Sprint 2 — voice triggers', () => {
  it('matches Circle, Camera Snap, Git Diff, and Story Mode voice phrases', () => {
    expect(matchVisionVoiceTrigger('Nova, circle my screen')).toBe('circle');
    expect(matchVisionVoiceTrigger('explain my screen')).toBe('circle');
    expect(matchVisionVoiceTrigger('Nova, look at this')).toBe('camera_snap');
    expect(matchVisionVoiceTrigger('what is this?')).toBe('camera_snap');
    expect(matchVisionVoiceTrigger('read this')).toBe('camera_snap');
    expect(matchVisionVoiceTrigger('Nova, review my current code changes')).toBe('git_diff');
    expect(matchVisionVoiceTrigger('puriyala, explain simpler')).toBe('story_mode');
    expect(matchVisionVoiceTrigger('how is the weather')).toBeNull();
  });
});

describe('Sprint 2 — unified code/writing mistake fixer & diff card', () => {
  it('parses fenced LLM fix reply and computes Before/After line diff', () => {
    const buggy = 'function add(a, b) {\n  return a - b;\n}';
    const llmReply =
      '[FORM: coding] [MOOD: calm] The function subtracts instead of adding.\n```js\nfunction add(a, b) {\n  return a + b;\n}\n```';
    const proposal = parseFixProposal(llmReply, buggy);
    expect(proposal.hasChanges).toBe(true);
    expect(proposal.explanation).toContain('subtracts');

    const diff = computeLineDiff(buggy, proposal.fixedText);
    expect(diff.some((l) => l.kind === 'removed' && l.text.includes('a - b'))).toBe(true);
    expect(diff.some((l) => l.kind === 'added' && l.text.includes('a + b'))).toBe(true);

    const html = renderDiffCardHtml(diff);
    expect(html).toContain('diff-line removed');
    expect(html).toContain('diff-line added');
  });

  it('builds Story Mode prompt cleanly for writing fixes', () => {
    const p = buildMistakeFixPrompt('He go to school yesterday.', 'writing', true);
    expect(p).toContain('story');
    expect(p).toContain('He go to school yesterday.');
  });
});
