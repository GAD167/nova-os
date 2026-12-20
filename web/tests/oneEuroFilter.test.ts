import { describe, expect, it } from 'vitest';
import { OneEuroFilter } from '../src/gestures/oneEuroFilter';

describe('OneEuroFilter', () => {
  it('reduces jitter variance on a noisy stationary signal', () => {
    const f = new OneEuroFilter(1.0, 0.02);
    const raw = [0.5, 0.56, 0.44, 0.57, 0.43, 0.55, 0.46, 0.54, 0.45, 0.53];
    const filtered = raw.map((v, i) => f.filter(v, i * 0.05));

    const variance = (arr: number[]) => {
      const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
      return arr.reduce((sum, x) => sum + (x - mean) ** 2, 0) / arr.length;
    };

    expect(variance(filtered)).toBeLessThan(variance(raw) * 0.35);
  });

  it('tracks large fast movements quickly', () => {
    const f = new OneEuroFilter(1.2, 0.08);
    for (let i = 0; i < 5; i++) f.filter(0.1, i * 0.05);
    const jumped = f.filter(0.9, 0.25);
    expect(jumped).toBeGreaterThan(0.35);
  });
});
