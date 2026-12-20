import { describe, expect, it } from 'vitest';
import { ClapClassifier } from '../src/audio/clapClassifier';

const SAMPLE_RATE = 48000;
const FRAME_SIZE = 256; // ~5.33ms per frame

function makeSilence(durationMs: number, amp = 0.002): Float32Array[] {
  const frames: Float32Array[] = [];
  const totalSamples = Math.round((durationMs / 1000) * SAMPLE_RATE);
  for (let i = 0; i < totalSamples; i += FRAME_SIZE) {
    const f = new Float32Array(FRAME_SIZE);
    for (let j = 0; j < FRAME_SIZE; j++) {
      // Tiny deterministic ambient hiss
      f[j] = Math.sin((i + j) * 0.7) * amp;
    }
    frames.push(f);
  }
  return frames;
}

/**
 * Generates a sharp broadband high-ZCR clap-like transient (~25ms exponential decay).
 */
function makeClap(amp = 0.65, durationMs = 30): Float32Array[] {
  const frames: Float32Array[] = [];
  const totalSamples = Math.round((durationMs / 1000) * SAMPLE_RATE);
  let seed = 1337;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed / 2147483647) * 2 - 1;
  };
  for (let i = 0; i < totalSamples; i += FRAME_SIZE) {
    const f = new Float32Array(FRAME_SIZE);
    for (let j = 0; j < FRAME_SIZE; j++) {
      const t = (i + j) / SAMPLE_RATE;
      const env = Math.exp(-t * 140);
      f[j] = rand() * amp * env;
    }
    frames.push(f);
  }
  return frames;
}

/**
 * Generates a dull low-frequency desk knock (~250Hz sine burst).
 */
function makeLowKnock(amp = 0.7, durationMs = 45): Float32Array[] {
  const frames: Float32Array[] = [];
  const totalSamples = Math.round((durationMs / 1000) * SAMPLE_RATE);
  for (let i = 0; i < totalSamples; i += FRAME_SIZE) {
    const f = new Float32Array(FRAME_SIZE);
    for (let j = 0; j < FRAME_SIZE; j++) {
      const t = (i + j) / SAMPLE_RATE;
      const env = Math.exp(-t * 75);
      f[j] = Math.sin(2 * Math.PI * 220 * t) * amp * env;
    }
    frames.push(f);
  }
  return frames;
}

function feedAll(classifier: ClapClassifier, chunks: Float32Array[][]) {
  const events = [];
  for (const chunk of chunks) {
    for (const frame of chunk) {
      events.push(...classifier.processFrame(frame));
    }
  }
  return events;
}

describe('ClapClassifier', () => {
  it('detects a clean double-clap with 300ms gap and quiet tail', () => {
    const clf = new ClapClassifier({ sampleRate: SAMPLE_RATE });
    const events = feedAll(clf, [
      makeSilence(300),
      makeClap(),
      makeSilence(300),
      makeClap(),
      makeSilence(400),
    ]);

    const doubles = events.filter((e) => e.type === 'double_clap');
    expect(doubles.length).toBe(1);
    expect(doubles[0].gapMs).toBeGreaterThanOrEqual(180);
    expect(doubles[0].gapMs).toBeLessThanOrEqual(650);
  });

  it('ignores a single clap', () => {
    const clf = new ClapClassifier({ sampleRate: SAMPLE_RATE });
    const events = feedAll(clf, [makeSilence(300), makeClap(), makeSilence(900)]);
    expect(events.some((e) => e.type === 'double_clap')).toBe(false);
  });

  it('rejects dull low-frequency knocks', () => {
    const clf = new ClapClassifier({ sampleRate: SAMPLE_RATE });
    const events = feedAll(clf, [
      makeSilence(300),
      makeLowKnock(),
      makeSilence(300),
      makeLowKnock(),
      makeSilence(400),
    ]);
    expect(events.some((e) => e.type === 'double_clap')).toBe(false);
  });

  it('rejects applause (extra clap inside 250ms quiet tail)', () => {
    const clf = new ClapClassifier({ sampleRate: SAMPLE_RATE });
    const events = feedAll(clf, [
      makeSilence(300),
      makeClap(),
      makeSilence(280),
      makeClap(),
      makeSilence(130),
      makeClap(),
      makeSilence(350),
    ]);
    expect(events.some((e) => e.type === 'rejected_applause')).toBe(true);
    expect(events.some((e) => e.type === 'double_clap')).toBe(false);
  });

  it('rejects sustained loud burst (>120ms speech/music)', () => {
    const clf = new ClapClassifier({ sampleRate: SAMPLE_RATE });
    const longBurst = makeSilence(220, 0.55);
    const events = feedAll(clf, [makeSilence(200), longBurst, makeSilence(400)]);
    expect(events.some((e) => e.type === 'rejected_long_burst')).toBe(true);
    expect(events.some((e) => e.type === 'double_clap')).toBe(false);
  });

  it('suppresses detection when disarmed (e.g., while NOVA is speaking)', () => {
    const clf = new ClapClassifier({ sampleRate: SAMPLE_RATE });
    clf.setArmed(false);
    const events = feedAll(clf, [
      makeSilence(200),
      makeClap(),
      makeSilence(280),
      makeClap(),
      makeSilence(400),
    ]);
    expect(events.length).toBe(0);
  });
});
