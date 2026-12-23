// Canvas Engine: Viewport Pan/Zoom/Flip-Window, Onion Skin Compositing, Drawing & Tool Interactions
import { renderFreehandStroke, stampSegment, aliasStroke, BRUSH_PRESETS } from './brushes.js';
import {
  floodFillCanvas,
  pickColorAt,
  buildLassoPath,
  copyRegionFromCanvas,
  extractLassoTransformRegion,
} from './tools.js';
import { cloneCanvas, createLayerCanvas, getCrispContext, resizeCanvas } from './projectModel.js';

const ROPE_EMA = 1.0; // Direct rope position (no extra EMA pass)
const STROKE_STEP_PX = 3; // Fixed spatial resampling step in canvas px

export class CanvasEngine {
  /**
   * @param {object} callbacks
   */
  constructor(callbacks) {
    this.callbacks = callbacks;

    this.viewport = document.getElementById('canvasViewport');
    this.stage = document.getElementById('canvasStage');
    this.paperFrame = document.getElementById('canvasPaperFrame');
    this.displayCanvas = document.getElementById('displayCanvas');
    this.overlayCanvas = document.getElementById('overlayCanvas');
    this.displayCtx = getCrispContext(this.displayCanvas, { desynchronized: true });
    this.overlayCtx = getCrispContext(this.overlayCanvas, { desynchronized: true });

    this.hudZoom = document.getElementById('hudZoom');
    this.hudCanvasSize = document.getElementById('hudCanvasSize');
    this.hudFlipBadge = document.getElementById('hudFlipBadge');
    this.brushCursorEl = document.getElementById('brushCursor');
    this.isPointerInViewport = false;
    this.lastPointerViewportPos = { x: 0, y: 0 };

    this.project = null;
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
    this.isFlipped = false; // Flip Window only (does NOT modify canvas pixels)

    this.activeTool = 'brush'; // brush, eraser, lasso, move, bucket, eyedropper, hand
    this.activeBrush = 'pen';
    this.lastDrawBrush = 'pen';
    this.color = '#000000';
    this.brushSettings = this.loadBrushSettings();
    const hardEdgePrefs = this.loadHardEdgePrefs();
    this.hardEdgeThreshold = hardEdgePrefs.threshold;
    this.eraserHardEdge = hardEdgePrefs.eraserHardEdge;
    this.bucketSettings = {
      expand: 2,
      tolerance: 32,
      opacity: 1,
      refAllLayers: true,
    };
    this.eyedropperSampleAll = true;

    this.isSpacePanning = false;
    this.isDrawing = false;
    this.isPanning = false;
    this.panStart = null;

    this.strokePoints = [];
    this._resampleAccum = 0;
    this._lastStabilizedPoint = null;
    this._ropeX = 0;
    this._ropeY = 0;
    this._strokeDist = 0;
    this.strokeCanvas = null;
    this.preStrokeSnapshot = null;

    this.lassoPoints = null;
    this.isLassoDrawing = false;
    this.lassoTransform = null; // { cropCanvas, baseCanvas, cx, cy, width, height, scaleX, scaleY, rotation, snapshot }
    this.transformDrag = null; // { mode, startPt, origCx, origCy, origScaleX, origScaleY, origRotation, startAngle, startDist }
    this.moveDragStart = null;
    this.moveBackupCanvas = null;
    this.clipboardCanvas = null;
    this.isPlaying = false;

    this.onionScratch = document.createElement('canvas');
    this.onionCache = document.createElement('canvas');
    this.rawStrokeBuffer = document.createElement('canvas');
    this._onionCacheKey = null;
    this._renderQueued = false;
    this.bindEvents();
  }

  /**
   * Invalidate cached onion skin composite so it rebuilds on next render.
   */
  invalidateOnionCache() {
    this._onionCacheKey = null;
  }

  /**
   * Schedule at most one full canvas composite per animation frame.
   */
  scheduleRender() {
    if (this._renderQueued) return;
    this._renderQueued = true;
    requestAnimationFrame(() => {
      this._renderQueued = false;
      this.render();
    });
  }

  /**
   * Load per-brush settings from localStorage or defaults, migrating 3-slider fields back to single `stabilizer`.
   * @return {Record<string, {size: number, opacity: number, stabilizer: number, taper: boolean}>}
   */
  loadBrushSettings() {
    let saved = {};
    try {
      saved = JSON.parse(localStorage.getItem('alf_brush_settings') || '{}');
    } catch {
      saved = {};
    }
    let migrated = false;
    const settings = {};
    for (const [id, preset] of Object.entries(BRUSH_PRESETS)) {
      const s = saved[id] || {};
      let stabilizer;
      if (typeof s.stabilizer === 'number') {
        stabilizer = Math.max(0, Math.min(100, Math.round(s.stabilizer)));
      } else if (typeof s.ropeLength === 'number') {
        stabilizer = Math.max(0, Math.min(100, Math.round((s.ropeLength / 16) * 100)));
        migrated = true;
      } else {
        stabilizer = preset.defaultStabilizer;
      }
      if ('ropeLength' in s || 'ropeSmoothing' in s || 'stepPx' in s || 'strokeStepPx' in s) {
        migrated = true;
      }
      settings[id] = {
        size: typeof s.size === 'number' ? s.size : preset.defaultSize,
        opacity: typeof s.opacity === 'number' ? s.opacity : preset.defaultOpacity,
        stabilizer,
        taper: typeof s.taper === 'boolean' ? s.taper : Boolean(preset.defaultTaper),
      };
    }
    if (migrated) {
      try {
        localStorage.setItem('alf_brush_settings', JSON.stringify(settings));
      } catch {
        // Ignore storage quota errors
      }
    }
    return settings;
  }

  /**
   * Load Hard Edge brush threshold & eraser hard-edge toggle from localStorage.
   * @return {{threshold: number, eraserHardEdge: boolean}}
   */
  loadHardEdgePrefs() {
    try {
      const saved = JSON.parse(localStorage.getItem('alf_hard_edge_opts') || '{}');
      return {
        threshold: typeof saved.threshold === 'number' ? Math.max(60, Math.min(200, saved.threshold)) : 128,
        eraserHardEdge: Boolean(saved.eraserHardEdge),
      };
    } catch {
      return { threshold: 128, eraserHardEdge: false };
    }
  }

  /**
   * Persist Hard Edge preferences to localStorage.
   */
  saveHardEdgePrefs() {
    try {
      localStorage.setItem('alf_hard_edge_opts', JSON.stringify({
        threshold: this.hardEdgeThreshold,
        eraserHardEdge: this.eraserHardEdge,
      }));
    } catch {
      // Ignore storage quota errors
    }
  }

