// Brush Engine using perfect-freehand for Pen & Eraser, plus Pencil, Airbrush, Crayon, Blur
import { getStroke } from '/vendor/perfect-freehand.mjs';

export const BRUSH_PRESETS = {
  pencil: { name: 'Pencil', defaultSize: 5, defaultOpacity: 0.85, defaultStabilizer: 25, defaultTaper: false, isEraser: false },
  pen: { name: 'Pen', defaultSize: 8, defaultOpacity: 1.0, defaultStabilizer: 35, defaultTaper: false, isEraser: false },
  hardEdge: { name: 'Hard Edge', defaultSize: 6, defaultOpacity: 1.0, defaultStabilizer: 30, defaultTaper: false, isEraser: false, hardEdge: true },
  airbrush: { name: 'Airbrush', defaultSize: 32, defaultOpacity: 0.45, defaultStabilizer: 15, defaultTaper: false, isEraser: false },
  crayon: { name: 'Crayon', defaultSize: 16, defaultOpacity: 0.9, defaultStabilizer: 25, defaultTaper: false, isEraser: false },
  blur: { name: 'Blur', defaultSize: 28, defaultOpacity: 0.7, defaultStabilizer: 15, defaultTaper: false, isEraser: false },
  eraser: { name: 'Eraser', defaultSize: 16, defaultOpacity: 1.0, defaultStabilizer: 25, defaultTaper: false, isEraser: true },
};

/**
 * Threshold the alpha channel of an isolated stroke buffer canvas to binary 0 or 255.
 * Optionally restricted to a bounding box { minX, minY, maxX, maxY } for fast per-stroke execution.
 * @param {HTMLCanvasElement} canvas
 * @param {number} [threshold=128]
 * @param {{minX: number, minY: number, maxX: number, maxY: number}|null} [bounds=null]
 */
export function aliasStroke(canvas, threshold = 128, bounds = null) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  if (w <= 0 || h <= 0) return;

  let sx = 0;
  let sy = 0;
  let sw = w;
  let sh = h;
  if (bounds) {
    sx = Math.max(0, Math.floor(bounds.minX));
    sy = Math.max(0, Math.floor(bounds.minY));
    const ex = Math.min(w, Math.ceil(bounds.maxX));
    const ey = Math.min(h, Math.ceil(bounds.maxY));
    sw = ex - sx;
    sh = ey - sy;
    if (sw <= 0 || sh <= 0) return;
  }

  const img = ctx.getImageData(sx, sy, sw, sh);
  const d = img.data;
  for (let i = 3; i < d.length; i += 4) {
    d[i] = d[i] >= threshold ? 255 : 0;
  }
  ctx.putImageData(img, sx, sy);
}

/**
 * Convert perfect-freehand polygon points into a Canvas Path2D.
 * @param {Array<Array<number>>} strokePoints
 * @return {Path2D}
 */
function buildFreehandPath(strokePoints) {
  const path = new Path2D();
  if (!strokePoints.length) return path;
  const [first, ...rest] = strokePoints;
  path.moveTo(first[0], first[1]);
  for (let i = 0; i < rest.length; i++) {
    const curr = rest[i];
    const next = rest[(i + 1) % rest.length];
    const midX = (curr[0] + next[0]) / 2;
    const midY = (curr[1] + next[1]) / 2;
    path.quadraticCurveTo(curr[0], curr[1], midX, midY);
  }
  path.closePath();
  return path;
}

/**
 * Deterministic pseudo-random helper for stable brush grain.
 * @param {number} seed
 * @return {number}
 */
