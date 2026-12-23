// Canvas Tools: Bucket Flood-Fill, Eyedropper, Lasso Polygon Helper, Copy/Cut/Paste
import { hexToRgb, rgbToHex } from '../ui/colorPicker.js';

/**
 * Flood-fill target layer canvas at (startX, startY) with optional referenceCanvas
 * and expandPx (dilates filled mask outward to eliminate anti-aliased gaps under line art).
 * @param {HTMLCanvasElement} targetCanvas
 * @param {number} startX
 * @param {number} startY
 * @param {string} fillHex
 * @param {number} opacity
 * @param {number} tolerance
 * @param {HTMLCanvasElement|null} referenceCanvas
 * @param {number} expandPx
 * @return {boolean}
 */
export function floodFillCanvas(
  targetCanvas,
  startX,
  startY,
  fillHex,
  opacity = 1,
  tolerance = 32,
  referenceCanvas = null,
  expandPx = 1,
  lockAlpha = false
) {
  const x0 = Math.floor(startX);
  const y0 = Math.floor(startY);
  const w = targetCanvas.width;
  const h = targetCanvas.height;
  if (x0 < 0 || y0 < 0 || x0 >= w || y0 >= h) return false;

  const fillRgb = hexToRgb(fillHex);
  if (!fillRgb) return false;
  const fillA = Math.round(opacity * 255);

  const refCanvas = referenceCanvas || targetCanvas;
  const refData = refCanvas.getContext('2d').getImageData(0, 0, w, h).data;

  const targetCtx = targetCanvas.getContext('2d');
  const targetImgData = targetCtx.getImageData(0, 0, w, h);
  const outData = targetImgData.data;

  const startIdx = (y0 * w + x0) * 4;
  const tr = refData[startIdx];
  const tg = refData[startIdx + 1];
  const tb = refData[startIdx + 2];
  const ta = refData[startIdx + 3];

  if (
    Math.abs(outData[startIdx] - fillRgb.r) <= 2 &&
    Math.abs(outData[startIdx + 1] - fillRgb.g) <= 2 &&
    Math.abs(outData[startIdx + 2] - fillRgb.b) <= 2 &&
    Math.abs(outData[startIdx + 3] - fillA) <= 2
  ) {
    return false;
  }

  let mask = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  let top = 0;
  stack[top++] = y0 * w + x0;
  mask[y0 * w + x0] = 1;

  const matches = (idx) =>
    Math.abs(refData[idx] - tr) <= tolerance &&
    Math.abs(refData[idx + 1] - tg) <= tolerance &&
    Math.abs(refData[idx + 2] - tb) <= tolerance &&
    Math.abs(refData[idx + 3] - ta) <= tolerance;

  while (top > 0) {
    const pos = stack[--top];
    const px = pos % w;
    const py = (pos - px) / w;

    if (px > 0) {
      const n = pos - 1;
      if (!mask[n] && matches(n * 4)) { mask[n] = 1; stack[top++] = n; }
    }
    if (px < w - 1) {
      const n = pos + 1;
      if (!mask[n] && matches(n * 4)) { mask[n] = 1; stack[top++] = n; }
    }
    if (py > 0) {
      const n = pos - w;
      if (!mask[n] && matches(n * 4)) { mask[n] = 1; stack[top++] = n; }
    }
    if (py < h - 1) {
      const n = pos + w;
      if (!mask[n] && matches(n * 4)) { mask[n] = 1; stack[top++] = n; }
    }
  }

  // Optional morphological expansion (dilate) or contraction (erode)
  const steps = Math.max(-4, Math.min(10, Math.round(expandPx)));
  if (steps > 0) {
    for (let s = 0; s < steps; s++) {
      const nextMask = new Uint8Array(mask);
      for (let y = 0; y < h; y++) {
        const row = y * w;
        for (let x = 0; x < w; x++) {
          const p = row + x;
          if (mask[p]) continue;
          if (
            (x > 0 && mask[p - 1]) ||
            (x < w - 1 && mask[p + 1]) ||
            (y > 0 && mask[p - w]) ||
            (y < h - 1 && mask[p + w])
          ) {
            nextMask[p] = 1;
          }
        }
      }
      mask = nextMask;
    }
  } else if (steps < 0) {
    for (let s = 0; s < Math.abs(steps); s++) {
      const nextMask = new Uint8Array(mask);
      for (let y = 0; y < h; y++) {
        const row = y * w;
        for (let x = 0; x < w; x++) {
          const p = row + x;
          if (!mask[p]) continue;
          if (
            x === 0 || x === w - 1 || y === 0 || y === h - 1 ||
            !mask[p - 1] || !mask[p + 1] || !mask[p - w] || !mask[p + w]
          ) {
            nextMask[p] = 0;
          }
        }
      }
      mask = nextMask;
    }
  }

  for (let p = 0; p < mask.length; p++) {
    if (!mask[p]) continue;
    const idx = p * 4;
    if (lockAlpha) {
      // Preserve existing transparency: only recolor non-transparent pixels
      if (outData[idx + 3] === 0) continue;
      outData[idx] = fillRgb.r;
      outData[idx + 1] = fillRgb.g;
      outData[idx + 2] = fillRgb.b;
    } else {
      outData[idx] = fillRgb.r;
      outData[idx + 1] = fillRgb.g;
      outData[idx + 2] = fillRgb.b;
      outData[idx + 3] = fillA;
    }
  }

  targetCtx.putImageData(targetImgData, 0, 0);
  return true;
}

