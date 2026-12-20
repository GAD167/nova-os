import { describe, expect, it } from 'vitest';
import {
  extractCompletedSentences,
  parseFormTags,
  stripIncompleteFormTag,
} from '../src/brain/formParser';

describe('formParser', () => {
  it('extracts valid [FORM: ...] tag and strips it from display/TTS text', () => {
    const parsed = parseFormTags('[FORM: coding] Here is the TypeScript fix.');
    expect(parsed.form).toBe('coding');
    expect(parsed.cleanText).toBe('Here is the TypeScript fix.');
  });

  it('ignores unknown form names while still stripping the tag', () => {
    const parsed = parseFormTags('[FORM: banana] Hello Dudu.');
    expect(parsed.form).toBeNull();
    expect(parsed.cleanText).toBe('Hello Dudu.');
  });

  it('hides partial streaming [FORM: prefix so UI does not flicker', () => {
    expect(stripIncompleteFormTag('[FORM: tra')).toBe('');
    expect(stripIncompleteFormTag('[FORM: translator] Vanakkam')).toBe('Vanakkam');
  });

  it('extracts completed sentences incrementally for early TTS playback', () => {
    const { sentences, remainder } = extractCompletedSentences(
      'First sentence ready. Second one done! Working on third',
    );
    expect(sentences).toEqual(['First sentence ready.', 'Second one done!']);
    expect(remainder).toBe('Working on third');
  });
});