function hashRand(seed) {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

/**
 * Render a full stroke for vector-like perfect-freehand brushes (Pen & Eraser).
 * @param {CanvasRenderingContext2D} ctx
 * @param {Array<{x: number, y: number, pressure: number}>} points
 * @param {{brushId: string, size: number, opacity: number, stabilizer: number, color: string}} opts
 */
export function renderFreehandStroke(ctx, points, opts) {
  if (points.length === 0) return;
  const input = points.map((p) => [p.x, p.y, 0.5]);
  const smoothing = 0.4 + ((opts.stabilizer ?? 35) / 100) * 0.5;
  const streamline = 0.2;
  const tapered = Boolean(opts.taper);

  // Uniform rounded ends when taper is OFF; sharp pointed tips when taper is ON
  const outline = getStroke(input, {
    size: opts.size,
    thinning: tapered ? 0.55 : 0,
    smoothing,
    streamline,
    simulatePressure: tapered,
    start: { cap: true, taper: tapered ? true : 0 },
    end: { cap: true, taper: tapered ? true : 0 },
  });

  const path = buildFreehandPath(outline);
  ctx.save();
  if (opts.brushId === 'eraser') {
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = '#000000';
    ctx.globalAlpha = opts.opacity;
  } else {
    ctx.globalCompositeOperation = opts.lockAlpha ? 'source-atop' : 'source-over';
    ctx.fillStyle = opts.color;
    ctx.globalAlpha = opts.opacity;
  }
  ctx.fill(path);
  ctx.restore();
}

/**
 * Stamp a textured segment between two points for Pencil, Airbrush, Crayon, or Blur.
 * @param {CanvasRenderingContext2D} ctx
 * @param {{x: number, y: number, pressure: number}} p0
 * @param {{x: number, y: number, pressure: number}} p1
 * @param {{brushId: string, size: number, opacity: number, color: string}} opts
 */
export function stampSegment(ctx, p0, p1, opts) {
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const dist = Math.hypot(dx, dy);
  const step = Math.max(1, opts.size * (opts.brushId === 'airbrush' ? 0.22 : 0.18));
  const steps = Math.max(1, Math.ceil(dist / step));

  ctx.save();
  if (opts.lockAlpha) {
    ctx.globalCompositeOperation = 'source-atop';
  }
  const taperStart = typeof opts.taperStart === 'number' ? opts.taperStart : 1;
  const taperEnd = typeof opts.taperEnd === 'number' ? opts.taperEnd : 1;

  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const x = p0.x + dx * t;
    const y = p0.y + dy * t;
    const pressure = (p0.pressure + (p1.pressure - p0.pressure) * t) || 0.5;
    const taperMul = opts.taper ? (taperStart + (taperEnd - taperStart) * t) : 1;
    const radius = Math.max(0.6, ((opts.size * (0.55 + pressure * 0.6)) / 2) * taperMul);

    if (opts.brushId === 'pencil') {
      drawPencilDab(ctx, x, y, radius, opts.color, opts.opacity);
    } else if (opts.brushId === 'airbrush') {
      drawAirbrushDab(ctx, x, y, radius, opts.color, opts.opacity);
    } else if (opts.brushId === 'crayon') {
      drawCrayonDab(ctx, x, y, radius, opts.color, opts.opacity);
    } else if (opts.brushId === 'blur') {
      drawBlurDab(ctx, x, y, radius, opts.opacity);
    }
  }
  ctx.restore();
}

/**
 * Draw grainy graphite pencil dab.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} x
 * @param {number} y
 * @param {number} r
 * @param {string} color
 * @param {number} opacity
 */
function drawPencilDab(ctx, x, y, r, color, opacity) {
  ctx.fillStyle = color;
  const count = Math.max(5, Math.floor(r * 3.5));
  for (let i = 0; i < count; i++) {
    const angle = hashRand(x * 3.1 + y * 1.7 + i) * Math.PI * 2;
    const rad = Math.sqrt(hashRand(x * 1.3 + y * 5.9 + i * 2)) * r;
    const gx = x + Math.cos(angle) * rad;
    const gy = y + Math.sin(angle) * rad;
    ctx.globalAlpha = opacity * (0.28 + hashRand(gx + gy) * 0.45);
    ctx.fillRect(gx, gy, 1.3, 1.3);
  }
}

/**
 * Draw soft radial airbrush dab.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} x
 * @param {number} y
 * @param {number} r
 * @param {string} color
 * @param {number} opacity
 */
