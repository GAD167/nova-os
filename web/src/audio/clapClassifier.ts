/**
 * Pure DSP double-clap classifier shared by AudioWorkletProcessor and unit tests.
 * Designed for 1000Hz-6500Hz band-pass filtered audio frames.
 */

export interface ClapClassifierConfig {
  sampleRate: number;
  /** Peak/floor ratio needed to qualify as a transient spike. */
  snrThreshold: number;
  /** Minimum absolute RMS floor so dead silence doesn't false-trigger. */
  minNoiseFloor: number;
  /** Minimum zero-crossing rate (0..1) to reject dull knocks, speech vowels & bumps. */
  minZcr: number;
  /** Maximum transient duration in ms (sharp attack + fast decay). */
  maxTransientMs: number;
  /** Minimum gap between two claps in ms. */
  minGapMs: number;
  /** Maximum gap between two claps in ms. */
  maxGapMs: number;
  /** Required quiet tail after the 2nd clap to reject applause / sustained noise. */
  quietTailMs: number;
  /** Rolling ambient floor estimation window in ms. */
  floorWindowMs: number;
  /** Refractory lockout after a double-clap trigger in ms. */
  triggerCooldownMs: number;
}

export const DEFAULT_CLAP_CONFIG: ClapClassifierConfig = {
  sampleRate: 48000,
  snrThreshold: 6.5,
  minNoiseFloor: 0.004,
  minZcr: 0.16,
  maxTransientMs: 120,
  minGapMs: 180,
  maxGapMs: 650,
  quietTailMs: 250,
  floorWindowMs: 2000,
  triggerCooldownMs: 900,
};

export interface ClapEvent {
  type: 'candidate_clap' | 'double_clap' | 'rejected_applause' | 'rejected_long_burst';
  atMs: number;
  peak: number;
  snr: number;
  zcr: number;
  durationMs?: number;
  gapMs?: number;
}

export interface ClapDiagnostics {
  ambientFloor: number;
  lastPeak: number;
  lastSnr: number;
  lastZcr: number;
  pendingClapAtMs: number | null;
  awaitingQuietTail: boolean;
}

/**
 * Simple 2nd-order RBJ biquad filter (band-pass or low/high-pass) for crisp
 * 1000Hz-6500Hz clap isolation without external dependencies.
 */
export class BiquadBandpass {
  private b0 = 1;
  private b1 = 0;
  private b2 = 0;
  private a1 = 0;
  private a2 = 0;
  private x1 = 0;
  private x2 = 0;
  private y1 = 0;
  private y2 = 0;

  constructor(sampleRate: number, lowHz = 1000, highHz = 6500) {
    const center = Math.sqrt(lowHz * highHz);
    const bandwidth = highHz - lowHz;
    const q = Math.max(0.25, center / Math.max(100, bandwidth));
    const w0 = (2 * Math.PI * center) / sampleRate;
    const cosW0 = Math.cos(w0);
    const sinW0 = Math.sin(w0);
    const alpha = sinW0 / (2 * q);

    const a0 = 1 + alpha;
    this.b0 = alpha / a0;
    this.b1 = 0;
    this.b2 = -alpha / a0;
    this.a1 = (-2 * cosW0) / a0;
    this.a2 = (1 - alpha) / a0;
  }

  processSample(x: number): number {
    const y =
      this.b0 * x +
      this.b1 * this.x1 +
      this.b2 * this.x2 -
      this.a1 * this.y1 -
      this.a2 * this.y2;
    this.x2 = this.x1;
    this.x1 = x;
    this.y2 = this.y1;
    this.y1 = y;
    return y;
  }

  reset(): void {
    this.x1 = 0;
    this.x2 = 0;
    this.y1 = 0;
    this.y2 = 0;
  }
}

export class ClapClassifier {
  private readonly cfg: ClapClassifierConfig;
  private readonly bandpass: BiquadBandpass;

  // Rolling floor state (quiet frames only)
  private ambientFloor: number;
  private floorSamples = 0;

  // Active transient tracking
  private inTransient = false;
  private transientStartMs = 0;
  private transientPeak = 0;
  private transientPeakZcr = 0;
  private transientHighFrames = 0;
  private lastPeak = 0;
  private lastSnr = 0;
  private lastZcr = 0;

