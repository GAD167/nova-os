/**
 * One-Euro Filter for lag-free hand tracking coordinate smoothing.
 * Reference: Casiez, Roussel, Vogel (CHI 2012).
 */

class LowPassFilter {
  private initialized = false;
  private lastOutput = 0;

  filter(value: number, alpha: number): number {
    if (!this.initialized) {
      this.initialized = true;
      this.lastOutput = value;
      return value;
    }
    const output = alpha * value + (1 - alpha) * this.lastOutput;
    this.lastOutput = output;
    return output;
  }

  hasLast(): boolean {
    return this.initialized;
  }

  last(): number {
    return this.lastOutput;
  }

  reset(): void {
    this.initialized = false;
    this.lastOutput = 0;
  }
}

export class OneEuroFilter {
  private readonly minCutoff: number;
  private readonly beta: number;
  private readonly dCutoff: number;
  private readonly xFilter = new LowPassFilter();
  private readonly dxFilter = new LowPassFilter();
  private lastTimeSec: number | null = null;

  constructor(minCutoff = 1.2, beta = 0.04, dCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
  }

  private alpha(cutoffHz: number, dtSec: number): number {
    const tau = 1 / (2 * Math.PI * cutoffHz);
    return 1 / (1 + tau / dtSec);
  }

  filter(value: number, timestampSec: number): number {
    if (this.lastTimeSec === null) {
      this.lastTimeSec = timestampSec;
      return this.xFilter.filter(value, 1);
    }

    const dt = Math.max(1 / 240, timestampSec - this.lastTimeSec);
    this.lastTimeSec = timestampSec;

    const rawDerivative = this.xFilter.hasLast() ? (value - this.xFilter.last()) / dt : 0;
    const smoothDerivative = this.dxFilter.filter(rawDerivative, this.alpha(this.dCutoff, dt));
    const adaptiveCutoff = this.minCutoff + this.beta * Math.abs(smoothDerivative);
    return this.xFilter.filter(value, this.alpha(adaptiveCutoff, dt));
  }

  reset(): void {
    this.lastTimeSec = null;
    this.xFilter.reset();
    this.dxFilter.reset();
  }
}

export class OneEuroFilter3D {
  private readonly fx: OneEuroFilter;
  private readonly fy: OneEuroFilter;
  private readonly fz: OneEuroFilter;

  constructor(minCutoff = 1.2, beta = 0.04, dCutoff = 1.0) {
    this.fx = new OneEuroFilter(minCutoff, beta, dCutoff);
    this.fy = new OneEuroFilter(minCutoff, beta, dCutoff);
    this.fz = new OneEuroFilter(minCutoff, beta, dCutoff);
  }

  filter(
    x: number,
    y: number,
    z: number,
    timestampSec: number,
  ): { x: number; y: number; z: number } {
    return {
      x: this.fx.filter(x, timestampSec),
      y: this.fy.filter(y, timestampSec),
      z: this.fz.filter(z, timestampSec),
    };
  }

  reset(): void {
    this.fx.reset();
    this.fy.reset();
    this.fz.reset();
  }
}