function drawAirbrushDab(ctx, x, y, r, color, opacity) {
  const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
  grad.addColorStop(0, color);
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.globalAlpha = opacity * 0.18;
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

/**
 * Draw rough waxy crayon dab with paper tooth texture.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} x
 * @param {number} y
 * @param {number} r
 * @param {string} color
 * @param {number} opacity
 */
function drawCrayonDab(ctx, x, y, r, color, opacity) {
  ctx.fillStyle = color;
  const count = Math.max(8, Math.floor(r * 4.5));
  for (let i = 0; i < count; i++) {
    const ox = (hashRand(x + i * 3.7) * 2 - 1) * r;
    const oy = (hashRand(y + i * 7.1) * 2 - 1) * r;
    if (ox * ox + oy * oy > r * r) continue;
    // Simulate paper tooth by skipping some coordinates
    const tooth = hashRand(Math.floor((x + ox) / 2) * 19 + Math.floor((y + oy) / 2) * 37);
    if (tooth < 0.32) continue;
    ctx.globalAlpha = opacity * (0.35 + tooth * 0.55);
    ctx.fillRect(x + ox, y + oy, 2.2, 2.2);
  }
}

/**
 * Apply localized soft blur dab directly on the active layer canvas.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} x
 * @param {number} y
 * @param {number} r
 * @param {number} opacity
 */
function drawBlurDab(ctx, x, y, r, opacity) {
  const size = Math.ceil(r * 2);
  if (size < 4) return;
  const sx = Math.max(0, Math.floor(x - r));
  const sy = Math.max(0, Math.floor(y - r));
  const sw = Math.min(ctx.canvas.width - sx, size);
  const sh = Math.min(ctx.canvas.height - sy, size);
  if (sw <= 1 || sh <= 1) return;

  const temp = document.createElement('canvas');
  temp.width = sw;
  temp.height = sh;
  const tctx = temp.getContext('2d');
  tctx.filter = `blur(${Math.max(1, Math.min(6, r * 0.2))}px)`;
  tctx.drawImage(ctx.canvas, sx, sy, sw, sh, 0, 0, sw, sh);

  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.clip();
  ctx.globalAlpha = Math.min(0.65, opacity * 0.6);
  ctx.drawImage(temp, sx, sy);
  ctx.restore();
}

/**
 * Render live brush stroke preview inside the Brush Control sidebar.
 * @param {HTMLCanvasElement} canvas
 * @param {{brushId: string, size: number, opacity: number, stabilizer: number, color: string}} opts
 */
export function renderBrushPreview(canvas, opts) {
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const pts = [];
  const count = 24;
  for (let i = 0; i <= count; i++) {
    const t = i / count;
    pts.push({
      x: 18 + t * (canvas.width - 36),
      y: canvas.height / 2 + Math.sin(t * Math.PI * 2) * 7,
      pressure: 0.25 + Math.sin(t * Math.PI) * 0.65,
    });
  }

  const previewSize = Math.min(opts.size, 22);
  const previewColor = opts.brushId === 'eraser' ? '#888888' : (opts.brushId === 'blur' ? '#666666' : opts.color);

  if (opts.brushId === 'pen' || opts.brushId === 'hardEdge' || opts.brushId === 'eraser') {
    renderFreehandStroke(ctx, pts, {
      ...opts,
      brushId: 'pen',
      size: previewSize,
      color: previewColor,
    });
    if (opts.brushId === 'hardEdge' || (opts.brushId === 'eraser' && opts.eraserHardEdge)) {
      aliasStroke(canvas, opts.hardEdgeThreshold ?? 128);
    }
  } else if (opts.brushId === 'blur') {
    ctx.save();
    ctx.filter = 'blur(2.5px)';
    ctx.strokeStyle = previewColor;
    ctx.lineWidth = previewSize * 0.6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    ctx.stroke();
    ctx.restore();
  } else {
    for (let i = 1; i < pts.length; i++) {
      const t0 = (i - 1) / (pts.length - 1);
      const t1 = i / (pts.length - 1);
      stampSegment(ctx, pts[i - 1], pts[i], {
        ...opts,
        size: previewSize,
        color: previewColor,
        taperStart: opts.taper ? Math.max(0.12, Math.sin(t0 * Math.PI)) : 1,
        taperEnd: opts.taper ? Math.max(0.12, Math.sin(t1 * Math.PI)) : 1,
      });
    }
  }
}