  /**
   * Check whether a canvas currently contains any non-transparent pixels.
   * @param {HTMLCanvasElement} canvas
   * @return {boolean}
   */
  canvasHasPixels(canvas) {
    const ctx = canvas.getContext('2d');
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] > 0) return true;
    }
    return false;
  }

  /**
   * Persist per-brush settings to localStorage.
   */
  saveBrushSettings() {
    try {
      localStorage.setItem('alf_brush_settings', JSON.stringify(this.brushSettings));
    } catch {
      // Ignore storage quota errors
    }
  }

  /**
   * Get effective active brush key ('eraser' when eraser tool is active).
   * @return {string}
   */
  getEffectiveBrushId() {
    return this.activeTool === 'eraser' ? 'eraser' : (this.activeBrush || 'pen');
  }

  /**
   * Get current active brush's settings object.
   * @return {{size: number, opacity: number, stabilizer: number}}
   */
  getActiveBrushConfig() {
    const id = this.getEffectiveBrushId();
    return this.brushSettings[id] || this.brushSettings.pen;
  }

  get brushSize() {
    return this.getActiveBrushConfig().size;
  }

  set brushSize(val) {
    this.getActiveBrushConfig().size = Math.max(1, Math.min(120, Number(val) || 1));
    this.saveBrushSettings();
  }

  get brushOpacity() {
    return this.getActiveBrushConfig().opacity;
  }

  set brushOpacity(val) {
    this.getActiveBrushConfig().opacity = Math.max(0.05, Math.min(1, Number(val) || 1));
    this.saveBrushSettings();
  }

  get brushStabilizer() {
    return this.getActiveBrushConfig().stabilizer ?? 35;
  }

  set brushStabilizer(val) {
    this.getActiveBrushConfig().stabilizer = Math.max(0, Math.min(100, Math.round(Number(val) || 0)));
    this.saveBrushSettings();
  }

  /**
   * Map single 0..100 stabilizer slider to rope length in pixels (0..16 px).
   * @return {number}
   */
  getRopeLengthPx() {
    return (this.brushStabilizer / 100) * 16;
  }

  /**
   * Advance the bounded rope (lazy-brush) head toward raw pointer (px, py).
   * When stabilizer === 0, bypasses the stabilizer completely and returns the raw pointer.
   * @param {number} px
   * @param {number} py
   * @return {{x: number, y: number}}
   */
  advanceRope(px, py) {
    const ropeLen = this.getRopeLengthPx();
    if (ropeLen <= 0) {
      this._ropeX = px;
      this._ropeY = py;
      return { x: px, y: py };
    }
    const dx = px - this._ropeX;
    const dy = py - this._ropeY;
    const d = Math.hypot(dx, dy);
    if (d > ropeLen) {
      this._ropeX += (dx * (d - ropeLen)) / d;
      this._ropeY += (dy * (d - ropeLen)) / d;
    }
    // ROPE_EMA = 1.0: rope position is used directly without an extra EMA pass
    return { x: this._ropeX * ROPE_EMA, y: this._ropeY * ROPE_EMA };
  }

  get brushTaper() {
    return Boolean(this.getActiveBrushConfig().taper);
  }

  set brushTaper(val) {
    this.getActiveBrushConfig().taper = Boolean(val);
    this.saveBrushSettings();
  }

  /**
   * Attach a ProjectModel and fit canvas into the viewport.
   * @param {import('./projectModel.js').ProjectModel} project
   */
  loadProject(project) {
    this.project = project;
    this.displayCtx = resizeCanvas(this.displayCanvas, project.width, project.height, { desynchronized: true });
    this.overlayCtx = resizeCanvas(this.overlayCanvas, project.width, project.height, { desynchronized: true });
    resizeCanvas(this.onionScratch, project.width, project.height);
    resizeCanvas(this.onionCache, project.width, project.height);
    resizeCanvas(this.rawStrokeBuffer, project.width, project.height, { willReadFrequently: true });
    this.invalidateOnionCache();

    this.paperFrame.style.width = `${project.width}px`;
    this.paperFrame.style.height = `${project.height}px`;
    this.hudCanvasSize.textContent = `${project.width}×${project.height}`;

    this.lassoPoints = null;
    this.isFlipped = false;
    this.hudFlipBadge.classList.add('hidden');
    this.fitToViewport();
    this.render();
  }

  /**
   * Center and fit canvas inside the viewport with comfortable padding.
   */
  fitToViewport() {
    if (!this.project) return;
    const vw = this.viewport.clientWidth || 800;
    const vh = this.viewport.clientHeight || 500;
    const scale = Math.min((vw - 64) / this.project.width, (vh - 64) / this.project.height, 1);
    this.zoom = Math.max(0.15, Number(scale.toFixed(2)));
    this.panX = (vw - this.project.width * this.zoom) / 2;
    this.panY = (vh - this.project.height * this.zoom) / 2;
    this.applyStageTransform();
  }

  /**
   * Toggle horizontal Flip Window (visual viewport mirror only).
   * @return {boolean}
   */
  toggleFlipWindow() {
    this.isFlipped = !this.isFlipped;
    this.hudFlipBadge.classList.toggle('hidden', !this.isFlipped);
    this.applyStageTransform();
    return this.isFlipped;
  }

  /**
   * Toggle nearest-neighbour pixel crispness when zoomed in (>= 100%) vs smooth downscaling (< 100%).
   */
  syncZoomSmoothing() {
    const crisp = this.zoom >= 1.0;
    if (this.displayCtx) {
      this.displayCtx.imageSmoothingEnabled = !crisp;
    }
    if (this.displayCanvas) {
      this.displayCanvas.style.imageRendering = crisp ? 'pixelated' : 'auto';
    }
  }

  /**
   * Apply CSS transform for pan, zoom, and optional horizontal Flip Window.
   */
  applyStageTransform() {
    if (!this.project) return;
    const w = this.project.width * this.zoom;
    if (this.isFlipped) {
      this.stage.style.transform = `translate(${this.panX + w}px, ${this.panY}px) scale(${-this.zoom}, ${this.zoom})`;
    } else {
      this.stage.style.transform = `translate(${this.panX}px, ${this.panY}px) scale(${this.zoom}, ${this.zoom})`;
    }
    this.hudZoom.textContent = `${Math.round(this.zoom * 100)}%`;
    this.syncZoomSmoothing();
    this.syncBrushCursor();
  }

  /**
   * Update circular brush cursor visibility, diameter (scaled by zoom), and position.
   */
  syncBrushCursor() {
    if (!this.brushCursorEl) return;
    const isBrushTool = (this.activeTool === 'brush' || this.activeTool === 'eraser')
      && !this.isSpacePanning
      && !this.isPanning
      && !this.isPlaying;

    this.viewport.classList.toggle('brush-cursor-active', isBrushTool);

    if (!isBrushTool || !this.isPointerInViewport) {
      this.brushCursorEl.classList.add('hidden');
      return;
    }

    const diameter = Math.max(4, this.brushSize * this.zoom);
    this.brushCursorEl.style.width = `${diameter}px`;
    this.brushCursorEl.style.height = `${diameter}px`;
    this.brushCursorEl.style.left = `${this.lastPointerViewportPos.x}px`;
    this.brushCursorEl.style.top = `${this.lastPointerViewportPos.y}px`;
    this.brushCursorEl.classList.remove('hidden');
  }

  /**
   * Convert client pointer coordinates into exact canvas pixel coordinates (flip-aware).
   * @param {PointerEvent} e
   * @return {{x: number, y: number}}
   */
  clientToCanvas(e) {
    const rect = this.viewport.getBoundingClientRect();
    const vx = e.clientX - rect.left;
    const vy = e.clientY - rect.top;
    let cx = (vx - this.panX) / this.zoom;
    const cy = (vy - this.panY) / this.zoom;
    if (this.isFlipped && this.project) {
      cx = this.project.width - cx;
    }
    return { x: cx, y: cy };
  }

  /**
   * Render onion skin frames + current frame layers + active stroke onto displayCanvas.
   */
  render() {
    if (!this.project) return;
    const ctx = this.displayCtx;
    const w = this.project.width;
    const h = this.project.height;

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);

    const screen = this.project.getCurrentScreen();
    const frame = this.project.getCurrentFrame();

    const evalPos = (
      this.isPlaying &&
      this.project.smoothKeyframes &&
      typeof this.project.playbackFrameFloat === 'number'
    )
      ? this.project.playbackFrameFloat
      : this.project.currentFrameIndex;

    // Draw pinned (global) layers from other frames in this screen first (with continuous Keyframe transform!)
    if (screen && frame) {
      const globals = this.project.getExternalGlobalLayers(screen, frame);
      for (const { layer } of globals) {
        if (!layer.visible || layer.opacity <= 0) continue;
        const tr = this.project.evaluateLayerTransform(layer, evalPos);
        ctx.save();
        ctx.globalAlpha = layer.opacity;
        ctx.globalCompositeOperation = layer.blendMode || 'source-over';
        this.project.drawTransformedLayer(ctx, layer.canvas, tr);
        ctx.restore();
      }
    }

    // Draw Onion Skin when enabled and not playing
    if (this.project.onionSkin.enabled && !this.isPlaying) {
      this.renderOnionSkin(ctx);
    }

    // Draw current frame layers (with Clipping Mask, continuous Keyframe Transform, active stroke, and Lasso Transform support)
    if (frame) {
      this.project.renderLayerStack(frame.layers, ctx, (layer, idx) => {
        if (this.isDrawing && this.strokeCanvas && idx === this.project.activeLayerIndex) {
          return this.strokeCanvas;
        }
        if (this.lassoTransform && idx === this.project.activeLayerIndex) {
          const temp = createLayerCanvas(w, h);
          const tctx = getCrispContext(temp);
          tctx.drawImage(this.lassoTransform.baseCanvas, 0, 0);
          this.drawTransformedCrop(tctx, this.lassoTransform);
          return temp;
        }
        return layer.canvas;
      }, evalPos);
    }

    this.renderOverlay();
  }

  /**
   * Render tinted previous (green) and next (red) onion skin frames using an offscreen cache.
   * @param {CanvasRenderingContext2D} targetCtx
   */
  renderOnionSkin(targetCtx) {
    const os = this.project.onionSkin;
    const cur = this.project.currentFrameIndex;
    const key = [
      this.project.id,
      this.project.currentScreenIndex,
      cur,
      this.project.frames.length,
      os.prevCount,
      os.nextCount,
      os.opacity,
      os.prevColor,
      os.nextColor,
    ].join('|');

    if (this._onionCacheKey !== key) {
      if (this.onionCache.width !== this.project.width || this.onionCache.height !== this.project.height) {
        resizeCanvas(this.onionCache, this.project.width, this.project.height);
      }
      if (this.onionScratch.width !== this.project.width || this.onionScratch.height !== this.project.height) {
        resizeCanvas(this.onionScratch, this.project.width, this.project.height);
      }
      const cctx = getCrispContext(this.onionCache);
      cctx.clearRect(0, 0, this.project.width, this.project.height);

      const drawTinted = (frameIdx, tintHex, alpha) => {
        if (frameIdx < 0 || frameIdx >= this.project.frames.length) return;
        const sctx = getCrispContext(this.onionScratch);
        sctx.clearRect(0, 0, this.project.width, this.project.height);
        // Exclude global/pinned background layers from onion skin tint so animation lines stay crisp
        this.project.renderFrameToContext(frameIdx, sctx, false, false);

        sctx.save();
        sctx.globalCompositeOperation = 'source-in';
        sctx.fillStyle = tintHex;
        sctx.fillRect(0, 0, this.project.width, this.project.height);
        sctx.restore();

        cctx.save();
        cctx.globalAlpha = alpha;
        cctx.drawImage(this.onionScratch, 0, 0);
        cctx.restore();
      };

      for (let i = 1; i <= os.prevCount; i++) {
        drawTinted(cur - i, os.prevColor, os.opacity / i);
      }
      for (let i = 1; i <= os.nextCount; i++) {
        drawTinted(cur + i, os.nextColor, os.opacity / i);
      }
      this._onionCacheKey = key;
    }

    targetCtx.drawImage(this.onionCache, 0, 0);
  }

  /**
   * Render Japanese Animation Paper Template (if enabled) and Lasso selection on overlayCanvas.
   */
  renderOverlay() {
    if (!this.project) return;
    const ctx = this.overlayCtx;
    ctx.clearRect(0, 0, this.project.width, this.project.height);

    if (this.project.showAnimTemplate) {
      this.project.renderAnimTemplate(ctx, this.project.getCurrentScreen(), this.project.currentFrameIndex);
    }

    if (this.lassoTransform) {
      this.renderTransformHandles(ctx, this.lassoTransform);
      return;
    }

    if (!this.lassoPoints || this.lassoPoints.length < 2) return;

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(this.lassoPoints[0].x, this.lassoPoints[0].y);
    for (let i = 1; i < this.lassoPoints.length; i++) {
      ctx.lineTo(this.lassoPoints[i].x, this.lassoPoints[i].y);
    }
    if (!this.isLassoDrawing) ctx.closePath();

    ctx.lineWidth = Math.max(1.5, 1.5 / this.zoom);
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    ctx.setLineDash([6 / this.zoom, 4 / this.zoom]);
    ctx.strokeStyle = '#111111';
    ctx.stroke();
    ctx.restore();
  }

  /**
   * Draw authentic Japanese Animation Paper (Douga/Genga) guide with pegbar holes,
   * outer/action-safe/center frames, Screen Title, and Current/Total Frame counter.
   * @param {CanvasRenderingContext2D} ctx
   */
  renderJapaneseAnimTemplate(ctx) {
    const w = this.project.width;
    const h = this.project.height;
    const scaleUnit = Math.max(1, Math.min(w, h) / 720);

    ctx.save();

    // 1. Top Pegbar Tap Holes (Left pill, Center circle, Right pill)
    const pegY = h * 0.055;
    const pillW = w * 0.058;
    const pillH = Math.max(8, h * 0.018);
    const pillR = pillH / 2;
    const circleR = Math.max(7, h * 0.017);

    const drawPillHole = (cx) => {
      const x = cx - pillW / 2;
      const y = pegY - pillH / 2;
      ctx.fillStyle = '#111111';
      ctx.beginPath();
      ctx.roundRect(x, y, pillW, pillH, pillR);
      ctx.fill();

      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = Math.max(1, scaleUnit * 0.9);
      ctx.beginPath();
      ctx.moveTo(x + 2, pegY);
      ctx.lineTo(x + pillW - 2, pegY);
      ctx.moveTo(cx, y + 1);
      ctx.lineTo(cx, y + pillH - 1);
      ctx.stroke();
    };

    drawPillHole(w * 0.16);
    drawPillHole(w * 0.84);

    // Center circular peg hole
    ctx.fillStyle = '#111111';
    ctx.beginPath();
    ctx.arc(w * 0.5, pegY, circleR, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = Math.max(1, scaleUnit * 0.9);
    ctx.beginPath();
    ctx.moveTo(w * 0.5 - circleR + 1, pegY);
    ctx.lineTo(w * 0.5 + circleR - 1, pegY);
    ctx.moveTo(w * 0.5, pegY - circleR + 1);
    ctx.lineTo(w * 0.5, pegY + circleR - 1);
    ctx.stroke();

    // 2. Outer Animation Frame Border
    const fx = w * 0.075;
    const fy = h * 0.21;
    const fw = w * 0.85;
    const fh = h * 0.675;

    ctx.strokeStyle = '#1d243b';
    ctx.lineWidth = Math.max(1.5, scaleUnit * 1.6);
    ctx.strokeRect(fx, fy, fw, fh);

    // 3. Four Midpoint Center Tick Marks
    const tickLen = Math.max(10, Math.min(w, h) * 0.024);
    ctx.strokeStyle = '#7a8094';
    ctx.lineWidth = Math.max(1, scaleUnit * 1.1);
    ctx.beginPath();
    // Top & Bottom center ticks
    ctx.moveTo(fx + fw / 2, fy);
    ctx.lineTo(fx + fw / 2, fy + tickLen);
    ctx.moveTo(fx + fw / 2, fy + fh);
    ctx.lineTo(fx + fw / 2, fy + fh - tickLen);
    // Left & Right center ticks
    ctx.moveTo(fx, fy + fh / 2);
    ctx.lineTo(fx + tickLen, fy + fh / 2);
    ctx.moveTo(fx + fw, fy + fh / 2);
    ctx.lineTo(fx + fw - tickLen, fy + fh / 2);
    ctx.stroke();

    // 4. Inner Dashed Action Safe Box + Vertical Side Guides
    const dashLen = Math.max(3, scaleUnit * 3.5);
    ctx.setLineDash([dashLen, dashLen * 1.3]);
    ctx.strokeStyle = '#474d61';
    ctx.lineWidth = Math.max(1, scaleUnit * 1.0);

    const safePadX = fw * 0.062;
    const safePadY = fh * 0.062;
    ctx.strokeRect(fx + safePadX, fy + safePadY, fw - safePadX * 2, fh - safePadY * 2);

    // Vertical left & right guide lines spanning full outer frame height
    const sideGuideX = fw * 0.125;
    ctx.beginPath();
    ctx.moveTo(fx + sideGuideX, fy);
    ctx.lineTo(fx + sideGuideX, fy + fh);
    ctx.moveTo(fx + fw - sideGuideX, fy);
    ctx.lineTo(fx + fw - sideGuideX, fy + fh);
    ctx.stroke();

    // 5. Center Title-Safe / Focus Dashed Box
    const centerW = fw * 0.50;
    const centerH = fh * 0.50;
    ctx.strokeRect(
      fx + (fw - centerW) / 2,
      fy + (fh - centerH) / 2,
      centerW,
      centerH
    );
    ctx.setLineDash([]);

    // 6. Screen Title & CurrentFrame / TotalFrame Header
    const screen = this.project.getCurrentScreen();
    const screenTitle = screen ? screen.title : 'Screen 1';
    const curFrameNum = this.project.currentFrameIndex + 1;
    const totalFrames = this.project.frames.length;
    const fontSize = Math.max(13, Math.round(scaleUnit * 17));
    const headerY = fy - Math.max(10, scaleUnit * 12);

    ctx.fillStyle = '#1d243b';
    ctx.font = `700 ${fontSize}px 'Futura Handwritten', 'Trebuchet MS', sans-serif`;
    ctx.textBaseline = 'bottom';
    ctx.textAlign = 'left';
    ctx.fillText(`${screenTitle}`, fx, headerY);

    ctx.font = `700 ${fontSize}px 'Consolas', 'Courier New', monospace`;
    ctx.textAlign = 'right';
    ctx.fillText(`${curFrameNum} / ${totalFrames}`, fx + fw, headerY);

    // Bottom-left small sheet footer mark
    const smallFont = Math.max(10, Math.round(scaleUnit * 11));
    ctx.font = `600 ${smallFont}px 'Consolas', monospace`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#52586e';
    ctx.fillText(`Alfnimator · ${this.project.fps}fps`, fx, fy + fh + Math.max(4, scaleUnit * 5));

    ctx.restore();
  }

  /**
   * Draw floating transformed crop canvas onto a 2D context.
   * @param {CanvasRenderingContext2D} ctx
   * @param {object} tr
   */
  drawTransformedCrop(ctx, tr) {
    ctx.save();
    ctx.translate(tr.cx, tr.cy);
    ctx.rotate(tr.rotation);
    ctx.scale(tr.scaleX, tr.scaleY);
    ctx.drawImage(tr.cropCanvas, -tr.width / 2, -tr.height / 2, tr.width, tr.height);
    ctx.restore();
  }

  /**
   * Convert a canvas point into local coordinates of the active lasso transform box.
   * @param {{x: number, y: number}} pt
   * @param {object} tr
   * @return {{x: number, y: number}}
   */
  toTransformLocal(pt, tr) {
    const dx = pt.x - tr.cx;
    const dy = pt.y - tr.cy;
    const cos = Math.cos(-tr.rotation);
    const sin = Math.sin(-tr.rotation);
    return {
      x: dx * cos - dy * sin,
      y: dx * sin + dy * cos,
    };
  }

  /**
   * Hit-test pointer against active transform box (rotate knob, 4 corners, or interior).
   * @param {{x: number, y: number}} pt
   * @return {string|null}
   */
  hitTestTransform(pt) {
    const tr = this.lassoTransform;
    if (!tr) return null;
    const local = this.toTransformLocal(pt, tr);
    const hw = Math.abs(tr.width * tr.scaleX) / 2;
    const hh = Math.abs(tr.height * tr.scaleY) / 2;
    const handleHit = Math.max(10, 12 / this.zoom);
    const rotStem = Math.max(22, 26 / this.zoom);

    if (Math.hypot(local.x, local.y - (-hh - rotStem)) <= handleHit) {
      return 'rotate';
    }
    const corners = [
      { id: 'nw', x: -hw, y: -hh },
      { id: 'ne', x: hw, y: -hh },
      { id: 'se', x: hw, y: hh },
      { id: 'sw', x: -hw, y: hh },
    ];
    for (const c of corners) {
      if (Math.hypot(local.x - c.x, local.y - c.y) <= handleHit) return c.id;
    }
    if (local.x >= -hw && local.x <= hw && local.y >= -hh && local.y <= hh) {
      return 'move';
    }
    return null;
  }

  /**
   * Render interactive PaperStyle bounding box, 4 corner scale handles, and top rotation knob.
   * @param {CanvasRenderingContext2D} ctx
   * @param {object} tr
   */
  renderTransformHandles(ctx, tr) {
    const hw = Math.abs(tr.width * tr.scaleX) / 2;
    const hh = Math.abs(tr.height * tr.scaleY) / 2;
    const invZ = 1 / this.zoom;
    const boxSize = Math.max(7, 8 * invZ);
    const rotStem = Math.max(22, 26 * invZ);

    ctx.save();
    ctx.translate(tr.cx, tr.cy);
    ctx.rotate(tr.rotation);

    // Bounding outline (double contrast white + ink)
    ctx.lineWidth = Math.max(1.5, 1.5 * invZ);
    ctx.strokeStyle = '#ffffff';
    ctx.strokeRect(-hw, -hh, hw * 2, hh * 2);
    ctx.setLineDash([5 * invZ, 3 * invZ]);
    ctx.strokeStyle = '#111111';
    ctx.strokeRect(-hw, -hh, hw * 2, hh * 2);
    ctx.setLineDash([]);

    // Rotation stem & circle knob
    ctx.beginPath();
    ctx.moveTo(0, -hh);
    ctx.lineTo(0, -hh - rotStem);
    ctx.strokeStyle = '#111111';
    ctx.lineWidth = Math.max(1.5, 1.5 * invZ);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(0, -hh - rotStem, boxSize * 0.65, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#111111';
    ctx.stroke();

    // 4 Corner scale handles
    const corners = [
      [-hw, -hh],
      [hw, -hh],
      [hw, hh],
      [-hw, hh],
    ];
    for (const [cx, cy] of corners) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(cx - boxSize / 2, cy - boxSize / 2, boxSize, boxSize);
      ctx.strokeStyle = '#111111';
      ctx.strokeRect(cx - boxSize / 2, cy - boxSize / 2, boxSize, boxSize);
    }

    ctx.restore();
  }

  /**
   * Commit active floating lasso transform onto the active layer canvas.
   * @return {boolean}
   */
  commitLassoTransform() {
    if (!this.lassoTransform || !this.project) return false;
    const tr = this.lassoTransform;
    const layer = this.project.getActiveLayer();
    if (layer) {
      const lctx = layer.canvas.getContext('2d');
      lctx.clearRect(0, 0, this.project.width, this.project.height);
      lctx.drawImage(tr.baseCanvas, 0, 0);
      this.drawTransformedCrop(lctx, tr);
      layer.dirty = true;
      if (tr.snapshot) {
        this.project.pushUndo(tr.snapshot);
      }
    }
    this.lassoTransform = null;
    this.lassoPoints = null;
    this.transformDrag = null;
    this.render();
    this.callbacks.onTransformChange?.(null);
    this.callbacks.onCanvasMutated?.();
    return true;
  }

  /**
   * Cancel active lasso transform without mutating the layer.
   */
  cancelLassoTransform() {
    if (!this.lassoTransform) return;
    this.lassoTransform = null;
    this.lassoPoints = null;
    this.transformDrag = null;
    this.render();
    this.callbacks.onTransformChange?.(null);
  }

  /**
   * Clear active lasso selection (cancels floating transform if active).
   */
  clearSelection() {
    if (this.lassoTransform) {
      this.cancelLassoTransform();
      return;
    }
    this.lassoPoints = null;
    this.renderOverlay();
  }

  /**
   * Copy or Cut from active layer (supports active lassoTransform or lassoPoints).
   * @param {boolean} isCut
   * @return {boolean}
   */
  copyOrCut(isCut) {
    if (!this.project) return false;
    if (this.lassoTransform) {
      const clip = createLayerCanvas(this.project.width, this.project.height);
      this.drawTransformedCrop(clip.getContext('2d'), this.lassoTransform);
      this.clipboardCanvas = clip;
      if (isCut) {
        const layer = this.project.getActiveLayer();
        if (layer) {
          const lctx = layer.canvas.getContext('2d');
          lctx.clearRect(0, 0, this.project.width, this.project.height);
          lctx.drawImage(this.lassoTransform.baseCanvas, 0, 0);
          layer.dirty = true;
          if (this.lassoTransform.snapshot) this.project.pushUndo(this.lassoTransform.snapshot);
        }
        this.lassoTransform = null;
        this.lassoPoints = null;
        this.render();
        this.callbacks.onTransformChange?.(null);
        this.callbacks.onCanvasMutated?.();
      }
      return true;
    }

    const layer = this.project.getActiveLayer();
    if (!layer) return false;
    if (isCut) {
      this.project.pushUndo(this.project.captureSnapshot('layer'));
    }
    this.clipboardCanvas = copyRegionFromCanvas(layer.canvas, this.lassoPoints, isCut);
    if (isCut) {
      layer.dirty = true;
      this.render();
      this.callbacks.onCanvasMutated?.();
    }
    return true;
  }

  /**
   * Paste clipboard image onto active layer.
   * @return {boolean}
   */
  pasteFromClipboard() {
    if (!this.project || !this.clipboardCanvas) return false;
    const layer = this.project.getActiveLayer();
    if (!layer) return false;
    this.project.pushUndo(this.project.captureSnapshot('layer'));
    layer.canvas.getContext('2d').drawImage(this.clipboardCanvas, 0, 0);
    layer.dirty = true;
    this.render();
    this.callbacks.onCanvasMutated?.();
    return true;
  }

  /**
   * Bind viewport pointer and wheel events.
   */
  bindEvents() {
    this.viewport.addEventListener('wheel', (e) => {
      if (!this.project) return;
      e.preventDefault();
      const rect = this.viewport.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;

      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      const nextZoom = Math.max(0.1, Math.min(8, this.zoom * factor));
      const ratio = nextZoom / this.zoom;

      this.panX = mx - (mx - this.panX) * ratio;
      this.panY = my - (my - this.panY) * ratio;
      this.zoom = nextZoom;
      this.applyStageTransform();
      this.renderOverlay();
    }, { passive: false });

    this.viewport.addEventListener('pointerdown', (e) => {
      if (!this.project || this.isPlaying) return;
      if (e.button === 1 || this.activeTool === 'hand' || this.isSpacePanning) {
        this.isPanning = true;
        this.panStart = { x: e.clientX - this.panX, y: e.clientY - this.panY };
        this.viewport.classList.add('panning-active');
        this.viewport.setPointerCapture(e.pointerId);
        return;
      }
      // Right-click on canvas: instant Eyedropper without switching away from active tool
      if (e.button === 2) {
        const pt = this.clientToCanvas(e);
        const layer = this.project.getActiveLayer();
        const src = this.eyedropperSampleAll || !layer ? this.displayCanvas : layer.canvas;
        const picked = pickColorAt(src, pt.x, pt.y);
        if (picked) this.callbacks.onEyedropperPick?.(picked, true);
        return;
      }

      if (e.button !== 0) return;

      const pt = this.clientToCanvas(e);
      const layer = this.project.getActiveLayer();
      if (!layer) return;

      if (this.activeTool === 'eyedropper') {
        const src = this.eyedropperSampleAll ? this.displayCanvas : layer.canvas;
        const picked = pickColorAt(src, pt.x, pt.y);
        if (picked) this.callbacks.onEyedropperPick?.(picked);
        return;
      }

      if (this.activeTool === 'bucket') {
        if (!layer.visible) return;
        const hadPixelsBeforeFill = this.canvasHasPixels(layer.canvas);
        const snap = this.project.captureSnapshot('layer');
        let refCanvas = null;
        if (this.bucketSettings.refAllLayers) {
          refCanvas = createLayerCanvas(this.project.width, this.project.height);
          this.project.renderFrameToContext(this.project.currentFrameIndex, getCrispContext(refCanvas), false);
        }
        const changed = floodFillCanvas(
          layer.canvas,
          pt.x,
          pt.y,
          this.color,
          this.bucketSettings.opacity,
          this.bucketSettings.tolerance,
          refCanvas,
          this.bucketSettings.expand,
          Boolean(layer.lockAlpha)
        );
        if (changed) {
          layer.dirty = true;
          this.project.pushUndo(snap);
          this.scheduleRender();
          this.callbacks.onCanvasMutated?.();
          if (hadPixelsBeforeFill) {
            this.callbacks.onBucketSameLayerHint?.();
          }
        }
        return;
      }

      if (this.activeTool === 'lasso') {
        // If a transform box is already active, check handle/move hit first
        if (this.lassoTransform) {
          const hit = this.hitTestTransform(pt);
          if (hit) {
            const tr = this.lassoTransform;
            this.transformDrag = {
              mode: hit,
              startPt: pt,
              origCx: tr.cx,
              origCy: tr.cy,
              origScaleX: tr.scaleX,
              origScaleY: tr.scaleY,
              origRotation: tr.rotation,
              startAngle: Math.atan2(pt.y - tr.cy, pt.x - tr.cx),
              startDist: Math.max(10, Math.hypot(pt.x - tr.cx, pt.y - tr.cy)),
            };
            this.viewport.setPointerCapture(e.pointerId);
            return;
          }
          // Clicked outside -> commit current transform before starting a new lasso
          this.commitLassoTransform();
        }

        if (!layer.visible) return;
        this.isLassoDrawing = true;
        this.lassoPoints = [pt];
        this.viewport.setPointerCapture(e.pointerId);
        this.renderOverlay();
        return;
      }

      if (this.activeTool === 'move') {
        this.preStrokeSnapshot = this.project.captureSnapshot('layer');
        this.moveDragStart = pt;
        this.moveBackupCanvas = cloneCanvas(layer.canvas);
        this.viewport.setPointerCapture(e.pointerId);
        return;
      }

      if (this.activeTool === 'brush' || this.activeTool === 'eraser') {
        if (!layer.visible) return;
        const brushId = this.activeTool === 'eraser' ? 'eraser' : this.activeBrush;
        if (brushId === 'eraser' && layer.lockAlpha) return;

        this.isDrawing = true;
        this.preStrokeSnapshot = this.project.captureSnapshot('layer');
        this.strokeCanvas = cloneCanvas(layer.canvas);
        const firstPoint = { x: pt.x, y: pt.y, pressure: e.pressure || 0.5 };
        this._ropeX = firstPoint.x;
        this._ropeY = firstPoint.y;
        this.strokePoints = [firstPoint];
        this._resampleAccum = 0;
        this._lastStabilizedPoint = firstPoint;
        this._strokeDist = 0;
        this.viewport.setPointerCapture(e.pointerId);

        const sctx = getCrispContext(this.strokeCanvas);
        this.applyLassoClipIfPresent(sctx);
        if (brushId === 'pen' || brushId === 'hardEdge' || brushId === 'eraser') {
          this.redrawFreehandPreview(brushId);
        } else {
          stampSegment(sctx, this.strokePoints[0], this.strokePoints[0], {
            brushId,
            size: this.brushSize,
            opacity: this.brushOpacity,
            color: this.color,
            lockAlpha: Boolean(layer.lockAlpha),
            taper: this.brushTaper,
            taperStart: this.brushTaper ? 0.15 : 1,
            taperEnd: this.brushTaper ? 0.15 : 1,
          });
        }
        this.scheduleRender();
      }
    });

    this.viewport.addEventListener('pointerenter', (e) => {
      const rect = this.viewport.getBoundingClientRect();
      this.isPointerInViewport = true;
      this.lastPointerViewportPos = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      this.syncBrushCursor();
    });

    this.viewport.addEventListener('pointerleave', () => {
      this.isPointerInViewport = false;
      this.syncBrushCursor();
    });

    this.viewport.addEventListener('pointermove', (e) => {
      if (!this.project) return;
      const rect = this.viewport.getBoundingClientRect();
      this.isPointerInViewport = true;
      this.lastPointerViewportPos = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      this.syncBrushCursor();

      if (this.isPanning && this.panStart) {
        this.panX = e.clientX - this.panStart.x;
        this.panY = e.clientY - this.panStart.y;
        this.applyStageTransform();
        return;
      }

      const pt = this.clientToCanvas(e);

      if (this.transformDrag && this.lassoTransform) {
        const td = this.transformDrag;
        const tr = this.lassoTransform;
        if (td.mode === 'move') {
          tr.cx = td.origCx + (pt.x - td.startPt.x);
          tr.cy = td.origCy + (pt.y - td.startPt.y);
        } else if (td.mode === 'rotate') {
          const curAngle = Math.atan2(pt.y - tr.cy, pt.x - tr.cx);
          tr.rotation = td.origRotation + (curAngle - td.startAngle);
        } else {
          // Corner scale drag
          const curDist = Math.max(8, Math.hypot(pt.x - tr.cx, pt.y - tr.cy));
          const ratio = curDist / td.startDist;
          const signX = td.origScaleX < 0 ? -1 : 1;
          const signY = td.origScaleY < 0 ? -1 : 1;
          tr.scaleX = signX * Math.max(0.1, Math.min(8, Math.abs(td.origScaleX) * ratio));
          tr.scaleY = signY * Math.max(0.1, Math.min(8, Math.abs(td.origScaleY) * ratio));
        }
        this.scheduleRender();
        this.callbacks.onTransformChange?.(tr);
        return;
      }

      if (this.isLassoDrawing && this.lassoPoints) {
        const last = this.lassoPoints[this.lassoPoints.length - 1];
        if (Math.hypot(pt.x - last.x, pt.y - last.y) >= 3) {
          this.lassoPoints.push(pt);
          this.renderOverlay();
        }
        return;
      }

      if (this.moveDragStart && this.moveBackupCanvas) {
        const dx = pt.x - this.moveDragStart.x;
        const dy = pt.y - this.moveDragStart.y;
        const layer = this.project.getActiveLayer();
        const lctx = layer.canvas.getContext('2d');
        lctx.clearRect(0, 0, this.project.width, this.project.height);
        lctx.drawImage(this.moveBackupCanvas, dx, dy);
        layer.dirty = true;
        this.scheduleRender();
        return;
      }

      if (this.isDrawing && this.strokeCanvas) {
        const coalesced = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : null;
        const events = coalesced && coalesced.length > 0 ? coalesced : [e];
        const brushId = this.activeTool === 'eraser' ? 'eraser' : this.activeBrush;
        const isFreehand = brushId === 'pen' || brushId === 'hardEdge' || brushId === 'eraser';
        const layer = this.project.getActiveLayer();
        const stepPx = STROKE_STEP_PX;
        let addedAny = false;

        for (const ev of events) {
          const evPt = this.clientToCanvas(ev);
          const rope = this.advanceRope(evPt.x, evPt.y);
          const p = { x: rope.x, y: rope.y, pressure: ev.pressure || 0.5 };
          if (!this._lastStabilizedPoint) this._lastStabilizedPoint = p;

          let from = this._lastStabilizedPoint;
          let segDist = Math.hypot(p.x - from.x, p.y - from.y);
          while (this._resampleAccum + segDist >= stepPx && segDist > 1e-6) {
            const need = stepPx - this._resampleAccum;
            const t = need / segDist;
            const interp = {
              x: from.x + (p.x - from.x) * t,
              y: from.y + (p.y - from.y) * t,
              pressure: from.pressure + (p.pressure - from.pressure) * t,
            };
            const prev = this.strokePoints[this.strokePoints.length - 1];
            this.strokePoints.push(interp);
            from = interp;
            segDist -= need;
            this._resampleAccum = 0;
            addedAny = true;

            if (!isFreehand) {
              const rampDist = Math.max(16, this.brushSize * 2.5);
              const d0 = this._strokeDist;
              const d1 = d0 + stepPx;
              this._strokeDist = d1;
              const sctx = getCrispContext(this.strokeCanvas);
              sctx.save();
              this.applyLassoClipIfPresent(sctx);
              stampSegment(sctx, prev, interp, {
                brushId,
                size: this.brushSize,
                opacity: this.brushOpacity,
                color: this.color,
                lockAlpha: Boolean(layer?.lockAlpha),
                taper: this.brushTaper,
                taperStart: this.brushTaper ? Math.min(1, 0.15 + (d0 / rampDist) * 0.85) : 1,
                taperEnd: this.brushTaper ? Math.min(1, 0.15 + (d1 / rampDist) * 0.85) : 1,
              });
              sctx.restore();
            }
          }
          this._resampleAccum += segDist;
          this._lastStabilizedPoint = p;
        }

        if (!addedAny) return;
        if (isFreehand) {
          this.redrawFreehandPreview(brushId);
        }
        this.scheduleRender();
      }
    });

    const finishPointer = () => {
      if (this.isPanning) {
        this.isPanning = false;
        this.panStart = null;
        this.viewport.classList.remove('panning-active');
        return;
      }

      if (this.transformDrag) {
        this.transformDrag = null;
        return;
      }

      if (this.isLassoDrawing) {
        this.isLassoDrawing = false;
        if (!this.lassoPoints || this.lassoPoints.length < 4) {
          this.lassoPoints = null;
          this.renderOverlay();
          return;
        }
        const layer = this.project.getActiveLayer();
        const extracted = layer ? extractLassoTransformRegion(layer.canvas, this.lassoPoints) : null;
        if (extracted) {
          this.lassoTransform = {
            ...extracted,
            scaleX: 1,
            scaleY: 1,
            rotation: 0,
            snapshot: this.project.captureSnapshot('layer'),
          };
          this.callbacks.onTransformChange?.(this.lassoTransform);
        } else {
          this.lassoPoints = null;
        }
        this.scheduleRender();
        return;
      }

      if (this.moveDragStart) {
        this.moveDragStart = null;
        this.moveBackupCanvas = null;
        if (this.preStrokeSnapshot) {
          this.project.pushUndo(this.preStrokeSnapshot);
          this.preStrokeSnapshot = null;
          this.callbacks.onCanvasMutated?.();
        }
        return;
      }

      if (this.isDrawing && this.strokeCanvas) {
        const layer = this.project.getActiveLayer();
        const brushId = this.activeTool === 'eraser' ? 'eraser' : this.activeBrush;
        const isFreehand = brushId === 'pen' || brushId === 'hardEdge' || brushId === 'eraser';

        // Always append the final stabilized pointer position so preview & commit match with zero jump
        if (this._lastStabilizedPoint && this.strokePoints.length > 0) {
          const finalPt = this._lastStabilizedPoint;
          const lastAppended = this.strokePoints[this.strokePoints.length - 1];
          const tailDist = Math.hypot(
            finalPt.x - lastAppended.x,
            finalPt.y - lastAppended.y
          );
          if (tailDist > 0.01) {
            this.strokePoints.push(finalPt);
            if (isFreehand) {
              this.redrawFreehandPreview(brushId);
            } else {
              const sctx = getCrispContext(this.strokeCanvas);
              sctx.save();
              this.applyLassoClipIfPresent(sctx);
              stampSegment(sctx, lastAppended, finalPt, {
                brushId,
                size: this.brushSize,
                opacity: this.brushOpacity,
                color: this.color,
                lockAlpha: Boolean(layer?.lockAlpha),
                taper: this.brushTaper,
                taperStart: this.brushTaper ? Math.min(1, 0.15 + (this._strokeDist / Math.max(16, this.brushSize * 2.5)) * 0.85) : 1,
                taperEnd: this.brushTaper ? 0.12 : 1,
              });
              sctx.restore();
            }
          }
        }

        const lctx = getCrispContext(layer.canvas);
        lctx.clearRect(0, 0, this.project.width, this.project.height);
        lctx.drawImage(this.strokeCanvas, 0, 0);
        layer.dirty = true;

        this.isDrawing = false;
        this.strokeCanvas = null;
        this.strokePoints = [];
        this._resampleAccum = 0;
        this._lastStabilizedPoint = null;
        if (this.preStrokeSnapshot) {
          this.project.pushUndo(this.preStrokeSnapshot);
          this.preStrokeSnapshot = null;
        }
        this.scheduleRender();
        this.callbacks.onCanvasMutated?.();
      }
    };

    this.viewport.addEventListener('pointerup', finishPointer);
    this.viewport.addEventListener('pointercancel', finishPointer);
  }

  /**
   * Apply active lasso clip path to context if a closed selection exists.
   * @param {CanvasRenderingContext2D} ctx
   */
  applyLassoClipIfPresent(ctx) {
    if (this.lassoPoints && this.lassoPoints.length >= 3 && !this.isLassoDrawing) {
      ctx.clip(buildLassoPath(this.lassoPoints));
    }
  }

  /**
   * Compute tight bounding box around the current stroke points, padded by brush radius.
   * @param {Array<{x: number, y: number}>} points
   * @param {number} size
   * @return {{minX: number, minY: number, maxX: number, maxY: number}|null}
   */
  computeStrokeBounds(points, size) {
    if (!points || points.length === 0) return null;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    const pad = Math.ceil(size * 1.5 + 8);
    return {
      minX: minX - pad,
      minY: minY - pad,
      maxX: maxX + pad,
      maxY: maxY + pad,
    };
  }

  /**
   * Re-render active perfect-freehand stroke onto strokeCanvas from preStrokeSnapshot.
   * For Hard Edge brush and Hard Edge eraser, renders into an isolated stroke buffer,
   * runs aliasStroke() only within the stroke bounding box, then composites onto the layer.
   * @param {string} brushId
   */
  redrawFreehandPreview(brushId) {
    const layer = this.project.getActiveLayer();
    const sctx = getCrispContext(this.strokeCanvas);
    sctx.clearRect(0, 0, this.project.width, this.project.height);
    sctx.drawImage(this.preStrokeSnapshot.canvas, 0, 0);

    const useHardEdge = brushId === 'hardEdge' || (brushId === 'eraser' && this.eraserHardEdge);
    if (useHardEdge) {
      if (this.rawStrokeBuffer.width !== this.project.width || this.rawStrokeBuffer.height !== this.project.height) {
        resizeCanvas(this.rawStrokeBuffer, this.project.width, this.project.height, { willReadFrequently: true });
      }
      const rctx = getCrispContext(this.rawStrokeBuffer, { willReadFrequently: true });
      rctx.clearRect(0, 0, this.project.width, this.project.height);
      renderFreehandStroke(rctx, this.strokePoints, {
        brushId: 'pen',
        size: this.brushSize,
        opacity: 1,
        taper: this.brushTaper,
        color: brushId === 'eraser' ? '#000000' : this.color,
        lockAlpha: false,
      });
      const bounds = this.computeStrokeBounds(this.strokePoints, this.brushSize);
      aliasStroke(this.rawStrokeBuffer, this.hardEdgeThreshold, bounds);

      sctx.save();
      this.applyLassoClipIfPresent(sctx);
      if (brushId === 'eraser') {
        sctx.globalCompositeOperation = 'destination-out';
        sctx.globalAlpha = this.brushOpacity;
      } else {
        sctx.globalCompositeOperation = layer?.lockAlpha ? 'source-atop' : 'source-over';
        sctx.globalAlpha = this.brushOpacity;
      }
      sctx.drawImage(this.rawStrokeBuffer, 0, 0);
      sctx.restore();
      return;
    }

    sctx.save();
    this.applyLassoClipIfPresent(sctx);
    renderFreehandStroke(sctx, this.strokePoints, {
      brushId,
      size: this.brushSize,
      opacity: this.brushOpacity,
      taper: this.brushTaper,
      color: this.color,
      lockAlpha: Boolean(layer?.lockAlpha),
    });
    sctx.restore();
  }
}
