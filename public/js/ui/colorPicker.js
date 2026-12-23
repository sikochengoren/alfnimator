// HSV Ring + SV Square Color Picker & Palette Panel (matching reference UI)
import { t } from '../i18n.js';

/**
 * Convert HSV (h: 0-360, s: 0-1, v: 0-1) to RGB (0-255).
 * @param {number} h
 * @param {number} s
 * @param {number} v
 * @return {{r: number, g: number, b: number}}
 */
export function hsvToRgb(h, s, v) {
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  let r1 = 0, g1 = 0, b1 = 0;
  if (h < 60) [r1, g1, b1] = [c, x, 0];
  else if (h < 120) [r1, g1, b1] = [x, c, 0];
  else if (h < 180) [r1, g1, b1] = [0, c, x];
  else if (h < 240) [r1, g1, b1] = [0, x, c];
  else if (h < 300) [r1, g1, b1] = [x, 0, c];
  else [r1, g1, b1] = [c, 0, x];
  return {
    r: Math.round((r1 + m) * 255),
    g: Math.round((g1 + m) * 255),
    b: Math.round((b1 + m) * 255),
  };
}

/**
 * Convert RGB (0-255) to HSV (h: 0-360, s: 0-1, v: 0-1).
 * @param {number} r
 * @param {number} g
 * @param {number} b
 * @return {{h: number, s: number, v: number}}
 */
export function rgbToHsv(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === rn) h = 60 * (((gn - bn) / d) % 6);
    else if (max === gn) h = 60 * ((bn - rn) / d + 2);
    else h = 60 * ((rn - gn) / d + 4);
  }
  if (h < 0) h += 360;
  const s = max === 0 ? 0 : d / max;
  return { h, s, v: max };
}

/**
 * Convert RGB to lowercase #rrggbb hex string.
 * @param {number} r
 * @param {number} g
 * @param {number} b
 * @return {string}
 */
