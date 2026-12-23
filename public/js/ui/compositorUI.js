// Compositor Mode UI Controller: Presets, Custom Presets, Scope, Sliders, Before/After Split
import {
  COMPOSITOR_PRESETS,
  DEFAULT_COMPOSITOR_CONFIG,
  applyCompositorToCanvas,
} from '../engine/compositor.js';
import { promptDialog, showToast } from './dialog.js';
import { t } from '../i18n.js';

const CUSTOM_PRESETS_KEY = 'alf_custom_compositor_presets';

export class CompositorUI {
  /**
   * @param {{onConfigChange: Function}} callbacks
   */
  constructor({ onConfigChange }) {
    this.onConfigChange = onConfigChange;
    this.project = null;
    this.isActive = false;
    this.scope = 'global'; // 'global' | 'screen'
    this.splitEnabled = false;
    this.splitRatio = 0.5;

    this.previewCanvas = document.getElementById('compPreviewCanvas');
    this.previewCtx = this.previewCanvas.getContext('2d');
    this.canvasWrap = document.getElementById('compCanvasWrap');
    this.splitLine = document.getElementById('compSplitLine');
    this.splitToggleBtn = document.getElementById('compSplitToggleBtn');
    this.hudInfo = document.getElementById('compHudInfo');

    this.presetsListEl = document.getElementById('compPresetsList');
    this.savePresetBtn = document.getElementById('compSavePresetBtn');
    this.scopeGlobalBtn = document.getElementById('compScopeGlobalBtn');
    this.scopeScreenBtn = document.getElementById('compScopeScreenBtn');
    this.enableBtn = document.getElementById('compEnableBtn');
    this.enableLabel = document.getElementById('compEnableLabel');
    this.resetBtn = document.getElementById('compResetBtn');
    this.grainAnimBtn = document.getElementById('compGrainAnimBtn');

    this.customPresets = this.loadCustomPresets();

    this.rawScratch = document.createElement('canvas');
    this.compScratch = document.createElement('canvas');

    this.sliderDefs = [
      { id: 'compBloomIntensity', valId: 'compValBloomIntensity', key: 'bloomIntensity', suffix: '%' },
      { id: 'compBloomRadius', valId: 'compValBloomRadius', key: 'bloomRadius', suffix: ' px' },
      { id: 'compBrightness', valId: 'compValBrightness', key: 'brightness', suffix: '%' },
      { id: 'compContrast', valId: 'compValContrast', key: 'contrast', suffix: '%' },
      { id: 'compSaturation', valId: 'compValSaturation', key: 'saturation', suffix: '%' },
      { id: 'compTemperature', valId: 'compValTemperature', key: 'temperature', suffix: '' },
      { id: 'compChromatic', valId: 'compValChromatic', key: 'chromatic', suffix: ' px' },
      { id: 'compGrain', valId: 'compValGrain', key: 'grain', suffix: '%' },
      { id: 'compVignette', valId: 'compValVignette', key: 'vignette', suffix: '%' },
      { id: 'compSoftFocus', valId: 'compValSoftFocus', key: 'softFocus', suffix: '' },
    ];

    this.bindEvents();
  }

