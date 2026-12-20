/**
 * Self-contained AudioWorkletProcessor source string loaded via Blob URL.
 * Runs completely offline and off-main-thread for zero UI jank.
 * Mirrors ClapClassifier DSP: 1000-6500Hz bandpass + 2s adaptive floor + ZCR +
 * <120ms transient decay + double-clap 180-650ms gap + 250ms quiet tail.
 */
export const CLAP_WORKLET_SOURCE = `
class NovaClapProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const p = (options && options.processorOptions) || {};
    this.snrThreshold = p.snrThreshold || 6.5;
    this.minNoiseFloor = 0.004;
    this.minZcr = p.minZcr || 0.16;
    this.ambientFloor = Math.max(this.minNoiseFloor, p.ambientFloor || 0.008);
    this.maxTransientMs = 120;
    this.minGapMs = 180;
    this.maxGapMs = 650;
    this.quietTailMs = 250;
    this.floorWindowMs = 2000;
    this.triggerCooldownMs = 900;

    // 2nd-order RBJ bandpass centered geometrically between 1000Hz and 6500Hz
    const lowHz = 1000;
    const highHz = 6500;
    const center = Math.sqrt(lowHz * highHz);
    const q = Math.max(0.25, center / (highHz - lowHz));
    const w0 = (2 * Math.PI * center) / sampleRate;
    const sinW0 = Math.sin(w0);
    const cosW0 = Math.cos(w0);
    const alpha = sinW0 / (2 * q);
    const a0 = 1 + alpha;
    this.b0 = alpha / a0;
    this.b2 = -alpha / a0;
    this.a1 = (-2 * cosW0) / a0;
    this.a2 = (1 - alpha) / a0;
    this.x1 = 0; this.x2 = 0; this.y1 = 0; this.y2 = 0;

    this.armed = true;
    this.calibrating = false;
    this.calibRmsSamples = [];
    this.calibPeaks = [];

    this.elapsedMs = 0;
    this.floorSamples = 0;
    this.inTransient = false;
    this.transientStartMs = 0;
    this.transientPeak = 0;
    this.transientPeakZcr = 0;
    this.transientHighFrames = 0;
    this.firstClapAtMs = null;
    this.secondClapAtMs = null;
    this.secondClapGapMs = 0;
    this.secondClapPeak = 0;
    this.secondClapSnr = 0;
    this.lastTriggerAtMs = -1e9;
    this.lastMeterAtMs = 0;

    this.port.onmessage = (event) => {
      const msg = event.data || {};
      if (msg.type === 'setArmed') {
        this.armed = !!msg.value;
        if (!this.armed) this.resetPending();
      } else if (msg.type === 'configure') {
        if (typeof msg.snrThreshold === 'number') this.snrThreshold = Math.max(2.5, msg.snrThreshold);
        if (typeof msg.ambientFloor === 'number') this.ambientFloor = Math.max(this.minNoiseFloor, msg.ambientFloor);
        if (typeof msg.minZcr === 'number') this.minZcr = Math.min(0.6, Math.max(0.05, msg.minZcr));
      } else if (msg.type === 'calibrateStart') {
        this.calibrating = true;
        this.calibRmsSamples = [];
        this.calibPeaks = [];
      } else if (msg.type === 'calibrateStop') {
        this.calibrating = false;
        const sorted = this.calibRmsSamples.slice().sort((a, b) => a - b);
        const medianFloor = sorted.length > 0 ? sorted[Math.floor(sorted.length * 0.5)] : this.ambientFloor;
        const maxPeak = this.calibPeaks.reduce((m, v) => (v > m ? v : m), 0);
        this.port.postMessage({
          type: 'calibrationResult',
          ambientFloor: Math.max(this.minNoiseFloor, medianFloor),
          maxPeak,
          samples: sorted.length
        });
      }
    };
  }

  resetPending() {
    this.inTransient = false;
    this.firstClapAtMs = null;
    this.secondClapAtMs = null;
    this.secondClapGapMs = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0]) return true;
    const ch = input[0];
    const n = ch.length;
    if (n === 0) return true;

    const frameDurMs = (n / sampleRate) * 1000;
    const nowMs = this.elapsedMs;
    this.elapsedMs += frameDurMs;

    let sumSq = 0;
    let peak = 0;
    let zc = 0;
    let prev = 0;

    for (let i = 0; i < n; i++) {
      const x = ch[i];
      const y = this.b0 * x + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
      this.x2 = this.x1; this.x1 = x;
      this.y2 = this.y1; this.y1 = y;

      const absY = y < 0 ? -y : y;
      sumSq += y * y;
      if (absY > peak) peak = absY;
      if (i > 0 && ((prev >= 0 && y < 0) || (prev < 0 && y >= 0))) zc++;
      prev = y;
    }

    const rms = Math.sqrt(sumSq / n);
    const zcr = n > 1 ? zc / (n - 1) : 0;

    if (this.calibrating) {
      this.calibRmsSamples.push(rms);
      this.calibPeaks.push(peak);
      if (nowMs - this.lastMeterAtMs > 80) {
        this.lastMeterAtMs = nowMs;
        this.port.postMessage({ type: 'meter', rms, peak, zcr, floor: this.ambientFloor });
      }
      return true;
    }

    const floor = Math.max(this.minNoiseFloor, this.ambientFloor);
    const snr = rms / floor;
    const peakSnr = peak / floor;
    const metric = Math.max(snr, peakSnr * 0.65);

    const alpha = Math.min(0.15, 2 / Math.max(1, this.floorWindowMs / Math.max(1, frameDurMs)));
    if (!this.inTransient && metric < this.snrThreshold * 0.6) {
      this.ambientFloor = Math.max(
        this.minNoiseFloor,
        this.floorSamples < 8 ? rms * 0.6 + this.ambientFloor * 0.4 : this.ambientFloor * (1 - alpha) + rms * alpha
      );
      this.floorSamples++;
    }

    if (nowMs - this.lastMeterAtMs > 120) {
      this.lastMeterAtMs = nowMs;
      this.port.postMessage({ type: 'meter', rms, peak, zcr, floor: this.ambientFloor, snr: metric });
    }

    if (!this.armed) return true;

    const triggerHigh = metric >= this.snrThreshold;
    const decayLow = metric < this.snrThreshold * 0.45;

    if (this.firstClapAtMs !== null && this.secondClapAtMs === null && nowMs - this.firstClapAtMs > this.maxGapMs) {
      this.firstClapAtMs = null;
    }

    if (this.secondClapAtMs !== null) {
      const tail = nowMs - this.secondClapAtMs;
      if (triggerHigh && tail >= 60) {
        this.resetPending();
        this.port.postMessage({ type: 'rejected', reason: 'applause' });
        return true;
      }
      if (tail >= this.quietTailMs) {
        this.port.postMessage({
          type: 'double_clap',
          gapMs: Math.round(this.secondClapGapMs),
          peak: this.secondClapPeak,
          snr: this.secondClapSnr
        });
        this.lastTriggerAtMs = nowMs;
        this.resetPending();
        return true;
      }
    }

    if (!this.inTransient && triggerHigh) {
      if (nowMs - this.lastTriggerAtMs < this.triggerCooldownMs) return true;
      this.inTransient = true;
      this.transientStartMs = nowMs;
      this.transientPeak = peak;
      this.transientPeakZcr = zcr;
      this.transientHighFrames = 1;
      return true;
    }

    if (this.inTransient) {
      this.transientHighFrames++;
      if (peak > this.transientPeak) {
        this.transientPeak = peak;
        this.transientPeakZcr = zcr;
      } else if (zcr > this.transientPeakZcr && this.transientHighFrames <= 3) {
        this.transientPeakZcr = zcr;
      }

      const dur = nowMs - this.transientStartMs + frameDurMs;
      if (dur > this.maxTransientMs) {
        this.inTransient = false;
        if (this.secondClapAtMs !== null) {
          this.resetPending();
          this.port.postMessage({ type: 'rejected', reason: 'applause' });
        }
        return true;
      }

      if (decayLow) {
        this.inTransient = false;
        if (this.transientPeakZcr < this.minZcr) return true;
        if (this.firstClapAtMs === null) {
          this.firstClapAtMs = this.transientStartMs;
          this.port.postMessage({ type: 'candidate_clap', zcr: this.transientPeakZcr });
        } else if (this.secondClapAtMs === null) {
          const gap = this.transientStartMs - this.firstClapAtMs;
          if (gap >= this.minGapMs && gap <= this.maxGapMs) {
            this.secondClapAtMs = nowMs;
            this.secondClapGapMs = gap;
            this.secondClapPeak = this.transientPeak;
            this.secondClapSnr = this.transientPeak / floor;
          } else if (gap > this.maxGapMs) {
            this.firstClapAtMs = this.transientStartMs;
          }
        }
      }
    }

    return true;
  }
}

registerProcessor('nova-clap-processor', NovaClapProcessor);
`;