  // Double-clap + quiet-tail FSM
  private firstClapAtMs: number | null = null;
  private secondClapAtMs: number | null = null;
  private secondClapGapMs = 0;
  private secondClapPeak = 0;
  private secondClapSnr = 0;
  private secondClapZcr = 0;
  private lastTriggerAtMs = -Infinity;

  private elapsedMs = 0;
  private armed = true;

  constructor(partial?: Partial<ClapClassifierConfig>, initialFloor = 0.008) {
    this.cfg = { ...DEFAULT_CLAP_CONFIG, ...partial };
    this.bandpass = new BiquadBandpass(this.cfg.sampleRate, 1000, 6500);
    this.ambientFloor = Math.max(this.cfg.minNoiseFloor, initialFloor);
  }

  setArmed(armed: boolean): void {
    if (this.armed !== armed) {
      this.armed = armed;
      if (!armed) {
        this.resetPending();
      }
    }
  }

  setThreshold(snrThreshold: number, ambientFloor?: number, minZcr?: number): void {
    this.cfg.snrThreshold = Math.max(2.5, snrThreshold);
    if (ambientFloor !== undefined && Number.isFinite(ambientFloor)) {
      this.ambientFloor = Math.max(this.cfg.minNoiseFloor, ambientFloor);
    }
    if (minZcr !== undefined && Number.isFinite(minZcr)) {
      this.cfg.minZcr = Math.min(0.6, Math.max(0.05, minZcr));
    }
  }

  getDiagnostics(): ClapDiagnostics {
    return {
      ambientFloor: this.ambientFloor,
      lastPeak: this.lastPeak,
      lastSnr: this.lastSnr,
      lastZcr: this.lastZcr,
      pendingClapAtMs: this.firstClapAtMs,
      awaitingQuietTail: this.secondClapAtMs !== null,
    };
  }

  resetPending(): void {
    this.inTransient = false;
    this.firstClapAtMs = null;
    this.secondClapAtMs = null;
    this.secondClapGapMs = 0;
  }

