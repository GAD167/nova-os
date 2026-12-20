import { OneEuroFilter } from './oneEuroFilter';
import type { GestureEvent } from '../types/nova';

interface Landmark {
  x: number;
  y: number;
  z: number;
}

export interface GestureEngineCallbacks {
  onGesture: (event: GestureEvent) => void;
  onStatus?: (active: boolean, label: string, error?: string) => void;
  onDetectedLabel?: (label: string) => void;
}

const VISION_WASM_URL =
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0/wasm';
const HAND_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

// Minimal MediaPipe 21-point hand skeleton connections for the 120x90 corner overlay
const HAND_CONNECTIONS: ReadonlyArray<[number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

function dist2D(a: Landmark, b: Landmark): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function isFingerExtended(lm: Landmark[], tip: number, pip: number, wrist: number): boolean {
  return dist2D(lm[tip], lm[wrist]) > dist2D(lm[pip], lm[wrist]) * 1.1;
}

function isOpenPalm(lm: Landmark[]): boolean {
  return (
    isFingerExtended(lm, 8, 6, 0) &&
    isFingerExtended(lm, 12, 10, 0) &&
    isFingerExtended(lm, 16, 14, 0) &&
    isFingerExtended(lm, 20, 18, 0)
  );
}

function isIndexPoint(lm: Landmark[]): boolean {
  return (
    isFingerExtended(lm, 8, 6, 0) &&
    !isFingerExtended(lm, 12, 10, 0) &&
    !isFingerExtended(lm, 16, 14, 0) &&
    !isFingerExtended(lm, 20, 18, 0)
  );
}

function isClosedFist(lm: Landmark[]): boolean {
  return (
    !isFingerExtended(lm, 8, 6, 0) &&
    !isFingerExtended(lm, 12, 10, 0) &&
    !isFingerExtended(lm, 16, 14, 0) &&
    !isFingerExtended(lm, 20, 18, 0)
  );
}

/**
 * Decoupled ~18 FPS MediaPipe Hand Landmarker engine running locally on a 320x240 frame.
 * Features GPU -> CPU fallback, One-Euro Filter smoothing, and an optional 120x90
 * landmark preview canvas with live gesture label readout.
 */
export class GestureEngine {
  private video: HTMLVideoElement | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private ctx2d: CanvasRenderingContext2D | null = null;
  private previewCanvas: HTMLCanvasElement | null = null;
  private previewCtx: CanvasRenderingContext2D | null = null;
  private stream: MediaStream | null = null;
  private landmarker: {
    detectForVideo: (image: HTMLCanvasElement, timestampMs: number) => { landmarks: Landmark[][] };
    close?: () => void;
  } | null = null;
  private loopId: number | null = null;
  private lastInferMs = 0;
  private active = false;
  private lastLabel = 'No hand';

  private readonly fx = new OneEuroFilter(1.25, 0.06);
  private readonly fy = new OneEuroFilter(1.25, 0.06);
  private readonly fSpread = new OneEuroFilter(1.15, 0.05);

  private prevX: number | null = null;
  private prevY: number | null = null;
  private prevSpread: number | null = null;
  private palmHoldStartMs = 0;
  private palmStopFired = false;
  private fistHoldStartMs = 0;
  private fistResetFired = false;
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

  attachPreviewCanvas(canvas: HTMLCanvasElement | null): void {
    this.previewCanvas = canvas;
    this.previewCtx = canvas ? canvas.getContext('2d') : null;
  }

  private setLabel(label: string): void {
    if (this.lastLabel !== label) {
      this.lastLabel = label;
      this.callbacks.onDetectedLabel?.(label);
    }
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

      // Try GPU delegate first; fall back cleanly to CPU if WebGL delegate fails on laptop drivers
      try {
        this.landmarker = await HandLandmarker.createFromOptions(vision, {
          baseOptions: { modelAssetPath: HAND_MODEL_URL, delegate: 'GPU' },
          runningMode: 'VIDEO',
          numHands: 2,
          minHandDetectionConfidence: 0.45,
          minHandPresenceConfidence: 0.45,
          minTrackingConfidence: 0.45,
        });
      } catch (gpuErr) {
        console.warn('[NOVA] MediaPipe GPU delegate unavailable, falling back to CPU:', gpuErr);
        this.landmarker = await HandLandmarker.createFromOptions(vision, {
          baseOptions: { modelAssetPath: HAND_MODEL_URL, delegate: 'CPU' },
          runningMode: 'VIDEO',
          numHands: 2,
          minHandDetectionConfidence: 0.45,
          minHandPresenceConfidence: 0.45,
          minTrackingConfidence: 0.45,
        });
      }

      this.active = true;
      this.lastInferMs = 0;
      this.setLabel('Tracking…');
      this.callbacks.onStatus?.(true, 'Gestures Active');
      this.tick();
      return true;
    } catch (err) {
      this.stop();
      const msg = err instanceof Error ? err.message : 'Failed to start hand gestures';
      console.error('[NOVA] GestureEngine failed to initialize:', msg);
      this.callbacks.onStatus?.(false, 'Gestures Error', msg);
      return false;
    }
  }

  private drawPreview(hands: Landmark[][]): void {
    if (!this.previewCanvas || !this.previewCtx || !this.video) return;
    const ctx = this.previewCtx;
    const w = this.previewCanvas.width;
    const h = this.previewCanvas.height;

    ctx.save();
    ctx.clearRect(0, 0, w, h);
    // Draw mirrored webcam frame
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(this.video, 0, 0, w, h);

    // Draw cyan skeleton + emerald landmark dots
    for (const lm of hands) {
      ctx.strokeStyle = 'rgba(72, 232, 255, 0.85)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      for (const [a, b] of HAND_CONNECTIONS) {
        const pa = lm[a];
        const pb = lm[b];
        if (!pa || !pb) continue;
        ctx.moveTo(pa.x * w, pa.y * h);
        ctx.lineTo(pb.x * w, pb.y * h);
      }
      ctx.stroke();

      ctx.fillStyle = '#34f5b5';
      for (const p of lm) {
        ctx.beginPath();
        ctx.arc(p.x * w, p.y * h, 1.8, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  private tick = (): void => {
    if (!this.active || !this.video || !this.canvas || !this.ctx2d || !this.landmarker) return;

    const nowMs = performance.now();
    if (!document.hidden && this.video.readyState >= 2 && nowMs - this.lastInferMs >= 50) {
      this.lastInferMs = nowMs;
      this.ctx2d.drawImage(this.video, 0, 0, 320, 240);
      try {
        const result = this.landmarker.detectForVideo(this.canvas, nowMs);
        const hands = result.landmarks ?? [];
        this.drawPreview(hands);
        this.processLandmarks(hands, nowMs);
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
      this.setLabel('No hand');
      if (this.pinching) {
        this.pinching = false;
        this.callbacks.onGesture({ type: 'grab', active: false, x: 0, y: 0 });
      }
      return;
    }

    // Gesture: 2-Hand Spread / Pinch -> Zoom OR 2-Hand Pinched Pull-Apart -> Exploded View
    if (hands.length >= 2) {
      const bothPinched =
        dist2D(hands[0][4], hands[0][8]) < 0.065 && dist2D(hands[1][4], hands[1][8]) < 0.065;
      const spreadRaw = dist2D(hands[0][9], hands[1][9]);
      const spread = this.fSpread.filter(spreadRaw, tSec);
      this.setLabel(bothPinched ? '2-Hand Explode' : '2-Hand Zoom');
      if (this.prevSpread !== null) {
        const delta = spread - this.prevSpread;
        if (Math.abs(delta) > 0.003) {
          if (bothPinched) {
            this.callbacks.onGesture({ type: 'explode', delta: delta * 3.4 });
          } else {
            this.callbacks.onGesture({ type: 'zoom', delta: delta * 7.5 });
          }
        }
      }
      this.prevSpread = spread;
      return;
    }
    this.prevSpread = null;

    const lm = hands[0];
    const rawX = 1 - lm[9].x;
    const rawY = lm[9].y;
    const x = this.fx.filter(rawX, tSec);
    const y = this.fy.filter(rawY, tSec);

    const openPalm = isOpenPalm(lm);
    const pointing = isIndexPoint(lm);
    const fist = isClosedFist(lm);
    const pinchDist = dist2D(lm[4], lm[8]);

    // Gesture: Closed Fist held >= 1000ms -> Reset camera & collapse explode
    if (fist) {
      if (this.fistHoldStartMs === 0) {
        this.fistHoldStartMs = nowMs;
      } else if (!this.fistResetFired && nowMs - this.fistHoldStartMs >= 1000) {
        this.fistResetFired = true;
        this.setLabel('Fist Reset');
        this.callbacks.onGesture({ type: 'fist_reset' });
      }
    } else {
      this.fistHoldStartMs = 0;
      this.fistResetFired = false;
    }

    // Gesture: Index-finger point -> highlight hovered 3D part
    if (pointing) {
      this.setLabel('Point Inspect');
      this.callbacks.onGesture({ type: 'point', x: 1 - lm[8].x, y: lm[8].y });
      this.prevX = x;
      this.prevY = y;
      return;
    }

    // Gesture: Index + Thumb Pinch -> Pinch Rotate + gentle grab
    if (pinchDist < 0.055) {
      this.pinching = true;
      this.setLabel('Pinch Rotate');
      if (this.prevX !== null && this.prevY !== null) {
        const dx = x - this.prevX;
        const dy = y - this.prevY;
        if (Math.abs(dx) > 0.0015 || Math.abs(dy) > 0.0015) {
          this.callbacks.onGesture({ type: 'orbit', dx: dx * 5.2, dy: dy * 3.8 });
        }
      }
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

      // Gesture: Quick Horizontal Swipe -> Switch form
      if (absDx > 0.14 && Math.abs(dy) < 0.09 && nowMs - this.lastSwipeMs > 850) {
        this.lastSwipeMs = nowMs;
        this.setLabel(dx > 0 ? 'Swipe Right' : 'Swipe Left');
        this.callbacks.onGesture({ type: 'swipe', direction: dx > 0 ? 'right' : 'left' });
      }

      // Gesture: Quick Lateral Wave -> Wake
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
            this.setLabel('Wave Wake');
            this.callbacks.onGesture({ type: 'wave' });
          }
        }
      }

      // Gesture: Raised Open Palm hold >= 300ms -> Stop / Interrupt
      const isStill = Math.hypot(dx, dy) < 0.022;
      if (openPalm && isStill && y < 0.65) {
        if (this.palmHoldStartMs === 0) {
          this.palmHoldStartMs = nowMs;
        } else if (!this.palmStopFired && nowMs - this.palmHoldStartMs >= 300) {
          this.palmStopFired = true;
          this.setLabel('Palm Stop');
          this.callbacks.onGesture({ type: 'stop' });
        }
      } else {
        this.palmHoldStartMs = 0;
        this.palmStopFired = false;
      }

      // Gesture: 1-Hand Move -> Translate + gentle orbit
      if (openPalm && !isStill) {
        this.setLabel('Move');
        this.callbacks.onGesture({
          type: 'grab',
          active: true,
          x: (x - 0.5) * 2.6,
          y: -(y - 0.5) * 1.8,
        });
        this.callbacks.onGesture({ type: 'orbit', dx: dx * 2.6, dy: dy * 1.8 });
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
    this.setLabel('Off');
    this.callbacks.onStatus?.(false, 'Gestures Off');
  }
}
