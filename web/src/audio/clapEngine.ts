import { CLAP_WORKLET_SOURCE } from './clapWorklet';
import type { NovaStateMachine } from './stateMachine';

export interface ClapCalibrationResult {
  ambientFloor: number;
  recommendedSnr: number;
  maxPeak: number;
}

export interface ClapEngineCallbacks {
  onDoubleClap: (info: { gapMs: number; snr: number }) => void;
  onMeter?: (meter: { rms: number; peak: number; floor: number; snr: number }) => void;
  onStatusChange?: (active: boolean, error?: string) => void;
}

export class ClapEngine {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private armTimer: number | null = null;
  private running = false;
  private blobUrl: string | null = null;
  private readonly fsm: NovaStateMachine;
  private readonly callbacks: ClapEngineCallbacks;

  constructor(fsm: NovaStateMachine, callbacks: ClapEngineCallbacks) {
    this.fsm = fsm;
    this.callbacks = callbacks;
  }

  get isRunning(): boolean {
    return this.running;
  }

  async start(config: {
    snrThreshold: number;
    ambientFloor: number;
    minZcr: number;
  }): Promise<boolean> {
    if (this.running) {
      this.configure(config);
      return true;
    }

    if (!navigator.mediaDevices?.getUserMedia || typeof AudioWorkletNode === 'undefined') {
      this.callbacks.onStatusChange?.(false, 'AudioWorklet or microphone API not available in this browser.');
      return false;
    }

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: false,
          autoGainControl: false,
        },
        video: false,
      });

      this.ctx = new AudioContext();
      this.blobUrl = URL.createObjectURL(
        new Blob([CLAP_WORKLET_SOURCE], { type: 'application/javascript' }),
      );
      await this.ctx.audioWorklet.addModule(this.blobUrl);

      this.source = this.ctx.createMediaStreamSource(this.stream);
      this.workletNode = new AudioWorkletNode(this.ctx, 'nova-clap-processor', {
        processorOptions: config,
      });

      this.workletNode.port.onmessage = (event) => {
        const msg = event.data as Record<string, unknown>;
        if (msg.type === 'double_clap') {
          if (!this.fsm.isClapArmed()) return;
          this.callbacks.onDoubleClap({
            gapMs: Number(msg.gapMs ?? 0),
            snr: Number(msg.snr ?? 0),
          });
        } else if (msg.type === 'meter') {
          this.callbacks.onMeter?.({
            rms: Number(msg.rms ?? 0),
            peak: Number(msg.peak ?? 0),
            floor: Number(msg.floor ?? 0),
            snr: Number(msg.snr ?? 0),
          });
        }
      };

      // Route to silent sink so Chromium keeps the worklet ticking without echoing mic audio
      const muteGain = this.ctx.createGain();
      muteGain.gain.value = 0;
      this.source.connect(this.workletNode);
      this.workletNode.connect(muteGain);
      muteGain.connect(this.ctx.destination);

      this.running = true;
      this.syncArmedState();
      this.armTimer = window.setInterval(() => this.syncArmedState(), 120);
      this.callbacks.onStatusChange?.(true);
      return true;
    } catch (err) {
      this.stop();
      const message = err instanceof Error ? err.message : 'Microphone access denied';
      this.callbacks.onStatusChange?.(false, message);
      return false;
    }
  }

  configure(config: { snrThreshold: number; ambientFloor: number; minZcr: number }): void {
    this.workletNode?.port.postMessage({ type: 'configure', ...config });
  }

  syncArmedState(): void {
    if (!this.workletNode) return;
    this.workletNode.port.postMessage({
      type: 'setArmed',
      value: this.fsm.isClapArmed(),
    });
  }

  /**
   * 5-second Room Calibration Wizard: measures ambient room noise floor while quiet
   * and returns recommended SNR threshold.
   */
  async runCalibration(
    durationMs = 5000,
    onProgress?: (progress: number, peak: number) => void,
  ): Promise<ClapCalibrationResult> {
    if (!this.running || !this.workletNode) {
      throw new Error('Enable Clap-to-Wake (microphone access) before calibrating.');
    }

    const node = this.workletNode;
    return new Promise((resolve, reject) => {
      const start = performance.now();
      let latestPeak = 0;

      const handleMsg = (event: MessageEvent) => {
        const msg = event.data as Record<string, unknown>;
        if (msg.type === 'meter') {
          latestPeak = Math.max(latestPeak, Number(msg.peak ?? 0));
        } else if (msg.type === 'calibrationResult') {
          node.port.removeEventListener('message', handleMsg);
          clearInterval(progressTimer);
          const ambientFloor = Number(msg.ambientFloor ?? 0.008);
          const maxPeak = Number(msg.maxPeak ?? 0);
          const recommendedSnr = Math.min(
            12,
            Math.max(4.8, maxPeak > ambientFloor * 3 ? (maxPeak / ambientFloor) * 1.15 : 6.5),
          );
          resolve({
            ambientFloor: Number(ambientFloor.toFixed(4)),
            recommendedSnr: Number(recommendedSnr.toFixed(1)),
            maxPeak: Number(maxPeak.toFixed(4)),
          });
        }
      };

      node.port.addEventListener('message', handleMsg);
      node.port.postMessage({ type: 'calibrateStart' });

      const progressTimer = window.setInterval(() => {
        const ratio = Math.min(1, (performance.now() - start) / durationMs);
        onProgress?.(ratio, latestPeak);
      }, 100);

      window.setTimeout(() => {
        try {
          node.port.postMessage({ type: 'calibrateStop' });
        } catch (err) {
          node.port.removeEventListener('message', handleMsg);
          clearInterval(progressTimer);
          reject(err);
        }
      }, durationMs);
    });
  }

  stop(): void {
    if (this.armTimer !== null) {
      clearInterval(this.armTimer);
      this.armTimer = null;
    }
    this.source?.disconnect();
    this.workletNode?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    void this.ctx?.close();
    if (this.blobUrl) {
      URL.revokeObjectURL(this.blobUrl);
      this.blobUrl = null;
    }
    this.source = null;
    this.workletNode = null;
    this.stream = null;
    this.ctx = null;
    this.running = false;
    this.callbacks.onStatusChange?.(false);
  }
}
