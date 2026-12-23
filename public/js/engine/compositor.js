// Compositor Render Engine & Animation Presets (100% offline Vanilla Canvas 2D)

export const DEFAULT_COMPOSITOR_CONFIG = {
  enabled: false,
  preset: 'none',
  bloomIntensity: 0,
  bloomRadius: 14,
  brightness: 100,
  contrast: 100,
  saturation: 100,
  temperature: 0,
  chromatic: 0,
  grain: 0,
  grainAnimated: true,
  vignette: 0,
  softFocus: 0,
};

export const COMPOSITOR_PRESETS = {
  none: {
    id: 'none',
    icon: 'fa-solid fa-ban',
    labelKey: 'presetNone',
    values: {
      enabled: false,
      bloomIntensity: 0,
      bloomRadius: 14,
      brightness: 100,
      contrast: 100,
      saturation: 100,
      temperature: 0,
      chromatic: 0,
      grain: 0,
      grainAnimated: true,
      vignette: 0,
      softFocus: 0,
    },
  },
  retro90s: {
    id: 'retro90s',
    icon: 'fa-solid fa-tv',
    labelKey: 'presetRetro90s',
    values: {
      enabled: true,
      bloomIntensity: 38,
      bloomRadius: 16,
      brightness: 101,
      contrast: 108,
      saturation: 92,
      temperature: 14,
      chromatic: 2,
      grain: 18,
      grainAnimated: true,
      vignette: 24,
      softFocus: 1.2,
    },
  },
  modernGlow: {
    id: 'modernGlow',
    icon: 'fa-solid fa-wand-magic-sparkles',
    labelKey: 'presetModernGlow',
    values: {
      enabled: true,
      bloomIntensity: 62,
      bloomRadius: 22,
      brightness: 104,
      contrast: 112,
      saturation: 118,
      temperature: 6,
      chromatic: 1,
      grain: 6,
      grainAnimated: true,
      vignette: 18,
      softFocus: 0.6,
    },
  },
  paperSketch: {
    id: 'paperSketch',
    icon: 'fa-regular fa-note-sticky',
    labelKey: 'presetPaperSketch',
    values: {
      enabled: true,
      bloomIntensity: 0,
      bloomRadius: 10,
      brightness: 102,
      contrast: 116,
      saturation: 74,
      temperature: 10,
      chromatic: 0,
      grain: 26,
      grainAnimated: false,
      vignette: 22,
      softFocus: 0,
    },
  },
  cinematic: {
    id: 'cinematic',
    icon: 'fa-solid fa-film',
    labelKey: 'presetCinematic',
    values: {
      enabled: true,
      bloomIntensity: 32,
      bloomRadius: 18,
      brightness: 96,
      contrast: 124,
      saturation: 108,
      temperature: -8,
      chromatic: 2,
      grain: 14,
      grainAnimated: true,
      vignette: 46,
      softFocus: 0.8,
    },
  },
  noir: {
    id: 'noir',
    icon: 'fa-solid fa-circle-half-stroke',
    labelKey: 'presetNoir',
    values: {
      enabled: true,
      bloomIntensity: 14,
      bloomRadius: 12,
      brightness: 104,
      contrast: 138,
      saturation: 0,
      temperature: 0,
      chromatic: 0,
      grain: 22,
      grainAnimated: true,
      vignette: 36,
      softFocus: 0,
    },
  },
};

// Reusable offscreen scratch canvases to avoid GC churn during playback/export
const workCanvas = document.createElement('canvas');
const bloomCanvas = document.createElement('canvas');
const grainTile = document.createElement('canvas');
grainTile.width = 160;
grainTile.height = 160;
let lastGrainSeed = -1;

/**
 * Generate a fast procedural film-grain / paper-texture tile for the given seed.
 * @param {number} seed
 */
function ensureGrainTile(seed) {
  if (seed === lastGrainSeed) return;
  lastGrainSeed = seed;
  const gctx = grainTile.getContext('2d');
  const img = gctx.createImageData(grainTile.width, grainTile.height);
  const d = img.data;
  let s = (seed * 2654435761 + 1013904223) >>> 0;
  for (let i = 0; i < d.length; i += 4) {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    const v = (s >>> 24) & 255;
    d[i] = v;
    d[i + 1] = v;
    d[i + 2] = v;
    d[i + 3] = 255;
  }
  gctx.putImageData(img, 0, 0);
}

/**
 * Apply non-destructive animation compositor post-processing from sourceCanvas onto targetCtx.
 * @param {HTMLCanvasElement} sourceCanvas
 * @param {CanvasRenderingContext2D} targetCtx
 * @param {object} config
 * @param {number} frameSeed
 */