export function rgbToHex(r, g, b) {
  const toHex = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/**
 * Parse #rrggbb hex string into RGB object.
 * @param {string} hex
 * @return {{r: number, g: number, b: number}|null}
 */
export function hexToRgb(hex) {
  const match = String(hex).trim().match(/^#?([0-9a-f]{6})$/i);
  if (!match) return null;
  const num = parseInt(match[1], 16);
  return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
}

export class ColorPickerUI {
  /**
   * @param {{onColorChange: Function, onTransparentSelect: Function}} callbacks
   */
  constructor({ onColorChange, onTransparentSelect }) {
    this.onColorChange = onColorChange;
    this.onTransparentSelect = onTransparentSelect;

    this.canvas = document.getElementById('colorWheelCanvas');
    this.ctx = this.canvas.getContext('2d');
    this.swatchFg = document.getElementById('swatchFg');
    this.swatchBg = document.getElementById('swatchBg');
    this.swatchTransparent = document.getElementById('swatchTransparent');
    this.inputR = document.getElementById('inputR');
    this.inputG = document.getElementById('inputG');
    this.inputB = document.getElementById('inputB');
    this.inputHex = document.getElementById('inputHex');
    this.paletteGrid = document.getElementById('paletteGrid');
    this.addPaletteBtn = document.getElementById('addPaletteColorBtn');

    this.size = 146;
    this.cx = this.size / 2;
    this.cy = this.size / 2;
    this.outerR = 70;
    this.innerR = 54;
    this.sqHalf = Math.floor((this.innerR - 4) / Math.SQRT2);
    this.sqX = this.cx - this.sqHalf;
    this.sqY = this.cy - this.sqHalf;
    this.sqSize = this.sqHalf * 2;

    this.h = 0;
    this.s = 0;
    this.v = 0;
    this.fgHex = '#000000';
    this.bgHex = '#ffffff';
    this.isTransparent = false;
    this.dragMode = null;

    this.ringCache = this.buildRingCache();
    this.palette = [];

    this.bindEvents();
    this.setColorHex('#000000', false);
  }

  /**
   * Pre-render the static circular Hue ring onto an offscreen canvas.
   * @return {HTMLCanvasElement}
   */
  buildRingCache() {
    const off = document.createElement('canvas');
    off.width = this.size;
    off.height = this.size;
    const ctx = off.getContext('2d');
    const img = ctx.createImageData(this.size, this.size);
    const data = img.data;

    for (let y = 0; y < this.size; y++) {
      for (let x = 0; x < this.size; x++) {
        const dx = x - this.cx;
        const dy = y - this.cy;
        const dist = Math.hypot(dx, dy);
        if (dist >= this.innerR - 1 && dist <= this.outerR + 1) {
          let angle = (Math.atan2(dy, dx) * 180) / Math.PI;
          if (angle < 0) angle += 360;
          const rgb = hsvToRgb(angle, 1, 1);
          const idx = (y * this.size + x) * 4;
          let alpha = 255;
          if (dist < this.innerR) alpha = Math.max(0, Math.round((1 - (this.innerR - dist)) * 255));
          else if (dist > this.outerR) alpha = Math.max(0, Math.round((1 - (dist - this.outerR)) * 255));
          data[idx] = rgb.r;
          data[idx + 1] = rgb.g;
          data[idx + 2] = rgb.b;
          data[idx + 3] = alpha;
        }
      }
    }
    ctx.putImageData(img, 0, 0);
    return off;
  }

  /**
   * Render the Hue ring, SV square, and indicator handles.
   */
  renderWheel() {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.size, this.size);
    ctx.drawImage(this.ringCache, 0, 0);

    // Draw SV square
    const hueRgb = hsvToRgb(this.h, 1, 1);
    ctx.fillStyle = `rgb(${hueRgb.r},${hueRgb.g},${hueRgb.b})`;
    ctx.fillRect(this.sqX, this.sqY, this.sqSize, this.sqSize);

    const whiteGrad = ctx.createLinearGradient(this.sqX, 0, this.sqX + this.sqSize, 0);
    whiteGrad.addColorStop(0, 'rgba(255,255,255,1)');
    whiteGrad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = whiteGrad;
    ctx.fillRect(this.sqX, this.sqY, this.sqSize, this.sqSize);

    const blackGrad = ctx.createLinearGradient(0, this.sqY, 0, this.sqY + this.sqSize);
    blackGrad.addColorStop(0, 'rgba(0,0,0,0)');
    blackGrad.addColorStop(1, 'rgba(0,0,0,1)');
    ctx.fillStyle = blackGrad;
    ctx.fillRect(this.sqX, this.sqY, this.sqSize, this.sqSize);

    // Hue handle
    const rad = (this.h * Math.PI) / 180;
    const midR = (this.innerR + this.outerR) / 2;
    const hx = this.cx + Math.cos(rad) * midR;
    const hy = this.cy + Math.sin(rad) * midR;
    ctx.beginPath();
    ctx.arc(hx, hy, 5.5, 0, Math.PI * 2);
    ctx.fillStyle = `rgb(${hueRgb.r},${hueRgb.g},${hueRgb.b})`;
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    ctx.lineWidth = 1;
    ctx.strokeStyle = '#111111';
    ctx.stroke();

    // SV handle
    const sx = this.sqX + this.s * this.sqSize;
    const sy = this.sqY + (1 - this.v) * this.sqSize;
    ctx.beginPath();
    ctx.arc(sx, sy, 5.5, 0, Math.PI * 2);
    ctx.fillStyle = this.fgHex;
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    ctx.lineWidth = 1;
    ctx.strokeStyle = '#111111';
    ctx.stroke();
  }

  /**
   * Bind mouse/pointer and input events for Color Picker and Palette.
   */
  bindEvents() {
    const getPos = (e) => {
      const rect = this.canvas.getBoundingClientRect();
      return {
        x: ((e.clientX - rect.left) / rect.width) * this.size,
        y: ((e.clientY - rect.top) / rect.height) * this.size,
      };
    };

    const handleDrag = (e) => {
      const { x, y } = getPos(e);
      if (this.dragMode === 'ring') {
        let angle = (Math.atan2(y - this.cy, x - this.cx) * 180) / Math.PI;
        if (angle < 0) angle += 360;
        this.h = angle;
        this.syncFromHsv(true);
      } else if (this.dragMode === 'sv') {
        this.s = Math.max(0, Math.min(1, (x - this.sqX) / this.sqSize));
        this.v = Math.max(0, Math.min(1, 1 - (y - this.sqY) / this.sqSize));
        this.syncFromHsv(true);
      }
    };

    this.canvas.addEventListener('pointerdown', (e) => {
      const { x, y } = getPos(e);
      const dist = Math.hypot(x - this.cx, y - this.cy);
      if (dist >= this.innerR - 2 && dist <= this.outerR + 4) {
        this.dragMode = 'ring';
      } else if (
        x >= this.sqX - 4 && x <= this.sqX + this.sqSize + 4 &&
        y >= this.sqY - 4 && y <= this.sqY + this.sqSize + 4
      ) {
        this.dragMode = 'sv';
      } else {
        return;
      }
      this.canvas.setPointerCapture(e.pointerId);
      handleDrag(e);
    });

    this.canvas.addEventListener('pointermove', (e) => {
      if (!this.dragMode) return;
      handleDrag(e);
    });

    this.canvas.addEventListener('pointerup', () => {
      this.dragMode = null;
    });

    // Swap FG/BG swatches
    const swapFgBg = () => {
      const tmp = this.fgHex;
      this.fgHex = this.bgHex;
      this.bgHex = tmp;
      this.swatchBg.style.backgroundColor = this.bgHex;
      this.setColorHex(this.fgHex, true);
    };
    this.swatchFg.addEventListener('click', swapFgBg);
    this.swatchBg.addEventListener('click', swapFgBg);

    // Transparent swatch toggles eraser mode
    this.swatchTransparent.addEventListener('click', () => {
      this.setTransparentMode(true);
      if (this.onTransparentSelect) this.onTransparentSelect();
    });

    // RGB inputs
    const onRgbInput = () => {
      const r = Math.max(0, Math.min(255, Number(this.inputR.value) || 0));
      const g = Math.max(0, Math.min(255, Number(this.inputG.value) || 0));
      const b = Math.max(0, Math.min(255, Number(this.inputB.value) || 0));
      this.setColorHex(rgbToHex(r, g, b), true);
    };
    this.inputR.addEventListener('change', onRgbInput);
    this.inputG.addEventListener('change', onRgbInput);
    this.inputB.addEventListener('change', onRgbInput);

    // Hex input
    this.inputHex.addEventListener('change', () => {
      const rgb = hexToRgb(this.inputHex.value);
      if (rgb) this.setColorHex(rgbToHex(rgb.r, rgb.g, rgb.b), true);
      else this.inputHex.value = this.fgHex;
    });

    // Add current color to palette
    this.addPaletteBtn.addEventListener('click', () => {
      if (!this.palette.includes(this.fgHex)) {
        this.palette.push(this.fgHex);
        this.renderPalette();
        if (this.onPaletteChange) this.onPaletteChange([...this.palette]);
      }
    });
  }

  /**
   * Synchronize RGB/Hex UI and emit change from current HSV.
   * @param {boolean} emit
   */
  syncFromHsv(emit) {
    const rgb = hsvToRgb(this.h, this.s, this.v);
    this.fgHex = rgbToHex(rgb.r, rgb.g, rgb.b);
    this.isTransparent = false;
    this.swatchTransparent.classList.remove('active');
    this.swatchFg.style.backgroundColor = this.fgHex;
    this.swatchBg.style.backgroundColor = this.bgHex;
    this.inputR.value = rgb.r;
    this.inputG.value = rgb.g;
    this.inputB.value = rgb.b;
    this.inputHex.value = this.fgHex;
    this.renderWheel();
    this.renderPalette();
    if (emit && this.onColorChange) this.onColorChange(this.fgHex);
  }

  /**
   * Set active foreground color from hex string.
   * @param {string} hex
   * @param {boolean} emit
   */
  setColorHex(hex, emit = true) {
    const rgb = hexToRgb(hex);
    if (!rgb) return;
    const hsv = rgbToHsv(rgb.r, rgb.g, rgb.b);
    this.h = hsv.s === 0 ? this.h : hsv.h;
    this.s = hsv.s;
    this.v = hsv.v;
    this.fgHex = rgbToHex(rgb.r, rgb.g, rgb.b);
    this.isTransparent = false;
    this.swatchTransparent.classList.remove('active');
    this.swatchFg.style.backgroundColor = this.fgHex;
    this.swatchBg.style.backgroundColor = this.bgHex;
    this.inputR.value = rgb.r;
    this.inputG.value = rgb.g;
    this.inputB.value = rgb.b;
    this.inputHex.value = this.fgHex;
    this.renderWheel();
    this.renderPalette();
    if (emit && this.onColorChange) this.onColorChange(this.fgHex);
  }

  /**
   * Toggle visual state of the transparent swatch.
   * @param {boolean} active
   */
  setTransparentMode(active) {
    this.isTransparent = active;
    this.swatchTransparent.classList.toggle('active', active);
  }

  /**
   * Set and render palette swatches.
   * @param {Array<string>} colors
   * @param {Function} onPaletteChange
   */
  setPalette(colors, onPaletteChange) {
    this.palette = [...colors];
    this.onPaletteChange = onPaletteChange;
    this.renderPalette();
  }

  /**
   * Render palette swatch grid (right-click removes a swatch).
   */
  renderPalette() {
    this.paletteGrid.innerHTML = '';
    this.palette.forEach((hex, idx) => {
      const btn = document.createElement('div');
      btn.className = 'palette-swatch';
      if (!this.isTransparent && hex.toLowerCase() === this.fgHex.toLowerCase()) {
        btn.classList.add('active');
      }
      btn.style.backgroundColor = hex;
      btn.title = t('paletteSwatchTooltip', { hex });
      btn.addEventListener('click', () => this.setColorHex(hex, true));
      btn.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        if (this.palette.length <= 2) return;
        this.palette.splice(idx, 1);
        this.renderPalette();
        if (this.onPaletteChange) this.onPaletteChange([...this.palette]);
      });
      this.paletteGrid.appendChild(btn);
    });
  }
}

