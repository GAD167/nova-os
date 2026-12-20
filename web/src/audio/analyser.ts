import type { FftBands } from '../types/nova';

/**
 * Shared Web Audio AnalyserNode wrapper providing pre-allocated FFT band values
 * (bass, mid, high, overall energy) with zero per-frame allocations.
 */
export class AudioAnalyser {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private bins: Uint8Array<ArrayBuffer> = new Uint8Array(new ArrayBuffer(128));
  private synthEnergy = 0;
  private synthPhase = 0;

  readonly bands: FftBands = { bass: 0, mid: 0, high: 0, energy: 0 };

  ensureContext(): AudioContext {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = 0.78;
      this.bins = new Uint8Array(new ArrayBuffer(this.analyser.frequencyBinCount));
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  get context(): AudioContext | null {
    return this.ctx;
  }

  get node(): AnalyserNode | null {
    return this.analyser;
  }

  connectSource(source: AudioNode, connectToDestination = false): void {
    this.ensureContext();
    if (!this.analyser || !this.ctx) return;
    source.connect(this.analyser);
    if (connectToDestination) {
      this.analyser.connect(this.ctx.destination);
    }
  }

  /**
   * Drives hologram lip-sync pulse when using browser SpeechSynthesis
   * (whose audio output isn't directly routable through Web Audio nodes).
   */
  setSpeechPulse(active: boolean, intensity = 0.7): void {
    this.synthEnergy = active ? Math.max(0, Math.min(1, intensity)) : 0;
  }

  sample(dtSec: number): FftBands {
    let bass = 0;
    let mid = 0;
    let high = 0;

    if (this.analyser) {
      this.analyser.getByteFrequencyData(this.bins);
      const len = this.bins.length;
      const bassEnd = Math.min(len, 10);
      const midEnd = Math.min(len, 42);

      let sum = 0;
      for (let i = 0; i < bassEnd; i++) sum += this.bins[i];
      bass = bassEnd > 0 ? sum / (bassEnd * 255) : 0;

      sum = 0;
      for (let i = bassEnd; i < midEnd; i++) sum += this.bins[i];
      mid = midEnd > bassEnd ? sum / ((midEnd - bassEnd) * 255) : 0;

      sum = 0;
      for (let i = midEnd; i < len; i++) sum += this.bins[i];
      high = len > midEnd ? sum / ((len - midEnd) * 255) : 0;
    }

    // Subtle organic modulation during browser SpeechSynthesis playback
    if (this.synthEnergy > 0.01) {
      this.synthPhase += dtSec * 12.5;
      const cadence = 0.5 + 0.5 * Math.sin(this.synthPhase) * Math.cos(this.synthPhase * 0.43);
      bass = Math.max(bass, this.synthEnergy * (0.35 + 0.55 * cadence));
      mid = Math.max(mid, this.synthEnergy * (0.28 + 0.62 * Math.abs(Math.sin(this.synthPhase * 1.4))));
      high = Math.max(high, this.synthEnergy * (0.18 + 0.45 * Math.abs(Math.cos(this.synthPhase * 2.1))));
    }

    // Smooth decay without allocating objects
    const attack = 0.35;
    const decay = 0.14;
    this.bands.bass += (bass - this.bands.bass) * (bass > this.bands.bass ? attack : decay);
    this.bands.mid += (mid - this.bands.mid) * (mid > this.bands.mid ? attack : decay);
    this.bands.high += (high - this.bands.high) * (high > this.bands.high ? attack : decay);
    this.bands.energy = (this.bands.bass * 0.45 + this.bands.mid * 0.38 + this.bands.high * 0.17);
    return this.bands;
  }

  playCueTone(kind: 'wake' | 'done' | 'stop' | 'confirm'): void {
    try {
      const ctx = this.ensureContext();
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';

      if (kind === 'wake') {
        osc.frequency.setValueAtTime(520, now);
        osc.frequency.exponentialRampToValueAtTime(880, now + 0.09);
        gain.gain.setValueAtTime(0.001, now);
        gain.gain.exponentialRampToValueAtTime(0.08, now + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
        osc.connect(gain).connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.19);
      } else if (kind === 'done') {
        osc.frequency.setValueAtTime(660, now);
        osc.frequency.exponentialRampToValueAtTime(990, now + 0.08);
        gain.gain.setValueAtTime(0.001, now);
        gain.gain.exponentialRampToValueAtTime(0.06, now + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
        osc.connect(gain).connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.15);
      } else if (kind === 'stop') {
        osc.frequency.setValueAtTime(420, now);
        osc.frequency.exponentialRampToValueAtTime(190, now + 0.12);
        gain.gain.setValueAtTime(0.001, now);
        gain.gain.exponentialRampToValueAtTime(0.07, now + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
        osc.connect(gain).connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.16);
      } else {
        osc.frequency.setValueAtTime(587.3, now);
        osc.frequency.setValueAtTime(784, now + 0.09);
        gain.gain.setValueAtTime(0.001, now);
        gain.gain.exponentialRampToValueAtTime(0.07, now + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
        osc.connect(gain).connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.25);
      }
    } catch {
      // Ignore autoplay errors until user interacts with page.
    }
  }
}