export function applyCompositorToCanvas(sourceCanvas, targetCtx, config, frameSeed = 0) {
  const w = sourceCanvas.width;
  const h = sourceCanvas.height;

  if (!config || !config.enabled) {
    targetCtx.drawImage(sourceCanvas, 0, 0, w, h);
    return;
  }

  if (workCanvas.width !== w || workCanvas.height !== h) {
    workCanvas.width = w;
    workCanvas.height = h;
  }
  const wctx = workCanvas.getContext('2d');
  wctx.clearRect(0, 0, w, h);

  // 1. Base Color Grading (Brightness, Contrast, Saturation)
  wctx.save();
  const bright = config.brightness ?? 100;
  const contr = config.contrast ?? 100;
  const sat = config.saturation ?? 100;
  wctx.filter = `brightness(${bright}%) contrast(${contr}%) saturate(${sat}%)`;
  wctx.drawImage(sourceCanvas, 0, 0);
  wctx.restore();

  // 2. Soft Focus / Diffusion
  if (config.softFocus > 0.1) {
    wctx.save();
    wctx.globalAlpha = Math.min(0.45, config.softFocus * 0.08);
    wctx.filter = `blur(${config.softFocus * 1.4}px)`;
    wctx.drawImage(workCanvas, 0, 0);
    wctx.restore();
  }

  // 3. Anime Bloom / Glow (downscaled blur pass for fast 60fps preview)
  if (config.bloomIntensity > 0) {
    const bw = Math.max(64, Math.round(w * 0.35));
    const bh = Math.max(64, Math.round(h * 0.35));
    if (bloomCanvas.width !== bw || bloomCanvas.height !== bh) {
      bloomCanvas.width = bw;
      bloomCanvas.height = bh;
    }
    const bctx = bloomCanvas.getContext('2d');
    bctx.clearRect(0, 0, bw, bh);
    bctx.save();
    bctx.filter = `brightness(115%) contrast(125%) blur(${Math.max(2, (config.bloomRadius || 14) * 0.45)}px)`;
    bctx.drawImage(workCanvas, 0, 0, bw, bh);
    bctx.restore();

    wctx.save();
    wctx.globalCompositeOperation = 'screen';
    wctx.globalAlpha = Math.min(0.85, config.bloomIntensity / 100);
    wctx.drawImage(bloomCanvas, 0, 0, w, h);
    wctx.restore();
  }

  // 4. Color Temperature (Warm / Cool wash)
  if (config.temperature && Math.abs(config.temperature) > 0) {
    wctx.save();
    wctx.globalCompositeOperation = 'soft-light';
    wctx.globalAlpha = Math.min(0.45, Math.abs(config.temperature) / 100);
    wctx.fillStyle = config.temperature > 0 ? '#ff9d3b' : '#4da6ff';
    wctx.fillRect(0, 0, w, h);
    wctx.restore();
  }

  // 5. Chromatic Aberration (subtle RGB horizontal edge shift)
  if (config.chromatic > 0) {
    const shift = Math.max(1, Math.round(config.chromatic));
    const imgData = wctx.getImageData(0, 0, w, h);
    const src = imgData.data;
    const copy = new Uint8ClampedArray(src);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const idx = (row + x) * 4;
        const rx = Math.min(w - 1, x + shift);
        const bx = Math.max(0, x - shift);
        src[idx] = copy[(row + rx) * 4];
        src[idx + 2] = copy[(row + bx) * 4 + 2];
      }
    }
    wctx.putImageData(imgData, 0, 0);
  }

  // 6. Film Grain / Paper Texture
  if (config.grain > 0) {
    const seed = config.grainAnimated ? frameSeed : 0;
    ensureGrainTile(seed);
    wctx.save();
    wctx.globalCompositeOperation = 'overlay';
    wctx.globalAlpha = Math.min(0.45, (config.grain / 100) * 0.55);
    const pattern = wctx.createPattern(grainTile, 'repeat');
    if (pattern) {
      wctx.fillStyle = pattern;
      wctx.fillRect(0, 0, w, h);
    }
    wctx.restore();
  }

  // 7. Vignette
  if (config.vignette > 0) {
    const cx = w / 2;
    const cy = h / 2;
    const outerR = Math.hypot(cx, cy);
    const innerR = outerR * (0.62 - (config.vignette / 100) * 0.22);
    const grad = wctx.createRadialGradient(cx, cy, Math.max(10, innerR), cx, cy, outerR);
    grad.addColorStop(0, 'rgba(0, 0, 0, 0)');
    grad.addColorStop(1, `rgba(0, 0, 0, ${Math.min(0.82, (config.vignette / 100) * 0.85)})`);
    wctx.save();
    wctx.fillStyle = grad;
    wctx.fillRect(0, 0, w, h);
    wctx.restore();
  }

  targetCtx.drawImage(workCanvas, 0, 0);
}