/**
 * Sample visible pixel color from the composited display canvas.
 * @param {HTMLCanvasElement} displayCanvas
 * @param {number} x
 * @param {number} y
 * @return {string|null}
 */
export function pickColorAt(displayCanvas, x, y) {
  const px = Math.floor(x);
  const py = Math.floor(y);
  if (px < 0 || py < 0 || px >= displayCanvas.width || py >= displayCanvas.height) return null;
  const ctx = displayCanvas.getContext('2d');
  const d = ctx.getImageData(px, py, 1, 1).data;
  if (d[3] === 0) return '#ffffff';
  return rgbToHex(d[0], d[1], d[2]);
}

/**
 * Build a Path2D from an array of lasso polygon points.
 * @param {Array<{x: number, y: number}>} points
 * @return {Path2D}
 */
export function buildLassoPath(points) {
  const path = new Path2D();
  if (!points || points.length < 2) return path;
  path.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length; i++) {
    path.lineTo(points[i].x, points[i].y);
  }
  path.closePath();
  return path;
}

/**
 * Extract pixels inside a lasso selection (or whole layer if no lasso) into a clipboard canvas.
 * @param {HTMLCanvasElement} layerCanvas
 * @param {Array<{x: number, y: number}>|null} lassoPoints
 * @param {boolean} clearSource
 * @return {HTMLCanvasElement}
 */
export function copyRegionFromCanvas(layerCanvas, lassoPoints, clearSource = false) {
  const clip = document.createElement('canvas');
  clip.width = layerCanvas.width;
  clip.height = layerCanvas.height;
  const cctx = clip.getContext('2d');

  if (lassoPoints && lassoPoints.length >= 3) {
    const path = buildLassoPath(lassoPoints);
    cctx.save();
    cctx.clip(path);
    cctx.drawImage(layerCanvas, 0, 0);
    cctx.restore();

    if (clearSource) {
      const lctx = layerCanvas.getContext('2d');
      lctx.save();
      lctx.clip(path);
      lctx.clearRect(0, 0, layerCanvas.width, layerCanvas.height);
      lctx.restore();
    }
  } else {
    cctx.drawImage(layerCanvas, 0, 0);
    if (clearSource) {
      layerCanvas.getContext('2d').clearRect(0, 0, layerCanvas.width, layerCanvas.height);
    }
  }

  return clip;
}

/**
 * Extract cropped floating region inside a lasso polygon for interactive transform (move/scale/rotate).
 * @param {HTMLCanvasElement} layerCanvas
 * @param {Array<{x: number, y: number}>} lassoPoints
 * @return {{cropCanvas: HTMLCanvasElement, baseCanvas: HTMLCanvasElement, cx: number, cy: number, width: number, height: number}|null}
 */
export function extractLassoTransformRegion(layerCanvas, lassoPoints) {
  if (!lassoPoints || lassoPoints.length < 3) return null;

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of lassoPoints) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }

  const x = Math.max(0, Math.floor(minX));
  const y = Math.max(0, Math.floor(minY));
  const right = Math.min(layerCanvas.width, Math.ceil(maxX));
  const bottom = Math.min(layerCanvas.height, Math.ceil(maxY));
  const w = right - x;
  const h = bottom - y;
  if (w < 4 || h < 4) return null;

  const path = buildLassoPath(lassoPoints);

  // Full masked extraction then cropped to bounding box
  const fullMask = document.createElement('canvas');
  fullMask.width = layerCanvas.width;
  fullMask.height = layerCanvas.height;
  const fmCtx = fullMask.getContext('2d');
  fmCtx.save();
  fmCtx.clip(path);
  fmCtx.drawImage(layerCanvas, 0, 0);
  fmCtx.restore();

  const cropCanvas = document.createElement('canvas');
  cropCanvas.width = w;
  cropCanvas.height = h;
  cropCanvas.getContext('2d').drawImage(fullMask, x, y, w, h, 0, 0, w, h);

  // Base canvas with selected pixels removed
  const baseCanvas = document.createElement('canvas');
  baseCanvas.width = layerCanvas.width;
  baseCanvas.height = layerCanvas.height;
  const bCtx = baseCanvas.getContext('2d');
  bCtx.drawImage(layerCanvas, 0, 0);
  bCtx.save();
  bCtx.clip(path);
  bCtx.clearRect(0, 0, baseCanvas.width, baseCanvas.height);
  bCtx.restore();

  return {
    cropCanvas,
    baseCanvas,
    cx: x + w / 2,
    cy: y + h / 2,
    width: w,
    height: h,
  };
}
