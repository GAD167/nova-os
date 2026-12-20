import { OneEuroFilter } from './oneEuroFilter';
import type { GestureEvent } from '../types/nova';

interface Landmark {
  x: number;
  y: number;
  z: number;
}

interface GestureEngineCallbacks {
  onGesture: (event: GestureEvent) => void;
  onStatus?: (active: boolean, label: string, error?: string) => void;
}

const VISION_WASM_URL =
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0/wasm';
const HAND_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

function dist2D(a: Landmark, b: Landmark): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.hypot(dx, dy);
}

function isFingerExtended(lm: Landmark[], tip: number, pip: number, wrist: number): boolean {
  return dist2D(lm[tip], lm[wrist]) > dist2D(lm[pip], lm[wrist]) * 1.12;
}

function isOpenPalm(lm: Landmark[]): boolean {
  const index = isFingerExtended(lm, 8, 6, 0);
  const middle = isFingerExtended(lm, 12, 10, 0);
  const ring = isFingerExtended(lm, 16, 14, 0);
  const pinky = isFingerExtended(lm, 20, 18, 0);
  return index && middle && ring && pinky;
}

/**
 * Decoupled 15-20 FPS MediaPipe Hand Landmarker engine running locally on a 320x240 frame.
 * Coordinates are smoothed through One-Euro Filters for lag-free 60 FPS hologram control.
 */
export class GestureEngine {
  private video: HTMLVideoElement | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private ctx2d: CanvasRenderingContext2D | null = null;
  private stream: MediaStream | null = null;
  private landmarker: {
    detectForVideo: (image: HTMLCanvasElement, timestampMs: number) => { landmarks: Landmark[][] };
    close?: () => void;
  } | null = null;
  private loopId: number | null = null;
  private lastInferMs = 0;
  private active = false;

  // One-Euro Filters for primary hand & pinch distance
  private readonly fx = new OneEuroFilter(1.2, 0.05);
  private readonly fy = new OneEuroFilter(1.2, 0.05);
  private readonly fSpread = new OneEuroFilter(1.1, 0.04);

  // Gesture state tracking
  private prevX: number | null = null;
  private prevY: number | null = null;
  private prevSpread: number | null = null;
  private palmHoldStartMs = 0;
  private palmStopFired = false;
  private lastSwipeMs = 0;
  private lastWaveMs = 0;
  private waveReversals = 0;
  private waveLastDir = 0;
  private waveWindowStartMs = 0;
  private pinching = false;

  private readonly callbacks: GestureEngineCallbacks;

  constructor(callbacks: GestureEngineCallbacks) {
    this.callbacks = callbacks;
  }

  get isRunning(): boolean {
    return this.active;
  }

