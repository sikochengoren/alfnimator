import { DEFAULT_COMPOSITOR_CONFIG } from './compositor.js';

// Project, Screen, Frame, Layer, and Undo/Redo History Model

/**
 * Get a 2D canvas rendering context with imageSmoothingEnabled disabled.
 * @param {HTMLCanvasElement} canvas
 * @param {CanvasRenderingContext2DSettings} [options]
 * @return {CanvasRenderingContext2D}
 */
export function getCrispContext(canvas, options) {
  const ctx = options ? canvas.getContext('2d', options) : canvas.getContext('2d');
  if (ctx) ctx.imageSmoothingEnabled = false;
  return ctx;
}

/**
 * Resize a canvas and re-disable imageSmoothingEnabled (which resets on resize).
 * @param {HTMLCanvasElement} canvas
 * @param {number} w
 * @param {number} h
 * @param {CanvasRenderingContext2DSettings} [options]
 * @return {CanvasRenderingContext2D}
 */
export function resizeCanvas(canvas, w, h, options) {
  canvas.width = w;
  canvas.height = h;
  return getCrispContext(canvas, options);
}

/**
 * Create an offscreen canvas with specified dimensions and crisp 2D context.
 * @param {number} width
 * @param {number} height
 * @return {HTMLCanvasElement}
 */
export function createLayerCanvas(width, height) {
  const c = document.createElement('canvas');
  resizeCanvas(c, width, height);
  return c;
}

/**
 * Clone an existing HTMLCanvasElement including its pixels.
 * @param {HTMLCanvasElement} src
 * @return {HTMLCanvasElement}
 */
export function cloneCanvas(src) {
  const dst = createLayerCanvas(src.width, src.height);
  getCrispContext(dst).drawImage(src, 0, 0);
  return dst;
}

/**
 * Load a PNG data URL onto an offscreen canvas.
 * @param {string|null} dataUrl
 * @param {number} width
 * @param {number} height
 * @return {Promise<HTMLCanvasElement>}
 */
function loadCanvasFromDataUrl(dataUrl, width, height) {
  const canvas = createLayerCanvas(width, height);
  if (!dataUrl) return Promise.resolve(canvas);
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      getCrispContext(canvas).drawImage(img, 0, 0);
      resolve(canvas);
    };
    img.onerror = () => resolve(canvas);
    img.src = dataUrl;
  });
}

/**
 * Generate a unique ID with prefix.
 * @param {string} prefix
 * @return {string}
 */