let activeColorPopover = null;

/**
 * Open a custom PaperStyle Color Picker popover anchored near anchorEl (zero native <input type="color">).
 * @param {HTMLElement} anchorEl
 * @param {string} initialHex
 * @param {Function} onChange
 */
export function openColorPickerPopover(anchorEl, initialHex, onChange) {
  if (activeColorPopover) {
    activeColorPopover.cleanup();
    activeColorPopover = null;
  }

  const rgb0 = hexToRgb(initialHex) || { r: 17, g: 17, b: 17 };
  const hsv = rgbToHsv(rgb0.r, rgb0.g, rgb0.b);
  let h = hsv.h;
  let s = hsv.s;
  let v = hsv.v;
  let currentHex = rgbToHex(rgb0.r, rgb0.g, rgb0.b);

  const pop = document.createElement('div');
  pop.className = 'paper-popover';
  pop.style.width = '226px';
  pop.style.display = 'flex';
  pop.style.flexDirection = 'column';
  pop.style.gap = '8px';

  const rect = anchorEl.getBoundingClientRect();
  const left = Math.max(10, Math.min(window.innerWidth - 236, rect.right - 226));
  const top = rect.bottom + 240 > window.innerHeight ? Math.max(10, rect.top - 245) : rect.bottom + 6;
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;

  // SV Square Canvas
  const svCanvas = document.createElement('canvas');
  svCanvas.width = 200;
  svCanvas.height = 128;
  svCanvas.style.width = '100%';
  svCanvas.style.height = '128px';
  svCanvas.style.border = '1.5px solid var(--border-ink)';
  svCanvas.style.borderRadius = '3px';
  svCanvas.style.cursor = 'crosshair';
  const svCtx = svCanvas.getContext('2d');

  // Hue Bar Canvas
  const hueCanvas = document.createElement('canvas');
  hueCanvas.width = 200;
  hueCanvas.height = 16;
  hueCanvas.style.width = '100%';
  hueCanvas.style.height = '16px';
  hueCanvas.style.border = '1.5px solid var(--border-ink)';
  hueCanvas.style.borderRadius = '3px';
  hueCanvas.style.cursor = 'ew-resize';
  const hueCtx = hueCanvas.getContext('2d');

  // Quick Swatches
  const swatchesRow = document.createElement('div');
  swatchesRow.style.display = 'grid';
  swatchesRow.style.gridTemplateColumns = 'repeat(10, 1fr)';
  swatchesRow.style.gap = '3px';
  const quickColors = ['#000000', '#ffffff', '#ef4444', '#f97316', '#eab308', '#22c55e', '#06b6d4', '#3b82f6', '#8b5cf6', '#ec4899'];

  const hexLabel = document.createElement('div');
  hexLabel.style.fontFamily = 'var(--font-mono)';
  hexLabel.style.fontSize = '11px';
  hexLabel.style.display = 'flex';
  hexLabel.style.justifyContent = 'space-between';
  hexLabel.style.alignItems = 'center';

  const drawHue = () => {
    const grad = hueCtx.createLinearGradient(0, 0, hueCanvas.width, 0);
    for (let i = 0; i <= 6; i++) {
      const c = hsvToRgb(i * 60, 1, 1);
      grad.addColorStop(i / 6, `rgb(${c.r},${c.g},${c.b})`);
    }
    hueCtx.fillStyle = grad;
    hueCtx.fillRect(0, 0, hueCanvas.width, hueCanvas.height);

    const hx = (h / 360) * hueCanvas.width;
    hueCtx.strokeStyle = '#ffffff';
    hueCtx.lineWidth = 3;
    hueCtx.strokeRect(hx - 2, 0, 4, hueCanvas.height);
    hueCtx.strokeStyle = '#111111';
    hueCtx.lineWidth = 1.2;
    hueCtx.strokeRect(hx - 2, 0, 4, hueCanvas.height);
  };

  const drawSv = () => {
    const base = hsvToRgb(h, 1, 1);
    svCtx.fillStyle = `rgb(${base.r},${base.g},${base.b})`;
    svCtx.fillRect(0, 0, svCanvas.width, svCanvas.height);

    const wGrad = svCtx.createLinearGradient(0, 0, svCanvas.width, 0);
    wGrad.addColorStop(0, 'rgba(255,255,255,1)');
    wGrad.addColorStop(1, 'rgba(255,255,255,0)');
    svCtx.fillStyle = wGrad;
    svCtx.fillRect(0, 0, svCanvas.width, svCanvas.height);

    const bGrad = svCtx.createLinearGradient(0, 0, 0, svCanvas.height);
    bGrad.addColorStop(0, 'rgba(0,0,0,0)');
    bGrad.addColorStop(1, 'rgba(0,0,0,1)');
    svCtx.fillStyle = bGrad;
    svCtx.fillRect(0, 0, svCanvas.width, svCanvas.height);

    const sx = s * svCanvas.width;
    const sy = (1 - v) * svCanvas.height;
    svCtx.beginPath();
    svCtx.arc(sx, sy, 5, 0, Math.PI * 2);
    svCtx.fillStyle = currentHex;
    svCtx.fill();
    svCtx.lineWidth = 2;
    svCtx.strokeStyle = '#ffffff';
    svCtx.stroke();
    svCtx.lineWidth = 1;
    svCtx.strokeStyle = '#111111';
    svCtx.stroke();
  };

  const emitColor = () => {
    const rgb = hsvToRgb(h, s, v);
    currentHex = rgbToHex(rgb.r, rgb.g, rgb.b);
    drawHue();
    drawSv();
    hexLabel.innerHTML = `<span style="display:inline-flex;align-items:center;gap:6px;"><span style="width:14px;height:14px;border:1.5px solid var(--border-ink);background:${currentHex};display:inline-block;"></span>${currentHex}</span><span>RGB(${rgb.r},${rgb.g},${rgb.b})</span>`;
    onChange?.(currentHex);
  };

  // Drag SV Square
  let dragSv = false;
  const pickSv = (e) => {
    const r = svCanvas.getBoundingClientRect();
    s = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    v = Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / r.height));
    emitColor();
  };
  svCanvas.addEventListener('pointerdown', (e) => { dragSv = true; svCanvas.setPointerCapture(e.pointerId); pickSv(e); });
  svCanvas.addEventListener('pointermove', (e) => { if (dragSv) pickSv(e); });
  svCanvas.addEventListener('pointerup', () => { dragSv = false; });

  // Drag Hue Bar
  let dragHue = false;
  const pickHue = (e) => {
    const r = hueCanvas.getBoundingClientRect();
    h = Math.max(0, Math.min(359.9, ((e.clientX - r.left) / r.width) * 360));
    emitColor();
  };
  hueCanvas.addEventListener('pointerdown', (e) => { dragHue = true; hueCanvas.setPointerCapture(e.pointerId); pickHue(e); });
  hueCanvas.addEventListener('pointermove', (e) => { if (dragHue) pickHue(e); });
  hueCanvas.addEventListener('pointerup', () => { dragHue = false; });

  for (const hex of quickColors) {
    const sw = document.createElement('button');
    sw.type = 'button';
    sw.className = 'palette-swatch';
    sw.style.backgroundColor = hex;
    sw.title = hex;
    sw.addEventListener('click', () => {
      const c = hexToRgb(hex);
      const nh = rgbToHsv(c.r, c.g, c.b);
      h = nh.s === 0 ? h : nh.h;
      s = nh.s;
      v = nh.v;
      emitColor();
    });
    swatchesRow.appendChild(sw);
  }

  pop.addEventListener('click', (e) => e.stopPropagation());
  pop.append(svCanvas, hueCanvas, swatchesRow, hexLabel);
  document.body.appendChild(pop);
  emitColor();

  const onOutside = () => {
    if (activeColorPopover) {
      activeColorPopover.cleanup();
      activeColorPopover = null;
    }
  };
  setTimeout(() => document.addEventListener('click', onOutside), 0);

  activeColorPopover = {
    cleanup() {
      pop.remove();
      document.removeEventListener('click', onOutside);
    },
  };
}