  /**
   * Load user-created custom presets from localStorage.
   * @return {Array<{id: string, name: string, values: object}>}
   */
  loadCustomPresets() {
    try {
      const parsed = JSON.parse(localStorage.getItem(CUSTOM_PRESETS_KEY) || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  /**
   * Persist user-created custom presets to localStorage.
   */
  saveCustomPresets() {
    try {
      localStorage.setItem(CUSTOM_PRESETS_KEY, JSON.stringify(this.customPresets));
    } catch {
      // Ignore storage quota errors
    }
  }

  /**
   * Attach project model to CompositorUI.
   * @param {import('../engine/projectModel.js').ProjectModel} project
   */
  setProject(project) {
    this.project = project;
    if (!project) return;
    this.previewCanvas.width = project.width;
    this.previewCanvas.height = project.height;
    this.rawScratch.width = project.width;
    this.rawScratch.height = project.height;
    this.compScratch.width = project.width;
    this.compScratch.height = project.height;
    this.scope = project.getCurrentScreen()?.compositor ? 'screen' : 'global';
    this.syncControls();
    if (this.isActive) this.renderPreview();
  }

  /**
   * Get the mutable compositor config object for the active scope ('global' or 'screen').
   * @return {object|null}
   */
  getTargetConfig() {
    if (!this.project) return null;
    if (this.scope === 'screen') {
      const screen = this.project.getCurrentScreen();
      if (!screen) return this.project.compositor;
      if (!screen.compositor) {
        screen.compositor = { ...this.project.compositor };
      }
      return screen.compositor;
    }
    return this.project.compositor;
  }

  /**
   * Bind all UI buttons, sliders, and Before/After split line drag events.
   */
  bindEvents() {
    this.scopeGlobalBtn.addEventListener('click', () => {
      this.scope = 'global';
      this.syncControls();
      this.renderPreview();
    });

    this.scopeScreenBtn.addEventListener('click', () => {
      if (!this.project) return;
      this.scope = 'screen';
      const screen = this.project.getCurrentScreen();
      if (screen && !screen.compositor) {
        screen.compositor = { ...this.project.compositor };
        this.project.isDirty = true;
      }
      this.syncControls();
      this.renderPreview();
    });

    this.enableBtn.addEventListener('click', () => {
      const cfg = this.getTargetConfig();
      if (!cfg) return;
      cfg.enabled = !cfg.enabled;
      this.project.isDirty = true;
      this.syncControls();
      this.renderPreview();
      this.onConfigChange?.();
    });

    this.resetBtn.addEventListener('click', () => {
      const cfg = this.getTargetConfig();
      if (!cfg) return;
      Object.assign(cfg, { ...DEFAULT_COMPOSITOR_CONFIG });
      this.project.isDirty = true;
      this.syncControls();
      this.renderPreview();
      this.onConfigChange?.();
    });

    this.savePresetBtn.addEventListener('click', async () => {
      const cfg = this.getTargetConfig();
      if (!cfg) return;
      const name = await promptDialog({
        title: t('compSavePresetTitle'),
        label: t('compPresetNameLabel'),
        defaultValue: `Custom ${this.customPresets.length + 1}`,
        confirmLabel: t('saveBtn'),
      });
      if (!name) return;
      const presetId = `custom_${Date.now()}`;
      const snapshot = { ...DEFAULT_COMPOSITOR_CONFIG, ...cfg, enabled: true };
      delete snapshot.preset;
      this.customPresets.push({ id: presetId, name, values: snapshot });
      this.saveCustomPresets();
      cfg.preset = presetId;
      this.syncControls();
      showToast(t('compPresetSavedToast', { name }), 'fa-solid fa-wand-magic-sparkles');
    });

    this.grainAnimBtn.addEventListener('click', () => {
      const cfg = this.getTargetConfig();
      if (!cfg) return;
      cfg.grainAnimated = !cfg.grainAnimated;
      this.project.isDirty = true;
      this.syncControls();
      this.renderPreview();
      this.onConfigChange?.();
    });

    for (const def of this.sliderDefs) {
      const input = document.getElementById(def.id);
      input.addEventListener('input', () => {
        const cfg = this.getTargetConfig();
        if (!cfg) return;
        cfg[def.key] = Number(input.value);
        cfg.enabled = true;
        cfg.preset = 'custom';
        this.project.isDirty = true;
        this.syncControls();
        this.renderPreview();
        this.onConfigChange?.();
      });
    }

    this.splitToggleBtn.addEventListener('click', () => {
      this.splitEnabled = !this.splitEnabled;
      this.splitToggleBtn.classList.toggle('active', this.splitEnabled);
      this.splitLine.classList.toggle('hidden', !this.splitEnabled);
      this.splitLine.style.left = `${this.splitRatio * 100}%`;
      this.renderPreview();
    });

    // Draggable Before / After divider
    let draggingSplit = false;
    const updateSplitFromClientX = (clientX) => {
      const rect = this.canvasWrap.getBoundingClientRect();
      if (rect.width <= 0) return;
      this.splitRatio = Math.max(0.05, Math.min(0.95, (clientX - rect.left) / rect.width));
      this.splitLine.style.left = `${this.splitRatio * 100}%`;
      this.renderPreview();
    };

    this.splitLine.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      draggingSplit = true;
      this.splitLine.setPointerCapture(e.pointerId);
    });
    this.splitLine.addEventListener('pointermove', (e) => {
      if (!draggingSplit) return;
      updateSplitFromClientX(e.clientX);
    });
    this.splitLine.addEventListener('pointerup', () => {
      draggingSplit = false;
    });
  }

  /**
   * Render preset cards and synchronize all control values with the active compositor config.
   */
  syncControls() {
    if (!this.project) return;
    const screen = this.project.getCurrentScreen();
    const cfg = this.scope === 'screen' && screen?.compositor
      ? screen.compositor
      : this.project.compositor;

    this.scopeGlobalBtn.classList.toggle('active', this.scope === 'global');
    this.scopeScreenBtn.classList.toggle('active', this.scope === 'screen');

    this.enableBtn.classList.toggle('active', Boolean(cfg.enabled));
    this.enableLabel.textContent = cfg.enabled ? t('compOnLabel') : t('compOffLabel');
    this.grainAnimBtn.classList.toggle('active', Boolean(cfg.grainAnimated));

    for (const def of this.sliderDefs) {
      const input = document.getElementById(def.id);
      const valEl = document.getElementById(def.valId);
      const val = cfg[def.key] ?? DEFAULT_COMPOSITOR_CONFIG[def.key];
      input.value = val;
      valEl.textContent = `${val}${def.suffix}`;
    }

    // Render Built-in + Custom User Preset Cards
    this.presetsListEl.innerHTML = '';
    for (const preset of Object.values(COMPOSITOR_PRESETS)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'comp-preset-card';
      if (cfg.preset === preset.id) btn.classList.add('active');
      btn.innerHTML = `<div class="comp-preset-main"><i class="${preset.icon}"></i><span></span></div>`;
      btn.querySelector('span').textContent = t(preset.labelKey);
      btn.addEventListener('click', () => {
        const target = this.getTargetConfig();
        if (!target) return;
        Object.assign(target, { ...DEFAULT_COMPOSITOR_CONFIG, ...preset.values, preset: preset.id });
        this.project.isDirty = true;
        this.syncControls();
        this.renderPreview();
        this.onConfigChange?.();
      });
      this.presetsListEl.appendChild(btn);
    }

    for (let i = 0; i < this.customPresets.length; i++) {
      const cp = this.customPresets[i];
      const card = document.createElement('div');
      card.className = 'comp-preset-card';
      if (cfg.preset === cp.id) card.classList.add('active');

      const main = document.createElement('div');
      main.className = 'comp-preset-main';
      main.innerHTML = '<i class="fa-solid fa-star"></i><span></span>';
      main.querySelector('span').textContent = cp.name;

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'comp-preset-del';
      delBtn.title = t('deleteBtn');
      delBtn.innerHTML = '<i class="fa-solid fa-xmark"></i>';
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.customPresets.splice(i, 1);
        this.saveCustomPresets();
        this.syncControls();
        showToast(t('compPresetDeletedToast'), 'fa-regular fa-trash-can', 1600);
      });

      card.addEventListener('click', () => {
        const target = this.getTargetConfig();
        if (!target) return;
        Object.assign(target, { ...DEFAULT_COMPOSITOR_CONFIG, ...cp.values, preset: cp.id });
        this.project.isDirty = true;
        this.syncControls();
        this.renderPreview();
        this.onConfigChange?.();
      });

      card.append(main, delBtn);
      this.presetsListEl.appendChild(card);
    }
  }

  /**
   * Render current frame into Compositor preview canvas (with optional Before/After split).
   */
  renderPreview() {
    if (!this.project || !this.isActive) return;
    const w = this.project.width;
    const h = this.project.height;
    const screen = this.project.getCurrentScreen();
    const frameIdx = this.project.currentFrameIndex;

    if (this.previewCanvas.width !== w || this.previewCanvas.height !== h) {
      this.previewCanvas.width = w;
      this.previewCanvas.height = h;
      this.rawScratch.width = w;
      this.rawScratch.height = h;
      this.compScratch.width = w;
      this.compScratch.height = h;
    }

    // 1. Render raw composite of current frame (including global pinned layers & optional Japanese layout)
    const rctx = this.rawScratch.getContext('2d');
    rctx.fillStyle = '#ffffff';
    rctx.fillRect(0, 0, w, h);
    const evalPos = (this.project.smoothKeyframes && typeof this.project.playbackFrameFloat === 'number')
      ? this.project.playbackFrameFloat
      : frameIdx;
    const frameObj = screen?.frames?.[frameIdx];
    if (frameObj) {
      this.project.renderFrameObjToContext(frameObj, rctx, false, screen, true, evalPos);
    }
    if (this.project.showAnimTemplate) {
      this.project.renderAnimTemplate(rctx, screen, frameIdx);
    }

    // 2. Render composited result
    const cfg = this.project.getEffectiveCompositor(screen);
    const cctx = this.compScratch.getContext('2d');
    cctx.clearRect(0, 0, w, h);
    applyCompositorToCanvas(this.rawScratch, cctx, cfg, frameIdx);

    // 3. Draw to visible preview canvas (full or Before/After split)
    this.previewCtx.clearRect(0, 0, w, h);
    if (this.splitEnabled) {
      const splitX = Math.round(w * this.splitRatio);
      // Left side: Before (Raw)
      this.previewCtx.save();
      this.previewCtx.beginPath();
      this.previewCtx.rect(0, 0, splitX, h);
      this.previewCtx.clip();
      this.previewCtx.drawImage(this.rawScratch, 0, 0);
      this.previewCtx.restore();

      // Right side: After (Composited)
      this.previewCtx.save();
      this.previewCtx.beginPath();
      this.previewCtx.rect(splitX, 0, w - splitX, h);
      this.previewCtx.clip();
      this.previewCtx.drawImage(this.compScratch, 0, 0);
      this.previewCtx.restore();
    } else {
      this.previewCtx.drawImage(this.compScratch, 0, 0);
    }

    this.hudInfo.textContent = `${screen?.title || 'Screen 1'} · Frame ${frameIdx + 1}/${this.project.frames.length}`;
  }
}