  /**
   * Process one frame of raw mono PCM samples (e.g. 128 or 256 samples).
   */
  processFrame(frame: Float32Array, bypassBandpass = false): ClapEvent[] {
    const events: ClapEvent[] = [];
    const n = frame.length;
    if (n === 0) return events;

    const frameDurationMs = (n / this.cfg.sampleRate) * 1000;
    const frameTimeMs = this.elapsedMs;
    this.elapsedMs += frameDurationMs;

    let sumSq = 0;
    let peak = 0;
    let zeroCrossings = 0;
    let prevSample = 0;

    for (let i = 0; i < n; i++) {
      const s = bypassBandpass ? frame[i] : this.bandpass.processSample(frame[i]);
      const absS = s < 0 ? -s : s;
      sumSq += s * s;
      if (absS > peak) peak = absS;
      if (i > 0 && ((prevSample >= 0 && s < 0) || (prevSample < 0 && s >= 0))) {
        zeroCrossings++;
      }
      prevSample = s;
    }

    const rms = Math.sqrt(sumSq / n);
    const zcr = n > 1 ? zeroCrossings / (n - 1) : 0;
    const floor = Math.max(this.cfg.minNoiseFloor, this.ambientFloor);
    const snr = rms / floor;
    const peakSnr = peak / floor;
    const activeMetric = Math.max(snr, peakSnr * 0.65);

    this.lastPeak = peak;
    this.lastSnr = activeMetric;
    this.lastZcr = zcr;

    // Adaptive ambient noise floor over ~2 seconds (ignore loud bursts)
    const framesPerWindow = Math.max(1, this.cfg.floorWindowMs / Math.max(1, frameDurationMs));
    const alpha = Math.min(0.15, 2 / framesPerWindow);
    if (!this.inTransient && activeMetric < this.cfg.snrThreshold * 0.6) {
      if (this.floorSamples < 8) {
        this.ambientFloor = Math.max(this.cfg.minNoiseFloor, rms * 0.6 + this.ambientFloor * 0.4);
      } else {
        this.ambientFloor = Math.max(
          this.cfg.minNoiseFloor,
          this.ambientFloor * (1 - alpha) + rms * alpha,
        );
      }
      this.floorSamples++;
    }

    if (!this.armed) return events;

    const triggerHigh = activeMetric >= this.cfg.snrThreshold;
    const decayLow = activeMetric < this.cfg.snrThreshold * 0.45;

    // Expire stale first clap
    if (
      this.firstClapAtMs !== null &&
      this.secondClapAtMs === null &&
      frameTimeMs - this.firstClapAtMs > this.cfg.maxGapMs
    ) {
      this.firstClapAtMs = null;
    }

    // Check quiet tail after second clap
    if (this.secondClapAtMs !== null) {
      const tailElapsed = frameTimeMs - this.secondClapAtMs;
      if (triggerHigh && tailElapsed >= 60) {
        // Extra loud clap/noise during quiet tail => likely applause or continuous noise
        this.resetPending();
        events.push({
          type: 'rejected_applause',
          atMs: frameTimeMs,
          peak,
          snr: activeMetric,
          zcr,
        });
        return events;
      }
      if (tailElapsed >= this.cfg.quietTailMs) {
        const triggerEvent: ClapEvent = {
          type: 'double_clap',
          atMs: frameTimeMs,
          peak: this.secondClapPeak,
          snr: this.secondClapSnr,
          zcr: this.secondClapZcr,
          gapMs: this.secondClapGapMs,
        };
        this.lastTriggerAtMs = frameTimeMs;
        this.resetPending();
        events.push(triggerEvent);
        return events;
      }
    }

    // Track attack/decay transient envelope
    if (!this.inTransient && triggerHigh) {
      if (frameTimeMs - this.lastTriggerAtMs < this.cfg.triggerCooldownMs) {
        return events;
      }
      this.inTransient = true;
      this.transientStartMs = frameTimeMs;
      this.transientPeak = peak;
      this.transientPeakZcr = zcr;
      this.transientHighFrames = 1;
      return events;
    }

    if (this.inTransient) {
      this.transientHighFrames++;
      if (peak > this.transientPeak) {
        this.transientPeak = peak;
        this.transientPeakZcr = zcr;
      } else if (zcr > this.transientPeakZcr && this.transientHighFrames <= 3) {
        this.transientPeakZcr = zcr;
      }

      const durationMs = frameTimeMs - this.transientStartMs + frameDurationMs;

      if (durationMs > this.cfg.maxTransientMs) {
        // Too long => speech, laughter, music, or continuous noise
        this.inTransient = false;
        if (this.secondClapAtMs !== null) {
          this.resetPending();
          events.push({
            type: 'rejected_applause',
            atMs: frameTimeMs,
            peak: this.transientPeak,
            snr: activeMetric,
            zcr: this.transientPeakZcr,
            durationMs,
          });
        } else {
          events.push({
            type: 'rejected_long_burst',
            atMs: frameTimeMs,
            peak: this.transientPeak,
            snr: activeMetric,
            zcr: this.transientPeakZcr,
            durationMs,
          });
        }
        return events;
      }

      if (decayLow) {
        this.inTransient = false;
        if (this.transientPeakZcr < this.cfg.minZcr) {
          // Low ZCR => dull knock / desk bump / vowel thud
          return events;
        }

        const candidateSnr = this.transientPeak / floor;
        events.push({
          type: 'candidate_clap',
          atMs: this.transientStartMs,
          peak: this.transientPeak,
          snr: candidateSnr,
          zcr: this.transientPeakZcr,
          durationMs,
        });

        if (this.firstClapAtMs === null) {
          this.firstClapAtMs = this.transientStartMs;
        } else if (this.secondClapAtMs === null) {
          const gap = this.transientStartMs - this.firstClapAtMs;
          if (gap >= this.cfg.minGapMs && gap <= this.cfg.maxGapMs) {
            this.secondClapAtMs = frameTimeMs;
            this.secondClapGapMs = gap;
            this.secondClapPeak = this.transientPeak;
            this.secondClapSnr = candidateSnr;
            this.secondClapZcr = this.transientPeakZcr;
          } else if (gap > this.cfg.maxGapMs) {
            this.firstClapAtMs = this.transientStartMs;
          }
          // If gap < minGapMs, treat as ring/reverb tail of the 1st clap.
        }
      }
    }

    return events;
  }
}