  async start(): Promise<boolean> {
    if (this.active) return true;
    if (!navigator.mediaDevices?.getUserMedia) {
      this.callbacks.onStatus?.(false, 'Gestures unavailable', 'Camera API unavailable');
      return false;
    }

    this.callbacks.onStatus?.(false, 'Loading hand model…');

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: 'user',
          width: { ideal: 320 },
          height: { ideal: 240 },
          frameRate: { ideal: 20, max: 30 },
        },
        audio: false,
      });

      this.video = document.createElement('video');
      this.video.srcObject = this.stream;
      this.video.muted = true;
      this.video.playsInline = true;
      await this.video.play();

      this.canvas = document.createElement('canvas');
      this.canvas.width = 320;
      this.canvas.height = 240;
      this.ctx2d = this.canvas.getContext('2d', { willReadFrequently: false });

      const { FilesetResolver, HandLandmarker } = await import('@mediapipe/tasks-vision');
      const vision = await FilesetResolver.forVisionTasks(VISION_WASM_URL);
      this.landmarker = await HandLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: HAND_MODEL_URL,
          delegate: 'GPU',
        },
        runningMode: 'VIDEO',
        numHands: 2,
        minHandDetectionConfidence: 0.55,
        minHandPresenceConfidence: 0.55,
        minTrackingConfidence: 0.5,
      });

      this.active = true;
      this.lastInferMs = 0;
      this.callbacks.onStatus?.(true, 'Gestures Active');
      this.tick();
      return true;
    } catch (err) {
      this.stop();
      const msg = err instanceof Error ? err.message : 'Failed to start hand gestures';
      this.callbacks.onStatus?.(false, 'Gestures Off', msg);
      return false;
    }
  }

  private tick = (): void => {
    if (!this.active || !this.video || !this.canvas || !this.ctx2d || !this.landmarker) return;

    const nowMs = performance.now();
    // Decouple inference to ~18 FPS (55ms interval) so Three.js stays silky smooth
    if (!document.hidden && this.video.readyState >= 2 && nowMs - this.lastInferMs >= 55) {
      this.lastInferMs = nowMs;
      this.ctx2d.drawImage(this.video, 0, 0, 320, 240);
      try {
        const result = this.landmarker.detectForVideo(this.canvas, nowMs);
        this.processLandmarks(result.landmarks ?? [], nowMs);
      } catch {
        // Skip occasional dropped frame without tearing down camera
      }
    }

    this.loopId = window.requestAnimationFrame(this.tick);
  };

  private processLandmarks(hands: Landmark[][], nowMs: number): void {
    const tSec = nowMs / 1000;

    if (hands.length === 0) {
      this.prevX = null;
      this.prevY = null;
      this.prevSpread = null;
      this.palmHoldStartMs = 0;
      this.palmStopFired = false;
      if (this.pinching) {
        this.pinching = false;
        this.callbacks.onGesture({ type: 'grab', active: false, x: 0, y: 0 });
      }
      return;
    }

    // Gesture 2: Two-Hand Spread / Pinch -> Zoom
    if (hands.length >= 2) {
      const spreadRaw = dist2D(hands[0][9], hands[1][9]);
      const spread = this.fSpread.filter(spreadRaw, tSec);
      if (this.prevSpread !== null) {
        const delta = spread - this.prevSpread;
        if (Math.abs(delta) > 0.004) {
          this.callbacks.onGesture({ type: 'zoom', delta: delta * 5.2 });
        }
      }
      this.prevSpread = spread;
      return;
    }
    this.prevSpread = null;

    const lm = hands[0];
    // Mirror X for natural selfie interaction
    const rawX = 1 - lm[9].x;
    const rawY = lm[9].y;
    const x = this.fx.filter(rawX, tSec);
    const y = this.fy.filter(rawY, tSec);

    const openPalm = isOpenPalm(lm);
    const pinchDist = dist2D(lm[4], lm[8]);

    // Gesture 5: Index + Thumb Pinch -> Grab & move hologram core
    if (pinchDist < 0.045) {
      this.pinching = true;
      this.callbacks.onGesture({ type: 'grab', active: true, x: (x - 0.5) * 2.8, y: -(y - 0.5) * 2.0 });
      this.prevX = x;
      this.prevY = y;
      return;
    }
    if (this.pinching) {
      this.pinching = false;
      this.callbacks.onGesture({ type: 'grab', active: false, x: 0, y: 0 });
    }

    if (this.prevX !== null && this.prevY !== null) {
      const dx = x - this.prevX;
      const dy = y - this.prevY;
      const absDx = Math.abs(dx);

      // Gesture 4: Quick Horizontal Swipe
      if (absDx > 0.14 && Math.abs(dy) < 0.09 && nowMs - this.lastSwipeMs > 850) {
        this.lastSwipeMs = nowMs;
        this.callbacks.onGesture({ type: 'swipe', direction: dx > 0 ? 'right' : 'left' });
      }

      // Gesture 6: Quick Lateral Wave Wake (2 direction reversals inside 950ms)
      if (absDx > 0.045) {
        const dir = dx > 0 ? 1 : -1;
        if (nowMs - this.waveWindowStartMs > 950) {
          this.waveWindowStartMs = nowMs;
          this.waveReversals = 0;
          this.waveLastDir = dir;
        } else if (this.waveLastDir !== 0 && dir !== this.waveLastDir) {
          this.waveReversals++;
          this.waveLastDir = dir;
          if (this.waveReversals >= 2 && nowMs - this.lastWaveMs > 1800) {
            this.lastWaveMs = nowMs;
            this.waveReversals = 0;
            this.callbacks.onGesture({ type: 'wave' });
          }
        }
      }

      // Gesture 3: Raised Open Palm hold >= 300ms -> Stop / Interrupt
      const isStill = Math.hypot(dx, dy) < 0.025;
      if (openPalm && isStill && y < 0.62) {
        if (this.palmHoldStartMs === 0) {
          this.palmHoldStartMs = nowMs;
        } else if (!this.palmStopFired && nowMs - this.palmHoldStartMs >= 300) {
          this.palmStopFired = true;
          this.callbacks.onGesture({ type: 'stop' });
        }
      } else {
        this.palmHoldStartMs = 0;
        this.palmStopFired = false;
      }

      // Gesture 1: 1-Hand Open Move -> Orbit Hologram
      if (openPalm && (Math.abs(dx) > 0.0025 || Math.abs(dy) > 0.0025)) {
        this.callbacks.onGesture({ type: 'orbit', dx: dx * 3.8, dy: dy * 2.8 });
      }
    }

    this.prevX = x;
    this.prevY = y;
  }

  stop(): void {
    this.active = false;
    if (this.loopId !== null) {
      cancelAnimationFrame(this.loopId);
      this.loopId = null;
    }
    this.landmarker?.close?.();
    this.landmarker = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video = null;
    this.canvas = null;
    this.ctx2d = null;
    this.fx.reset();
    this.fy.reset();
    this.fSpread.reset();
    this.prevX = null;
    this.prevY = null;
    this.prevSpread = null;
    this.callbacks.onStatus?.(false, 'Gestures Off');
  }
}
