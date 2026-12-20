import {
  computePaddedCropBox,
  cropCanvasRegion,
  type RectBox,
} from './imageCompressor';

export interface LassoResult {
  dataUrl: string;
  width: number;
  height: number;
  approxBytes: number;
  cropBox: RectBox;
}

/**
 * Captures a single frame from the user's screen via getDisplayMedia (desktop browsers).
 */
export async function captureDisplayFrame(): Promise<string> {
  if (!navigator.mediaDevices?.getDisplayMedia) {
    throw new Error('Screen capture is not supported in this browser. Upload or paste (Ctrl+V) a screenshot instead.');
  }
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: { frameRate: { ideal: 10 } },
    audio: false,
  });
  try {
    const video = document.createElement('video');
    video.srcObject = stream;
    video.muted = true;
    video.playsInline = true;
    await video.play();
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, video.videoWidth);
    canvas.height = Math.max(1, video.videoHeight);
    canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.92);
  } finally {
    stream.getTracks().forEach((t) => t.stop());
  }
}

/**
 * Full-screen translucent HTML5 Canvas lasso overlay supporting mouse and touch.
 * Returns the cropped & compressed region (with 24px context padding), or null if cancelled (Esc).
 */
export function openCircleLassoOverlay(sourceDataUrl: string): Promise<LassoResult | null> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onerror = () => reject(new Error('Could not open screenshot for Circle-to-Explain.'));
    img.onload = () => {
      const overlay = document.createElement('div');
      overlay.id = 'nova-lasso-overlay';
      overlay.style.cssText = [
        'position:fixed',
        'inset:0',
        'z-index:100',
        'background:rgba(3,6,12,0.88)',
        'display:flex',
        'align-items:center',
        'justify-content:center',
        'touch-action:none',
        'cursor:crosshair',
      ].join(';');

      const canvas = document.createElement('canvas');
      canvas.style.cssText = 'max-width:100vw;max-height:100vh;display:block;touch-action:none;';
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Canvas 2D context unavailable.'));
        return;
      }

      // Match display viewport while tracking exact source scale for crisp crops
      const scale = Math.min(
        window.innerWidth / Math.max(1, img.naturalWidth),
        window.innerHeight / Math.max(1, img.naturalHeight),
      );
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));

      const hint = document.createElement('div');
      hint.style.cssText = [
        'position:fixed',
        'top:16px',
        'left:50%',
        'transform:translateX(-50%)',
        'padding:7px 16px',
        'border-radius:999px',
        'background:rgba(8,16,32,0.88)',
        'border:1px solid rgba(72,232,255,0.45)',
        'color:#eef6ff',
        'font:600 12.5px Inter,system-ui,sans-serif',
        'display:flex',
        'gap:10px',
        'align-items:center',
        'z-index:101',
      ].join(';');
      hint.innerHTML =
        '<span>Draw a circle around anything</span><button id="nova-lasso-cancel" style="background:rgba(255,91,118,0.2);border:1px solid rgba(255,91,118,0.5);color:#ffd0d8;border-radius:999px;padding:3px 10px;cursor:pointer;font-size:11.5px;">Cancel (Esc)</button>';

      overlay.appendChild(canvas);
      overlay.appendChild(hint);
      document.body.appendChild(overlay);

      const points: Array<{ x: number; y: number }> = [];
      let drawing = false;

      const redraw = () => {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        ctx.fillStyle = 'rgba(3, 6, 12, 0.36)';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        if (points.length >= 2) {
          ctx.save();
          ctx.strokeStyle = '#48e8ff';
          ctx.lineWidth = 3;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.shadowColor = '#48e8ff';
          ctx.shadowBlur = 12;
          ctx.beginPath();
          ctx.moveTo(points[0].x, points[0].y);
          for (let i = 1; i < points.length; i++) {
            ctx.lineTo(points[i].x, points[i].y);
          }
          ctx.stroke();
          ctx.restore();
        }
      };

      const cleanup = () => {
        window.removeEventListener('keydown', onKey);
        overlay.remove();
      };

      const cancel = () => {
        cleanup();
        resolve(null);
      };

      const onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape') cancel();
      };

      window.addEventListener('keydown', onKey);
      hint.querySelector('#nova-lasso-cancel')?.addEventListener('click', cancel);

      const toCanvasPoint = (e: PointerEvent) => {
        const rect = canvas.getBoundingClientRect();
        return {
          x: Math.max(0, Math.min(canvas.width, e.clientX - rect.left)),
          y: Math.max(0, Math.min(canvas.height, e.clientY - rect.top)),
        };
      };

      canvas.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        drawing = true;
        points.length = 0;
        points.push(toCanvasPoint(e));
        redraw();
      });

      canvas.addEventListener('pointermove', (e) => {
        if (!drawing) return;
        e.preventDefault();
        points.push(toCanvasPoint(e));
        redraw();
      });

      canvas.addEventListener('pointerup', () => {
        if (!drawing) return;
        drawing = false;
        if (points.length < 3) {
          redraw();
          return;
        }
        // Convert drawn canvas coordinates back to original image pixels + 24px context padding
        const srcPoints = points.map((p) => ({
          x: p.x / Math.max(0.0001, scale),
          y: p.y / Math.max(0.0001, scale),
        }));
        const cropBox = computePaddedCropBox(srcPoints, img.naturalWidth, img.naturalHeight, 24);
        const cropped = cropCanvasRegion(img, cropBox, {
          maxEdge: 1024,
          quality: 0.82,
          mimeType: 'image/jpeg',
        });
        cleanup();
        resolve({ ...cropped, cropBox });
      });

      redraw();
    };
    img.src = sourceDataUrl;
  });
}
