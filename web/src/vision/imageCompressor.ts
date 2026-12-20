import type { ChatMessage } from '../types/nova';

export interface CompressOptions {
  maxEdge?: number;
  quality?: number;
  mimeType?: 'image/jpeg' | 'image/webp';
}

export interface RectBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Computes aspect-ratio-preserving dimensions capped at `maxEdge` pixels.
 * Exported pure for unit testing.
 */
export function computeScaledDimensions(
  width: number,
  height: number,
  maxEdge = 1024,
): { width: number; height: number } {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const longest = Math.max(w, h);
  if (longest <= maxEdge) return { width: w, height: h };
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
  };
}

/**
 * Computes the padded bounding box around a user-drawn lasso polygon,
 * clamped safely inside the source image dimensions.
 */
export function computePaddedCropBox(
  points: ReadonlyArray<{ x: number; y: number }>,
  imageWidth: number,
  imageHeight: number,
  padding = 24,
): RectBox {
  if (points.length === 0) {
    return { x: 0, y: 0, width: imageWidth, height: imageHeight };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }

  const x0 = Math.max(0, Math.floor(minX - padding));
  const y0 = Math.max(0, Math.floor(minY - padding));
  const x1 = Math.min(imageWidth, Math.ceil(maxX + padding));
  const y1 = Math.min(imageHeight, Math.ceil(maxY + padding));
  return {
    x: x0,
    y: y0,
    width: Math.max(1, x1 - x0),
    height: Math.max(1, y1 - y0),
  };
}

/**
 * Builds an OpenAI-compatible multimodal ChatMessage payload.
 */
export function buildVisionPayload(prompt: string, imageDataUrl: string): ChatMessage {
  return {
    role: 'user',
    content: [
      { type: 'text', text: prompt.trim() || 'Explain clearly what is in this image.' },
      { type: 'image_url', image_url: { url: imageDataUrl } },
    ],
  };
}

/**
 * Compresses an HTMLImageElement, HTMLVideoElement, or HTMLCanvasElement client-side
 * (max edge 1024px, JPEG/WebP quality 0.82) for fast free-tier Vision uploads.
 */
export function compressImageSource(
  source: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement,
  options?: CompressOptions,
): { dataUrl: string; width: number; height: number; approxBytes: number } {
  const maxEdge = options?.maxEdge ?? 1024;
  const quality = options?.quality ?? 0.82;
  const mimeType = options?.mimeType ?? 'image/jpeg';

  const srcW =
    source instanceof HTMLVideoElement
      ? source.videoWidth
      : source instanceof HTMLImageElement
        ? source.naturalWidth || source.width
        : source.width;
  const srcH =
    source instanceof HTMLVideoElement
      ? source.videoHeight
      : source instanceof HTMLImageElement
        ? source.naturalHeight || source.height
        : source.height;

  const { width, height } = computeScaledDimensions(srcW, srcH, maxEdge);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.drawImage(source, 0, 0, width, height);
  }
  const dataUrl = canvas.toDataURL(mimeType, quality);
  const base64Part = dataUrl.split(',')[1] ?? '';
  const approxBytes = Math.round((base64Part.length * 3) / 4);
  return { dataUrl, width, height, approxBytes };
}

export async function compressBlobOrFile(
  blob: Blob,
  options?: CompressOptions,
): Promise<{ dataUrl: string; width: number; height: number; approxBytes: number }> {
  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Failed to decode image for compression.'));
      el.src = objectUrl;
    });
    return compressImageSource(img, options);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export function cropCanvasRegion(
  source: HTMLCanvasElement | HTMLImageElement,
  rect: RectBox,
  options?: CompressOptions,
): { dataUrl: string; width: number; height: number; approxBytes: number } {
  const maxEdge = options?.maxEdge ?? 1024;
  const quality = options?.quality ?? 0.82;
  const mimeType = options?.mimeType ?? 'image/jpeg';
  const scaled = computeScaledDimensions(rect.width, rect.height, maxEdge);
  const canvas = document.createElement('canvas');
  canvas.width = scaled.width;
  canvas.height = scaled.height;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.drawImage(
      source,
      rect.x,
      rect.y,
      rect.width,
      rect.height,
      0,
      0,
      scaled.width,
      scaled.height,
    );
  }
  const dataUrl = canvas.toDataURL(mimeType, quality);
  const base64Part = dataUrl.split(',')[1] ?? '';
  return {
    dataUrl,
    width: scaled.width,
    height: scaled.height,
    approxBytes: Math.round((base64Part.length * 3) / 4),
  };
}