export function uid(prefix) {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

export class ProjectModel {
  /**
   * @param {object} rawData
   */
  constructor(rawData) {
    this.id = rawData.id;
    this.version = rawData.version || 'v2026.12.20';
    this.name = rawData.name || 'Untitled';
    this.width = rawData.width || 1280;
    this.height = rawData.height || 720;
    this.fps = rawData.fps || 12;
    this.createdAt = rawData.createdAt || new Date().toISOString();
    this.lastOpened = rawData.lastOpened || new Date().toISOString();
    this.showAnimTemplate = Boolean(rawData.showAnimTemplate);
    this.timelapseEnabled = rawData.timelapseEnabled !== false;
    this.smoothKeyframes = rawData.smoothKeyframes !== false;
    this.playbackFrameFloat = null;
    this.thumbnail = rawData.thumbnail || null;
    this.customThumbnail = Boolean(rawData.customThumbnail);
    this.compositor = {
      ...DEFAULT_COMPOSITOR_CONFIG,
      ...(rawData.compositor || {}),
    };
    this.editing = {
      clips: Array.isArray(rawData.editing?.clips)
        ? rawData.editing.clips.map((c) => ({ ...c }))
        : [],
    };
    this.onionSkin = {
      enabled: false,
      prevCount: 1,
      nextCount: 1,
      opacity: 0.35,
      prevColor: '#22c55e',
      nextColor: '#ef4444',
      ...(rawData.onionSkin || {}),
    };
    this.palette = Array.isArray(rawData.palette) && rawData.palette.length > 0
      ? [...rawData.palette]
      : [
          '#000000', '#333333', '#666666', '#999999', '#cccccc', '#ffffff',
          '#ef4444', '#f97316', '#eab308', '#22c55e', '#3b82f6', '#8b5cf6',
        ];

    this.screens = [];
    this.currentScreenIndex = 0;
    this.currentFrameIndex = 0;
    this.activeLayerIndex = 0;
    this.selectedFrameIndices = new Set([0]);
    this.isDirty = false;

    this.undoStack = [];
    this.redoStack = [];
    this.maxHistory = 40;
    this.clipScratch = createLayerCanvas(this.width, this.height);
  }

  /**
   * Active Screen object.
   * @return {object}
   */
  getCurrentScreen() {
    return this.screens[this.currentScreenIndex];
  }

  /**
   * Frames array of the currently active Screen.
   * @return {Array<object>}
   */
  get frames() {
    return this.screens[this.currentScreenIndex]?.frames || [];
  }

  /**
   * Start play frame index of the active Screen.
   * @return {number}
   */
  get startPlayFrame() {
    return this.screens[this.currentScreenIndex]?.startPlayFrame || 0;
  }

  /**
   * Set start play frame index on the active Screen.
   * @param {number} val
   */
  set startPlayFrame(val) {
    const scr = this.screens[this.currentScreenIndex];
    if (scr) scr.startPlayFrame = Math.max(0, Math.min(scr.frames.length - 1, val));
  }

  /**
   * Hydrate serialized project JSON (supports both multi-screen and legacy single-screen format).
   * @param {object} rawData
   * @return {Promise<ProjectModel>}
   */
  static async fromJSON(rawData) {
    const model = new ProjectModel(rawData);

    const rawScreens = Array.isArray(rawData.screens) && rawData.screens.length > 0
      ? rawData.screens
      : [
          {
            id: uid('screen'),
            title: 'Screen 1',
            startPlayFrame: rawData.startPlayFrame || 0,
            frames: Array.isArray(rawData.frames) && rawData.frames.length > 0
              ? rawData.frames
              : [{ id: uid('frame'), layers: [{ id: uid('layer'), name: 'Layer 1', visible: true, opacity: 1, blendMode: 'source-over', dataUrl: null }] }],
          },
        ];

    for (let sIdx = 0; sIdx < rawScreens.length; sIdx++) {
      const rs = rawScreens[sIdx];
      const frames = [];
      const rawFrames = Array.isArray(rs.frames) && rs.frames.length > 0
        ? rs.frames
        : [{ id: uid('frame'), layers: [{ id: uid('layer'), name: 'Layer 1', visible: true, opacity: 1, blendMode: 'source-over', dataUrl: null }] }];

      for (const rf of rawFrames) {
        const layers = [];
        const rawLayers = Array.isArray(rf.layers) && rf.layers.length > 0
          ? rf.layers
          : [{ id: uid('layer'), name: 'Layer 1', visible: true, opacity: 1, blendMode: 'source-over', dataUrl: null }];
        for (const rl of rawLayers) {
          const canvas = await loadCanvasFromDataUrl(rl.dataUrl, model.width, model.height);
          layers.push({
            id: rl.id || uid('layer'),
            name: rl.name || 'Layer',
            visible: rl.visible !== false,
            opacity: typeof rl.opacity === 'number' ? rl.opacity : 1,
            blendMode: rl.blendMode || 'source-over',
            global: Boolean(rl.global),
            lockAlpha: Boolean(rl.lockAlpha),
            clipping: Boolean(rl.clipping),
            keyframes: Array.isArray(rl.keyframes) ? rl.keyframes.map((k) => ({ ...k })) : [],
            _cachedDataUrl: rl.dataUrl || null,
            dirty: false,
            canvas,
          });
        }
        frames.push({
          id: rf.id || uid('frame'),
          duration: Math.max(1, Math.round(Number(rf.duration) || 1)),
          layers,
        });
      }

      model.screens.push({
        id: rs.id || uid('screen'),
        title: rs.title || `Screen ${sIdx + 1}`,
        startPlayFrame: Math.min(rs.startPlayFrame || 0, frames.length - 1),
        compositor: rs.compositor ? { ...DEFAULT_COMPOSITOR_CONFIG, ...rs.compositor } : null,
        frames,
      });
    }

    model.currentScreenIndex = Math.min(rawData.currentScreenIndex || 0, model.screens.length - 1);
    model.currentFrameIndex = 0;
    model.activeLayerIndex = model.frames[0].layers.length - 1;
    model.selectedFrameIndices = new Set([0]);
    return model;
  }

  /**
   * Generate a lightweight preview thumbnail (max 480px wide) from a specific Screen and Frame.
   * @param {object|null} screen
   * @param {object|null} frame
   * @return {string|null}
   */
  generateFrameThumbnail(screen = null, frame = null) {
    const targetScreen = screen || this.screens[0];
    const targetFrame = frame || targetScreen?.frames?.[0];
    if (!targetFrame) return this.thumbnail || null;
    const scale = Math.min(1, 480 / this.width);
    const tw = Math.max(64, Math.round(this.width * scale));
    const th = Math.max(64, Math.round(this.height * scale));
    const c = createLayerCanvas(tw, th);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, tw, th);
    ctx.save();
    ctx.scale(tw / this.width, th / this.height);
    this.renderFrameObjToContext(targetFrame, ctx, false, targetScreen, true);
    ctx.restore();
    return c.toDataURL('image/webp', 0.82);
  }

  /**
   * Generate a lightweight preview thumbnail (max 480px wide) from Screen 1 Frame 1.
   * @return {string|null}
   */
  generateAutoThumbnail() {
    return this.generateFrameThumbnail(this.screens[0], this.screens[0]?.frames?.[0]);
  }

  /**
   * Serialize project model (including all screens, frames, and layers) to JSON.
   * @return {object}
   */
  toJSON() {
    const thumb = this.customThumbnail ? this.thumbnail : this.generateAutoThumbnail();
    this.thumbnail = thumb;
    return {
      id: this.id,
      version: this.version,
      name: this.name,
      width: this.width,
      height: this.height,
      fps: this.fps,
      createdAt: this.createdAt,
      lastOpened: new Date().toISOString(),
      thumbnail: thumb,
      customThumbnail: this.customThumbnail,
      currentScreenIndex: this.currentScreenIndex,
      showAnimTemplate: this.showAnimTemplate,
      timelapseEnabled: this.timelapseEnabled,
      smoothKeyframes: this.smoothKeyframes,
      compositor: { ...this.compositor },
      editing: {
        clips: this.editing.clips.map((c) => ({ ...c })),
      },
      onionSkin: { ...this.onionSkin },
      palette: [...this.palette],
      screens: this.screens.map((screen) => ({
        id: screen.id,
        title: screen.title,
        startPlayFrame: screen.startPlayFrame,
        compositor: screen.compositor ? { ...screen.compositor } : null,
        frames: screen.frames.map((frame) => ({
          id: frame.id,
          duration: Math.max(1, Math.round(Number(frame.duration) || 1)),
          layers: frame.layers.map((layer) => {
            if (layer.dirty || layer._cachedDataUrl === undefined) {
              layer._cachedDataUrl = layer.canvas.toDataURL('image/png');
              layer.dirty = false;
            }
            return {
              id: layer.id,
              name: layer.name,
              visible: layer.visible,
              opacity: layer.opacity,
              blendMode: layer.blendMode,
              global: Boolean(layer.global),
              lockAlpha: Boolean(layer.lockAlpha),
              clipping: Boolean(layer.clipping),
              keyframes: Array.isArray(layer.keyframes) ? layer.keyframes.map((k) => ({ ...k })) : [],
              dataUrl: layer._cachedDataUrl,
            };
          }),
        })),
      })),
    };
  }

  /**
   * Populate Editing Animation track sequentially from all project Screens if empty (or when syncing).
   * @param {boolean} replaceScreenClips
   */
  syncScreensToEditing(replaceScreenClips = false) {
    const fps = Math.max(1, this.fps || 12);
    if (replaceScreenClips) {
      this.editing.clips = this.editing.clips.filter((c) => c.track !== 'screen');
    } else if (this.editing.clips.some((c) => c.track === 'screen')) {
      return;
    }

    let cursor = 0;
    for (const screen of this.screens) {
      const totalTicks = this.getScreenTotalTicks(screen);
      const dur = Math.max(0.2, Number((totalTicks / fps).toFixed(3)));
      this.editing.clips.push({
        id: uid('clip'),
        track: 'screen',
        type: 'screen',
        screenId: screen.id,
        name: screen.title,
        startSec: Number(cursor.toFixed(3)),
        durationSec: dur,
        speed: 1,
        x: 0,
        y: 0,
        scale: 100,
        rotation: 0,
        opacity: 100,
      });
      cursor += dur;
    }
  }

  /**
   * Compute total exposure ticks (sum of frame durations) for a screen.
   * @param {object} screen
   * @return {number}
   */
  getScreenTotalTicks(screen) {
    if (!screen || !Array.isArray(screen.frames)) return 1;
    let total = 0;
    for (const f of screen.frames) {
      total += Math.max(1, Math.round(Number(f.duration) || 1));
    }
    return Math.max(1, total);
  }

  /**
   * Resolve a 0-based exposure tick to the corresponding frame index in a screen.
   * @param {object} screen
   * @param {number} tick
   * @return {number}
   */
  getFrameIndexAtTick(screen, tick) {
    if (!screen || !screen.frames.length) return 0;
    const total = this.getScreenTotalTicks(screen);
    let rem = ((Math.floor(tick) % total) + total) % total;
    for (let i = 0; i < screen.frames.length; i++) {
      const d = Math.max(1, Math.round(Number(screen.frames[i].duration) || 1));
      if (rem < d) return i;
      rem -= d;
    }
    return screen.frames.length - 1;
  }

  /**
   * Resolve a continuous floating-point exposure tick to { frameIndex, floatFramePos }
   * so discrete drawn frames follow project FPS while keyframes interpolate smoothly at 60fps.
   * @param {object} screen
   * @param {number} floatTick
   * @return {{frameIndex: number, floatFramePos: number}}
   */
  resolveContinuousTick(screen, floatTick) {
    if (!screen || !screen.frames.length) return { frameIndex: 0, floatFramePos: 0 };
    const total = this.getScreenTotalTicks(screen);
    let rem = ((floatTick % total) + total) % total;
    for (let i = 0; i < screen.frames.length; i++) {
      const d = Math.max(1, Math.round(Number(screen.frames[i].duration) || 1));
      if (rem < d) {
        return { frameIndex: i, floatFramePos: i + rem / d };
      }
      rem -= d;
    }
    const last = screen.frames.length - 1;
    return { frameIndex: last, floatFramePos: last };
  }

  /**
   * Compute total duration (in seconds) of all clips in the Editing timeline.
   * @return {number}
   */
  getEditingDuration() {
    let maxEnd = 0;
    for (const clip of this.editing.clips) {
      const end = (Number(clip.startSec) || 0) + (Number(clip.durationSec) || 0);
      if (end > maxEnd) maxEnd = end;
    }
    return Math.max(1, Number(maxEnd.toFixed(3)));
  }

  /**
   * Get effective compositor configuration for a given screen (screen override or global project config).
   * @param {object|null} screen
   * @return {object}
   */
  getEffectiveCompositor(screen = null) {
    const s = screen || this.getCurrentScreen();
    if (s && s.compositor) return s.compositor;
    return this.compositor;
  }

  /**
   * Get currently active frame.
   * @return {object}
   */
  getCurrentFrame() {
    return this.frames[this.currentFrameIndex];
  }

  /**
   * Get currently active layer inside the current frame.
   * @return {object}
   */
  getActiveLayer() {
    const frame = this.getCurrentFrame();
    if (!frame) return null;
    if (this.activeLayerIndex >= frame.layers.length) {
      this.activeLayerIndex = frame.layers.length - 1;
    }
    return frame.layers[this.activeLayerIndex];
  }

  /**
   * Create a snapshot of the active layer or full multi-screen project for Undo/Redo.
   * @param {string} type
   * @return {object}
   */
  captureSnapshot(type = 'layer') {
    if (type === 'layer') {
      const layer = this.getActiveLayer();
      return {
        type: 'layer',
        screenIndex: this.currentScreenIndex,
        frameIndex: this.currentFrameIndex,
        layerIndex: this.activeLayerIndex,
        layerId: layer.id,
        canvas: cloneCanvas(layer.canvas),
      };
    }
    return {
      type: 'full',
      currentScreenIndex: this.currentScreenIndex,
      currentFrameIndex: this.currentFrameIndex,
      activeLayerIndex: this.activeLayerIndex,
      screens: this.screens.map((s) => ({
        id: s.id,
        title: s.title,
        startPlayFrame: s.startPlayFrame,
        frames: s.frames.map((f) => ({
          id: f.id,
          duration: Math.max(1, Math.round(Number(f.duration) || 1)),
          layers: f.layers.map((l) => ({
            id: l.id,
            name: l.name,
            visible: l.visible,
            opacity: l.opacity,
            blendMode: l.blendMode,
            global: Boolean(l.global),
            lockAlpha: Boolean(l.lockAlpha),
            clipping: Boolean(l.clipping),
            keyframes: Array.isArray(l.keyframes) ? l.keyframes.map((k) => ({ ...k })) : [],
            _cachedDataUrl: l._cachedDataUrl,
            dirty: Boolean(l.dirty),
            canvas: cloneCanvas(l.canvas),
          })),
        })),
      })),
    };
  }

  /**
   * Push a pre-captured snapshot onto undo stack.
   * @param {object} snapshot
   */
  pushUndo(snapshot) {
    this.undoStack.push(snapshot);
    if (this.undoStack.length > this.maxHistory) {
      this.undoStack.shift();
    }
    this.redoStack = [];
    this.isDirty = true;
  }

  /**
   * Restore a snapshot and return the inverse snapshot.
   * @param {object} snap
   * @return {object|null}
   */
  applySnapshot(snap) {
    if (snap.type === 'layer') {
      const screen = this.screens[snap.screenIndex];
      const frame = screen?.frames[snap.frameIndex];
      const layer = frame?.layers[snap.layerIndex];
      if (!layer) return null;
      const inverse = {
        type: 'layer',
        screenIndex: snap.screenIndex,
        frameIndex: snap.frameIndex,
        layerIndex: snap.layerIndex,
        layerId: layer.id,
        canvas: cloneCanvas(layer.canvas),
      };
      this.currentScreenIndex = snap.screenIndex;
      this.currentFrameIndex = snap.frameIndex;
      this.activeLayerIndex = snap.layerIndex;
      this.selectedFrameIndices = new Set([snap.frameIndex]);
      const ctx = layer.canvas.getContext('2d');
      ctx.clearRect(0, 0, this.width, this.height);
      ctx.drawImage(snap.canvas, 0, 0);
      layer.dirty = true;
      return inverse;
    }

    const inverse = this.captureSnapshot('full');
    this.screens = snap.screens.map((s) => ({
      id: s.id,
      title: s.title,
      startPlayFrame: s.startPlayFrame,
      frames: s.frames.map((f) => ({
        id: f.id,
        duration: Math.max(1, Math.round(Number(f.duration) || 1)),
        layers: f.layers.map((l) => ({
          ...l,
          dirty: true,
          canvas: cloneCanvas(l.canvas),
        })),
      })),
    }));
    this.currentScreenIndex = Math.min(snap.currentScreenIndex, this.screens.length - 1);
    this.currentFrameIndex = Math.min(snap.currentFrameIndex, this.frames.length - 1);
    this.activeLayerIndex = Math.min(snap.activeLayerIndex, this.frames[this.currentFrameIndex].layers.length - 1);
    this.selectedFrameIndices = new Set([this.currentFrameIndex]);
    return inverse;
  }

  /**
   * Undo last action.
   * @return {boolean}
   */
  undo() {
    if (this.undoStack.length === 0) return false;
    const snap = this.undoStack.pop();
    const inverse = this.applySnapshot(snap);
    if (inverse) this.redoStack.push(inverse);
    this.isDirty = true;
    return true;
  }

  /**
   * Redo last undone action.
   * @return {boolean}
   */
  redo() {
    if (this.redoStack.length === 0) return false;
    const snap = this.redoStack.pop();
    const inverse = this.applySnapshot(snap);
    if (inverse) this.undoStack.push(inverse);
    this.isDirty = true;
    return true;
  }

  /**
   * Create a new blank layer object.
   * @param {string} name
   * @return {object}
   */
  createBlankLayer(name) {
    const curFrame = this.getCurrentFrame();
    const count = curFrame ? curFrame.layers.length + 1 : 1;
    return {
      id: uid('layer'),
      name: name || `Layer ${count}`,
      visible: true,
      opacity: 1,
      blendMode: 'source-over',
      global: false,
      lockAlpha: false,
      clipping: false,
      keyframes: [],
      _cachedDataUrl: null,
      dirty: false,
      canvas: createLayerCanvas(this.width, this.height),
    };
  }

  /**
   * Switch active Screen by index.
   * @param {number} index
   */
  selectScreen(index) {
    const clamped = Math.max(0, Math.min(this.screens.length - 1, index));
    this.currentScreenIndex = clamped;
    this.currentFrameIndex = 0;
    this.activeLayerIndex = Math.max(0, this.frames[0].layers.length - 1);
    this.selectedFrameIndices = new Set([0]);
  }

  /**
   * Add a new blank Screen and switch to it.
   * @param {string} title
   */
  addScreen(title) {
    this.pushUndo(this.captureSnapshot('full'));
    const nextNum = this.screens.length + 1;
    const newScreen = {
      id: uid('screen'),
      title: title || `Screen ${nextNum}`,
      startPlayFrame: 0,
      frames: [
        {
          id: uid('frame'),
          duration: 1,
          layers: [
            {
              id: uid('layer'),
              name: 'Layer 1',
              visible: true,
              opacity: 1,
              blendMode: 'source-over',
              canvas: createLayerCanvas(this.width, this.height),
            },
          ],
        },
      ],
    };
    this.screens.push(newScreen);
    this.selectScreen(this.screens.length - 1);
  }

  /**
   * Duplicate the active Screen (all its frames and layers).
   */
  duplicateCurrentScreen() {
    this.pushUndo(this.captureSnapshot('full'));
    const src = this.getCurrentScreen();
    const clone = {
      id: uid('screen'),
      title: `${src.title} Copy`,
      startPlayFrame: src.startPlayFrame,
      frames: src.frames.map((f) => ({
        id: uid('frame'),
        duration: Math.max(1, Math.round(Number(f.duration) || 1)),
        layers: f.layers.map((l) => ({
          id: uid('layer'),
          name: l.name,
          visible: l.visible,
          opacity: l.opacity,
          blendMode: l.blendMode,
          canvas: cloneCanvas(l.canvas),
        })),
      })),
    };
    const insertAt = this.currentScreenIndex + 1;
    this.screens.splice(insertAt, 0, clone);
    this.selectScreen(insertAt);
  }

  /**
   * Delete active Screen (always keeps at least 1 Screen).
   * @return {boolean}
   */
  deleteCurrentScreen() {
    if (this.screens.length <= 1) return false;
    this.pushUndo(this.captureSnapshot('full'));
    this.screens.splice(this.currentScreenIndex, 1);
    this.selectScreen(Math.min(this.currentScreenIndex, this.screens.length - 1));
    return true;
  }

  /**
   * Add a new blank frame after currentFrameIndex inside the active Screen.
   */
  addFrame() {
    this.pushUndo(this.captureSnapshot('full'));
    const newFrame = {
      id: uid('frame'),
      duration: 1,
      layers: [this.createBlankLayer('Layer 1')],
    };
    const insertAt = this.currentFrameIndex + 1;
    this.frames.splice(insertAt, 0, newFrame);
    this.currentFrameIndex = insertAt;
    this.activeLayerIndex = 0;
    this.selectedFrameIndices = new Set([insertAt]);
  }

  /**
   * Duplicate selected frames (or current frame) inside the active Screen.
   */
  duplicateSelectedFrames() {
    this.pushUndo(this.captureSnapshot('full'));
    const sorted = [...this.selectedFrameIndices].sort((a, b) => a - b);
    const targets = sorted.length > 0 ? sorted : [this.currentFrameIndex];
    const clones = targets.map((idx) => {
      const src = this.frames[idx];
      return {
        id: uid('frame'),
        duration: Math.max(1, Math.round(Number(src.duration) || 1)),
        layers: src.layers.map((l) => ({
          id: uid('layer'),
          name: l.name,
          visible: l.visible,
          opacity: l.opacity,
          blendMode: l.blendMode,
          canvas: cloneCanvas(l.canvas),
        })),
      };
    });
    const insertAt = targets[targets.length - 1] + 1;
    this.frames.splice(insertAt, 0, ...clones);
    this.currentFrameIndex = insertAt;
    this.activeLayerIndex = Math.min(this.activeLayerIndex, this.frames[insertAt].layers.length - 1);
    this.selectedFrameIndices = new Set(clones.map((_, i) => insertAt + i));
  }

  /**
   * Duplicate selected frames in reversed order (e.g. 1 2 3 4 -> inserts 4 3 2 1 after selection).
   */
  duplicateSelectedFramesReverse() {
    this.pushUndo(this.captureSnapshot('full'));
    const sorted = [...this.selectedFrameIndices].sort((a, b) => a - b);
    const targets = sorted.length > 0 ? sorted : [this.currentFrameIndex];
    const reversedTargets = [...targets].reverse();
    const clones = reversedTargets.map((idx) => {
      const src = this.frames[idx];
      return {
        id: uid('frame'),
        duration: Math.max(1, Math.round(Number(src.duration) || 1)),
        layers: src.layers.map((l) => ({
          id: uid('layer'),
          name: l.name,
          visible: l.visible,
          opacity: l.opacity,
          blendMode: l.blendMode,
          canvas: cloneCanvas(l.canvas),
        })),
      };
    });
    const insertAt = targets[targets.length - 1] + 1;
    this.frames.splice(insertAt, 0, ...clones);
    this.currentFrameIndex = insertAt;
    this.activeLayerIndex = Math.min(this.activeLayerIndex, this.frames[insertAt].layers.length - 1);
    this.selectedFrameIndices = new Set(clones.map((_, i) => insertAt + i));
  }

  /**
   * Delete selected frames (always keeps at least 1 frame per Screen).
   * @return {boolean}
   */
  deleteSelectedFrames() {
    const sorted = [...this.selectedFrameIndices].sort((a, b) => b - a);
    if (sorted.length >= this.frames.length) return false;
    this.pushUndo(this.captureSnapshot('full'));
    for (const idx of sorted) {
      this.frames.splice(idx, 1);
    }
    this.currentFrameIndex = Math.min(this.currentFrameIndex, this.frames.length - 1);
    this.activeLayerIndex = Math.min(this.activeLayerIndex, this.frames[this.currentFrameIndex].layers.length - 1);
    this.startPlayFrame = Math.min(this.startPlayFrame, this.frames.length - 1);
    this.selectedFrameIndices = new Set([this.currentFrameIndex]);
    return true;
  }

  /**
   * Move selected frames left (-1) or right (+1).
   * @param {number} direction
   * @return {boolean}
   */
  moveSelectedFrames(direction) {
    const sorted = [...this.selectedFrameIndices].sort((a, b) => a - b);
    if (sorted.length === 0) return false;
    if (direction < 0 && sorted[0] === 0) return false;
    if (direction > 0 && sorted[sorted.length - 1] === this.frames.length - 1) return false;

    this.pushUndo(this.captureSnapshot('full'));
    const nextSelected = new Set();

    if (direction < 0) {
      for (const idx of sorted) {
        const tmp = this.frames[idx - 1];
        this.frames[idx - 1] = this.frames[idx];
        this.frames[idx] = tmp;
        nextSelected.add(idx - 1);
      }
      this.currentFrameIndex = Math.max(0, this.currentFrameIndex - 1);
    } else {
      for (let i = sorted.length - 1; i >= 0; i--) {
        const idx = sorted[i];
        const tmp = this.frames[idx + 1];
        this.frames[idx + 1] = this.frames[idx];
        this.frames[idx] = tmp;
        nextSelected.add(idx + 1);
      }
      this.currentFrameIndex = Math.min(this.frames.length - 1, this.currentFrameIndex + 1);
    }
    this.selectedFrameIndices = nextSelected;
    return true;
  }

  /**
   * Reverse order of selected frames (or all frames in current Screen if < 2 selected).
   */
  reverseSelectedFrames() {
    let indices = [...this.selectedFrameIndices].sort((a, b) => a - b);
    if (indices.length < 2) {
      indices = this.frames.map((_, i) => i);
    }
    if (indices.length < 2) return;
    this.pushUndo(this.captureSnapshot('full'));
    const extracted = indices.map((i) => this.frames[i]).reverse();
    indices.forEach((frameIdx, i) => {
      this.frames[frameIdx] = extracted[i];
    });
  }

  /**
   * Collect all pinned (global) layers from other frames in the given screen.
   * @param {object} screen
   * @param {object} excludeFrame
   * @return {Array<{layer: object, frameIndex: number, layerIndex: number}>}
   */
  getExternalGlobalLayers(screen, excludeFrame) {
    if (!screen) return [];
    const results = [];
    screen.frames.forEach((f, fIdx) => {
      if (f === excludeFrame) return;
      f.layers.forEach((l, lIdx) => {
        if (l.global) results.push({ layer: l, frameIndex: fIdx, layerIndex: lIdx });
      });
    });
    return results;
  }

  /**
   * Evaluate interpolated transform (x, y, scale, rotation) for a layer at a discrete or fractional framePos.
   * @param {object} layer
   * @param {number} framePos
   * @return {{x: number, y: number, scale: number, rotation: number, hasKeyframe: boolean, easing: string}}
   */
  evaluateLayerTransform(layer, framePos) {
    const kfs = Array.isArray(layer?.keyframes) ? layer.keyframes : [];
    if (kfs.length === 0) {
      return { x: 0, y: 0, scale: 100, rotation: 0, hasKeyframe: false, easing: 'linear' };
    }
    const sorted = [...kfs].sort((a, b) => a.frameIndex - b.frameIndex);
    const exact = sorted.find((k) => Math.abs(k.frameIndex - framePos) < 1e-4);
    if (exact) {
      return {
        x: Number(exact.x) || 0,
        y: Number(exact.y) || 0,
        scale: Number(exact.scale) || 100,
        rotation: Number(exact.rotation) || 0,
        hasKeyframe: true,
        easing: exact.easing || 'linear',
      };
    }
    if (framePos <= sorted[0].frameIndex) {
      const k = sorted[0];
      return {
        x: Number(k.x) || 0,
        y: Number(k.y) || 0,
        scale: Number(k.scale) || 100,
        rotation: Number(k.rotation) || 0,
        hasKeyframe: false,
        easing: k.easing || 'linear',
      };
    }
    const last = sorted[sorted.length - 1];
    if (framePos >= last.frameIndex) {
      return {
        x: Number(last.x) || 0,
        y: Number(last.y) || 0,
        scale: Number(last.scale) || 100,
        rotation: Number(last.rotation) || 0,
        hasKeyframe: false,
        easing: last.easing || 'linear',
      };
    }

    let prev = sorted[0];
    let next = last;
    for (let i = 0; i < sorted.length - 1; i++) {
      if (sorted[i].frameIndex <= framePos && sorted[i + 1].frameIndex >= framePos) {
        prev = sorted[i];
        next = sorted[i + 1];
        break;
      }
    }
    const span = Math.max(1e-6, next.frameIndex - prev.frameIndex);
    let t = Math.max(0, Math.min(1, (framePos - prev.frameIndex) / span));
    if ((prev.easing || 'linear') === 'ease') {
      t = t * t * (3 - 2 * t);
    }
    const lerp = (a, b) => a + (b - a) * t;
    return {
      x: lerp(Number(prev.x) || 0, Number(next.x) || 0),
      y: lerp(Number(prev.y) || 0, Number(next.y) || 0),
      scale: lerp(Number(prev.scale) || 100, Number(next.scale) || 100),
      rotation: lerp(Number(prev.rotation) || 0, Number(next.rotation) || 0),
      hasKeyframe: false,
      easing: prev.easing || 'linear',
    };
  }

  /**
   * Draw a layer canvas onto ctx applying interpolated keyframe transform (x, y, scale, rotation).
   * @param {CanvasRenderingContext2D} ctx
   * @param {HTMLCanvasElement} srcCanvas
   * @param {{x: number, y: number, scale: number, rotation: number}} tr
   */
  drawTransformedLayer(ctx, srcCanvas, tr) {
    const isIdentity =
      Math.abs(tr.x) < 0.01 &&
      Math.abs(tr.y) < 0.01 &&
      Math.abs(tr.scale - 100) < 0.01 &&
      Math.abs(tr.rotation) < 0.01;
    if (isIdentity) {
      ctx.drawImage(srcCanvas, 0, 0);
      return;
    }
    const cx = this.width / 2;
    const cy = this.height / 2;
    const sc = Math.max(0.05, tr.scale / 100);
    const rad = (tr.rotation * Math.PI) / 180;
    ctx.save();
    ctx.translate(cx + tr.x, cy + tr.y);
    ctx.rotate(rad);
    ctx.scale(sc, sc);
    ctx.drawImage(srcCanvas, -cx, -cy);
    ctx.restore();
  }

  /**
   * Render an ordered array of layers with full Clipping Mask and Keyframe Transform support.
   * @param {Array<object>} layers
   * @param {CanvasRenderingContext2D} ctx
   * @param {Function|null} getLayerCanvasFn
   * @param {number} frameIndex
   */
  renderLayerStack(layers, ctx, getLayerCanvasFn = null, frameIndex = this.currentFrameIndex) {
    if (this.clipScratch.width !== this.width || this.clipScratch.height !== this.height) {
      resizeCanvas(this.clipScratch, this.width, this.height);
    }

    let baseCanvas = null;
    let baseTransform = null;
    let baseVisible = false;

    for (let i = 0; i < layers.length; i++) {
      const layer = layers[i];
      const srcCanvas = getLayerCanvasFn ? getLayerCanvasFn(layer, i) : layer.canvas;
      const tr = this.evaluateLayerTransform(layer, frameIndex);

      if (!layer.clipping) {
        baseCanvas = srcCanvas;
        baseTransform = tr;
        baseVisible = layer.visible && layer.opacity > 0;
        if (!baseVisible) continue;
        ctx.save();
        ctx.globalAlpha = layer.opacity;
        ctx.globalCompositeOperation = layer.blendMode || 'source-over';
        this.drawTransformedLayer(ctx, srcCanvas, tr);
        ctx.restore();
        continue;
      }

      // Clipped layer: mask by nearest non-clipped base layer below
      if (!layer.visible || layer.opacity <= 0) continue;
      if (!baseCanvas) {
        ctx.save();
        ctx.globalAlpha = layer.opacity;
        ctx.globalCompositeOperation = layer.blendMode || 'source-over';
        this.drawTransformedLayer(ctx, srcCanvas, tr);
        ctx.restore();
        continue;
      }
      if (!baseVisible) continue;

      const sctx = getCrispContext(this.clipScratch);
      sctx.clearRect(0, 0, this.width, this.height);
      sctx.save();
      sctx.globalCompositeOperation = 'source-over';
      sctx.globalAlpha = layer.opacity;
      this.drawTransformedLayer(sctx, srcCanvas, tr);
      sctx.globalCompositeOperation = 'destination-in';
      sctx.globalAlpha = 1;
      this.drawTransformedLayer(sctx, baseCanvas, baseTransform);
      sctx.restore();

      ctx.save();
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = layer.blendMode || 'source-over';
      ctx.drawImage(this.clipScratch, 0, 0);
      ctx.restore();
    }
  }

  /**
   * Render a composite of pinned global layers + all visible layers of a frame onto a target 2D context.
   * @param {object} frame
   * @param {CanvasRenderingContext2D} ctx
   * @param {boolean} fillWhiteBg
   * @param {object|null} screen
   * @param {boolean} includeGlobal
   * @param {number|null} frameIndexOverride
   */
  renderFrameObjToContext(frame, ctx, fillWhiteBg = false, screen = null, includeGlobal = true, frameIndexOverride = null) {
    if (!frame) return;
    const activeScreen = screen || this.getCurrentScreen();
    const frameIndex = frameIndexOverride !== null
      ? frameIndexOverride
      : (activeScreen ? Math.max(0, activeScreen.frames.indexOf(frame)) : this.currentFrameIndex);

    if (fillWhiteBg) {
      ctx.save();
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, this.width, this.height);
      ctx.restore();
    }
    if (includeGlobal && activeScreen) {
      const globals = this.getExternalGlobalLayers(activeScreen, frame);
      for (const { layer } of globals) {
        if (!layer.visible || layer.opacity <= 0) continue;
        const tr = this.evaluateLayerTransform(layer, frameIndex);
        ctx.save();
        ctx.globalAlpha = layer.opacity;
        ctx.globalCompositeOperation = layer.blendMode || 'source-over';
        this.drawTransformedLayer(ctx, layer.canvas, tr);
        ctx.restore();
      }
    }
    this.renderLayerStack(frame.layers, ctx, null, frameIndex);
  }

  /**
   * Render a frame by index from the active Screen onto a target 2D context.
   * @param {number} frameIndex
   * @param {CanvasRenderingContext2D} ctx
   * @param {boolean} fillWhiteBg
   * @param {boolean} includeGlobal
   */
  renderFrameToContext(frameIndex, ctx, fillWhiteBg = false, includeGlobal = true) {
    this.renderFrameObjToContext(this.frames[frameIndex], ctx, fillWhiteBg, this.getCurrentScreen(), includeGlobal);
  }

  /**
   * Draw authentic Japanese Animation Paper (Douga/Genga) layout guide with pegbar holes,
   * outer/action-safe/center frames, Screen Title, and CurrentFrame / TotalFrame counter.
   * @param {CanvasRenderingContext2D} ctx
   * @param {object|null} screen
   * @param {number} frameIndex
   */
  renderAnimTemplate(ctx, screen = null, frameIndex = this.currentFrameIndex) {
    const w = this.width;
    const h = this.height;
    const scaleUnit = Math.max(1, Math.min(w, h) / 720);
    const activeScreen = screen || this.getCurrentScreen();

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
    ctx.moveTo(fx + fw / 2, fy);
    ctx.lineTo(fx + fw / 2, fy + tickLen);
    ctx.moveTo(fx + fw / 2, fy + fh);
    ctx.lineTo(fx + fw / 2, fy + fh - tickLen);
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
    const screenTitle = activeScreen ? activeScreen.title : 'Screen 1';
    const totalFrames = activeScreen ? activeScreen.frames.length : this.frames.length;
    const curFrameNum = frameIndex + 1;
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

    const smallFont = Math.max(10, Math.round(scaleUnit * 11));
    ctx.font = `600 ${smallFont}px 'Consolas', monospace`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#52586e';
    ctx.fillText(`Alfnimator · ${this.fps}fps`, fx, fy + fh + Math.max(4, scaleUnit * 5));

    ctx.restore();
  }
}
