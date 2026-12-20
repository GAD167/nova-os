import { describe, expect, it } from 'vitest';
import { matchLocalFastPath } from '../src/brain/fastPath';
import {
  MOOD_PROSODY,
  parseResponseTags,
  sanitizeForTTS,
  stripIncompleteFormTag,
} from '../src/brain/formParser';
import { pickFastestGroqModel } from '../src/brain/providers';
import { matchWakePhrase } from '../src/voice/speechService';

describe('local fast-path reflexes', () => {
  it('handles greetings and reflexes locally without an API call', () => {
    expect(matchLocalFastPath('Hi')?.action).toBe('reply');
    expect(matchLocalFastPath('Hello!')?.action).toBe('reply');
    expect(matchLocalFastPath('Hey Nova')?.action).toBe('wake');
    expect(matchLocalFastPath('stop')?.action).toBe('stop');
    expect(matchLocalFastPath('mute')?.action).toBe('mute');
    expect(matchLocalFastPath('zoom in')?.action).toBe('zoom_in');
    expect(matchLocalFastPath('zoom out')?.action).toBe('zoom_out');
    expect(matchLocalFastPath('Explain quantum entanglement briefly')).toBeNull();
  });
});

describe('TTS sanitizer and mood prosody', () => {
  it('strips emojis, control tags, and markdown before speech', () => {
    const raw =
      '[FORM: coding] [MOOD: playful] [STATE: active] [INTENT: greet] **Hey Dudu!** 🚀✨ Ready to _ship_ `#nova`?';
    const cleaned = sanitizeForTTS(raw);
    expect(cleaned).toBe('Hey Dudu! Ready to ship nova?');
  });

  it('parses [FORM] and [MOOD] tags and exposes prosody presets', () => {
    const parsed = parseResponseTags('[FORM: ambient] [MOOD: excited] Let us build!');
    expect(parsed.form).toBe('ambient');
    expect(parsed.mood).toBe('excited');
    expect(parsed.cleanText).toBe('Let us build!');
    expect(MOOD_PROSODY.playful).toEqual({ pitch: 1.08, rate: 1.06 });
    expect(MOOD_PROSODY.calm).toEqual({ pitch: 0.98, rate: 0.96 });
    expect(MOOD_PROSODY.serious).toEqual({ pitch: 0.95, rate: 1.02 });
    expect(MOOD_PROSODY.excited).toEqual({ pitch: 1.12, rate: 1.1 });
  });

  it('masks partial streaming [MOOD: and [STATE: prefixes', () => {
    expect(stripIncompleteFormTag('[FORM: ambient] [MOOD: play')).toBe('');
    expect(stripIncompleteFormTag('Hello [STATE: lis')).toBe('Hello ');
  });
});

describe('fuzzy wake-word matcher', () => {
  it('matches Indian-English / Tanglish wake variants', () => {
    for (const phrase of [
      'hey nova',
      'hi nova',
      'ok nova',
      'hey noha',
      'hey noah',
      'a nova',
      'hey noba',
      'nova',
      'bro hey noah what time is it',
    ]) {
      expect(matchWakePhrase(phrase)).toBe(true);
    }
    expect(matchWakePhrase('supernova explosion')).toBe(false);
    expect(matchWakePhrase('turn off the lights')).toBe(false);
  });
});

describe('pickFastestGroqModel', () => {
  it('prefers fastest instruct/chat model and skips whisper/tts', () => {
    const models = [
      { id: 'whisper-large-v3-turbo' },
      { id: 'openai/gpt-oss-120b' },
      { id: 'openai/gpt-oss-20b' },
    ];
    expect(pickFastestGroqModel(models)).toBe('openai/gpt-oss-20b');
  });
});
