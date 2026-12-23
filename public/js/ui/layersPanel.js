// Right Sidebar: Per-Frame Layers Management UI
import { createCustomSelect, promptDialog, showToast } from './dialog.js';
import { cloneCanvas, uid, resizeCanvas } from '../engine/projectModel.js';
import { t } from '../i18n.js';

const BLEND_MODES = [
  { value: 'source-over', label: 'Normal' },
  { value: 'multiply', label: 'Multiply' },
  { value: 'screen', label: 'Screen' },
  { value: 'overlay', label: 'Overlay' },
  { value: 'darken', label: 'Darken' },
  { value: 'lighten', label: 'Lighten' },
];

export class LayersPanelUI {
  /**
   * @param {{onLayersChange: Function}} callbacks
   */
  constructor({ onLayersChange }) {
    this.onLayersChange = onLayersChange;
    this.project = null;
    this.draggedLayerIndex = null;

    this.titleEl = document.getElementById('layersPanelTitle');
    this.listEl = document.getElementById('layersList');
    this.opacitySlider = document.getElementById('layerOpacitySlider');
    this.opacityVal = document.getElementById('layerOpacityVal');
    this.blendWrap = document.getElementById('layerBlendSelectWrap');
    this.imageFileInput = document.getElementById('layerImageFileInput');
    this.lockAlphaBtn = document.getElementById('lockAlphaLayerBtn');
    this.clipLayerBtn = document.getElementById('clipLayerBtn');

    // Keyframe controls
    this.kfTargetLayerId = null; // Allows keyframing a pinned (global) layer on any frame without leaving it
    this.kfTargetBadge = document.getElementById('kfTargetBadge');
    this.kfToggleBtn = document.getElementById('kfToggleBtn');
    this.kfToggleLabel = document.getElementById('kfToggleLabel');
    this.kfPrevBtn = document.getElementById('kfPrevBtn');
    this.kfNextBtn = document.getElementById('kfNextBtn');
    this.kfEasingBtn = document.getElementById('kfEasingBtn');
    this.kfSmoothBtn = document.getElementById('kfSmoothBtn');
    this.kfResetBtn = document.getElementById('kfResetBtn');
    this.kfSliderX = document.getElementById('kfSliderX');
    this.kfSliderY = document.getElementById('kfSliderY');
    this.kfSliderScale = document.getElementById('kfSliderScale');
    this.kfSliderRot = document.getElementById('kfSliderRot');
    this.kfValX = document.getElementById('kfValX');
    this.kfValY = document.getElementById('kfValY');
    this.kfValScale = document.getElementById('kfValScale');
    this.kfValRot = document.getElementById('kfValRot');

    this.blendSelect = createCustomSelect({
      options: BLEND_MODES,
      value: 'source-over',
      onChange: (val) => {
        const layer = this.project?.getActiveLayer();
        if (!layer) return;
        layer.blendMode = val;
        this.project.isDirty = true;
        this.onLayersChange();
      },
    });
    this.blendWrap.appendChild(this.blendSelect.element);

    this.bindEvents();
  }

  /**
   * Attach project model to LayersPanelUI.
   * @param {import('../engine/projectModel.js').ProjectModel} project
   */
  setProject(project) {
    this.project = project;
    this.kfTargetLayerId = null;
    this.render();
  }

  /**
   * Resolve the layer currently targeted by the Keyframe panel (either a selected pinned layer or the active layer).
   * @return {object|null}
   */
  getKeyframeTargetLayer() {
    if (!this.project) return null;
    const screen = this.project.getCurrentScreen();
    if (this.kfTargetLayerId && screen) {
      for (const f of screen.frames) {
        const found = f.layers.find((l) => l.id === this.kfTargetLayerId && l.global);
        if (found) return found;
      }
      this.kfTargetLayerId = null;
    }
    return this.project.getActiveLayer();
  }

  /**
   * Insert or update a keyframe at currentFrameIndex on the targeted layer.
   * @param {object} patch
   */
  upsertCurrentKeyframe(patch = {}) {
    const layer = this.getKeyframeTargetLayer();
    if (!layer || !this.project) return;
    if (!Array.isArray(layer.keyframes)) layer.keyframes = [];
    const fi = this.project.currentFrameIndex;
    const evalTr = this.project.evaluateLayerTransform(layer, fi);
    let existing = layer.keyframes.find((k) => k.frameIndex === fi);
    if (!existing) {
      existing = {
        frameIndex: fi,
        x: Math.round(evalTr.x),
        y: Math.round(evalTr.y),
        scale: Math.round(evalTr.scale),
        rotation: Math.round(evalTr.rotation),
        easing: evalTr.easing || 'linear',
      };
      layer.keyframes.push(existing);
      layer.keyframes.sort((a, b) => a.frameIndex - b.frameIndex);
    }
    Object.assign(existing, patch);
    this.project.isDirty = true;
    this.syncKeyframeUI();
    this.onLayersChange();
  }

  /**
   * Synchronize Keyframe sliders, diamond active state, and easing toggle with the targeted layer at currentFrameIndex.
   */
  syncKeyframeUI() {
    const layer = this.getKeyframeTargetLayer();
    if (!layer || !this.project) return;
    const fi = this.project.currentFrameIndex;
    const tr = this.project.evaluateLayerTransform(layer, fi);
    this.project._activeKeyframeLayer = layer;

    this.kfTargetBadge.textContent = layer.name;
    this.kfTargetBadge.title = layer.name;
    this.kfToggleBtn.classList.toggle('active', tr.hasKeyframe);
    this.kfToggleLabel.textContent = tr.hasKeyframe ? t('kfRemoveBtn') : t('kfAddBtn');
    this.kfEasingBtn.classList.toggle('active', tr.easing === 'ease');
    if (this.kfSmoothBtn) {
      this.kfSmoothBtn.classList.toggle('active', this.project.smoothKeyframes !== false);
    }

    const x = Math.round(tr.x);
    const y = Math.round(tr.y);
    const sc = Math.round(tr.scale);
    const rot = Math.round(tr.rotation);

    this.kfSliderX.value = Math.max(-1000, Math.min(1000, x));
    this.kfSliderY.value = Math.max(-1000, Math.min(1000, y));
    this.kfSliderScale.value = Math.max(10, Math.min(300, sc));
    this.kfSliderRot.value = Math.max(-360, Math.min(360, rot));

    this.kfValX.textContent = `${x}`;
    this.kfValY.textContent = `${y}`;
    this.kfValScale.textContent = `${sc}%`;
    this.kfValRot.textContent = `${rot}°`;
  }

  /**
   * Bind layer toolbar buttons and opacity slider.
   */
  bindEvents() {
    this.opacitySlider.addEventListener('input', () => {
      const layer = this.project?.getActiveLayer();
      if (!layer) return;
      const pct = Number(this.opacitySlider.value);
      layer.opacity = pct / 100;
      this.opacityVal.textContent = `${pct}%`;
      this.project.isDirty = true;
      this.onLayersChange();
    });

    document.getElementById('addLayerBtn').addEventListener('click', () => {
      if (!this.project) return;
      this.project.pushUndo(this.project.captureSnapshot('full'));
      const frame = this.project.getCurrentFrame();
      const newLayer = this.project.createBlankLayer(`Layer ${frame.layers.length + 1}`);
      frame.layers.splice(this.project.activeLayerIndex + 1, 0, newLayer);
      this.project.activeLayerIndex += 1;
      this.render();
      this.onLayersChange();
    });

    document.getElementById('importLayerImgBtn').addEventListener('click', () => {
      if (!this.project) return;
      this.imageFileInput.value = '';
      this.imageFileInput.click();
    });

    this.imageFileInput.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file || !this.project) return;
      this.importImageFileToLayer(file);
    });

    document.getElementById('dupLayerBtn').addEventListener('click', () => {
      if (!this.project) return;
      const layer = this.project.getActiveLayer();
      if (!layer) return;
      this.project.pushUndo(this.project.captureSnapshot('full'));
      const frame = this.project.getCurrentFrame();
      const copy = {
        id: uid('layer'),
        name: `${layer.name} Copy`,
        visible: layer.visible,
        opacity: layer.opacity,
        blendMode: layer.blendMode,
        global: false,
        lockAlpha: Boolean(layer.lockAlpha),
        clipping: Boolean(layer.clipping),
        _cachedDataUrl: layer._cachedDataUrl,
        dirty: Boolean(layer.dirty),
        canvas: cloneCanvas(layer.canvas),
      };
      frame.layers.splice(this.project.activeLayerIndex + 1, 0, copy);
      this.project.activeLayerIndex += 1;
      this.render();
      this.onLayersChange();
    });

    document.getElementById('mergeLayerBtn').addEventListener('click', () => {
      if (!this.project) return;
      const frame = this.project.getCurrentFrame();
      if (this.project.activeLayerIndex <= 0) {
        showToast(t('noLayerBelowToast'), 'fa-solid fa-circle-info');
        return;
      }
      this.project.pushUndo(this.project.captureSnapshot('full'));
      const top = frame.layers[this.project.activeLayerIndex];
      const below = frame.layers[this.project.activeLayerIndex - 1];
      const bctx = below.canvas.getContext('2d');
      bctx.save();
      bctx.globalAlpha = top.opacity;
      bctx.globalCompositeOperation = top.blendMode || 'source-over';
      bctx.drawImage(top.canvas, 0, 0);
      bctx.restore();
      below.dirty = true;
      frame.layers.splice(this.project.activeLayerIndex, 1);
      this.project.activeLayerIndex -= 1;
      this.render();
      this.onLayersChange();
    });

    this.lockAlphaBtn.addEventListener('click', () => {
      const layer = this.project?.getActiveLayer();
      if (!layer) return;
      layer.lockAlpha = !layer.lockAlpha;
      this.project.isDirty = true;
      this.render();
      showToast(
        layer.lockAlpha ? t('alphaLockedToast', { name: layer.name }) : t('alphaUnlockedToast', { name: layer.name }),
        'fa-solid fa-lock',
        1600
      );
    });

    this.clipLayerBtn.addEventListener('click', () => {
      const layer = this.project?.getActiveLayer();
      if (!layer) return;
      if (this.project.activeLayerIndex === 0 && !layer.clipping) {
        showToast(t('noLayerBelowClipToast'), 'fa-solid fa-circle-info');
        return;
      }
      layer.clipping = !layer.clipping;
      this.project.isDirty = true;
      this.render();
      this.onLayersChange();
      showToast(
        layer.clipping ? t('layerClippedToast', { name: layer.name }) : t('layerUnclippedToast', { name: layer.name }),
        'fa-solid fa-crop-simple',
        1600
      );
    });

    // Keyframe Animation Controls
    this.kfToggleBtn.addEventListener('click', () => {
      const layer = this.getKeyframeTargetLayer();
      if (!layer || !this.project) return;
      if (!Array.isArray(layer.keyframes)) layer.keyframes = [];
      const fi = this.project.currentFrameIndex;
      const idx = layer.keyframes.findIndex((k) => k.frameIndex === fi);
      this.project.pushUndo(this.project.captureSnapshot('full'));
      if (idx >= 0) {
        layer.keyframes.splice(idx, 1);
        showToast(t('kfRemovedToast', { frame: fi + 1 }), 'fa-solid fa-diamond', 1400);
      } else {
        const evalTr = this.project.evaluateLayerTransform(layer, fi);
        layer.keyframes.push({
          frameIndex: fi,
          x: Math.round(evalTr.x),
          y: Math.round(evalTr.y),
          scale: Math.round(evalTr.scale),
          rotation: Math.round(evalTr.rotation),
          easing: evalTr.easing || 'linear',
        });
        layer.keyframes.sort((a, b) => a.frameIndex - b.frameIndex);
        showToast(t('kfAddedToast', { frame: fi + 1 }), 'fa-solid fa-diamond', 1400);
      }
      this.project.isDirty = true;
      this.syncKeyframeUI();
      this.onLayersChange();
    });

    this.kfPrevBtn.addEventListener('click', () => {
      const layer = this.getKeyframeTargetLayer();
      if (!layer || !this.project || !layer.keyframes?.length) return;
      const sorted = [...layer.keyframes].sort((a, b) => a.frameIndex - b.frameIndex);
      const prev = [...sorted].reverse().find((k) => k.frameIndex < this.project.currentFrameIndex);
      if (prev) {
        this.project.currentFrameIndex = prev.frameIndex;
        this.project.selectedFrameIndices = new Set([prev.frameIndex]);
        this.render();
        this.onLayersChange();
      }
    });

    this.kfNextBtn.addEventListener('click', () => {
      const layer = this.getKeyframeTargetLayer();
      if (!layer || !this.project || !layer.keyframes?.length) return;
      const sorted = [...layer.keyframes].sort((a, b) => a.frameIndex - b.frameIndex);
      const next = sorted.find((k) => k.frameIndex > this.project.currentFrameIndex);
      if (next) {
        this.project.currentFrameIndex = next.frameIndex;
        this.project.selectedFrameIndices = new Set([next.frameIndex]);
        this.render();
        this.onLayersChange();
      }
    });

    this.kfEasingBtn.addEventListener('click', () => {
      const layer = this.getKeyframeTargetLayer();
      if (!layer || !this.project) return;
      const tr = this.project.evaluateLayerTransform(layer, this.project.currentFrameIndex);
      const nextEasing = tr.easing === 'ease' ? 'linear' : 'ease';
      this.upsertCurrentKeyframe({ easing: nextEasing });
      showToast(nextEasing === 'ease' ? t('kfEaseOnToast') : t('kfLinearOnToast'), 'fa-solid fa-wave-square', 1400);
    });

    this.kfSmoothBtn?.addEventListener('click', () => {
      if (!this.project) return;
      this.project.smoothKeyframes = !this.project.smoothKeyframes;
      this.project.isDirty = true;
      this.syncKeyframeUI();
      showToast(
        this.project.smoothKeyframes ? t('kfSmoothOnToast') : t('kfSmoothOffToast'),
        'fa-solid fa-gauge-high',
        1600
      );
    });

    this.kfResetBtn.addEventListener('click', () => {
      this.project?.pushUndo(this.project.captureSnapshot('full'));
      this.upsertCurrentKeyframe({ x: 0, y: 0, scale: 100, rotation: 0 });
    });

    const bindKfSlider = (slider, key) => {
      slider.addEventListener('pointerdown', () => {
        this.project?.pushUndo(this.project.captureSnapshot('full'));
      });
      slider.addEventListener('input', () => {
        this.upsertCurrentKeyframe({ [key]: Number(slider.value) });
      });
    };
    bindKfSlider(this.kfSliderX, 'x');
    bindKfSlider(this.kfSliderY, 'y');
    bindKfSlider(this.kfSliderScale, 'scale');
    bindKfSlider(this.kfSliderRot, 'rotation');

    document.getElementById('delLayerBtn').addEventListener('click', () => {
      if (!this.project) return;
      const frame = this.project.getCurrentFrame();
      if (frame.layers.length <= 1) {
        showToast(t('minOneLayerToast'), 'fa-solid fa-circle-info');
        return;
      }
      this.project.pushUndo(this.project.captureSnapshot('full'));
      frame.layers.splice(this.project.activeLayerIndex, 1);
      this.project.activeLayerIndex = Math.max(0, this.project.activeLayerIndex - 1);
      this.render();
      this.onLayersChange();
    });
  }

  /**
   * Import an image file from File Explorer into a new layer, fitted and centered on canvas.
   * @param {File} file
   */
  importImageFileToLayer(file) {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        if (!this.project) return;
        this.project.pushUndo(this.project.captureSnapshot('full'));
        const cleanName = file.name.replace(/\.[^/.]+$/, '') || 'Image Layer';
        const newLayer = this.project.createBlankLayer(cleanName);
        const ctx = newLayer.canvas.getContext('2d');

        // Fit proportionally if larger than canvas, otherwise draw at 1:1 centered
        const scale = Math.min(1, this.project.width / img.width, this.project.height / img.height);
        const dw = img.width * scale;
        const dh = img.height * scale;
        const dx = (this.project.width - dw) / 2;
        const dy = (this.project.height - dh) / 2;
        ctx.drawImage(img, dx, dy, dw, dh);
        newLayer.dirty = true;

        const frame = this.project.getCurrentFrame();
        frame.layers.splice(this.project.activeLayerIndex + 1, 0, newLayer);
        this.project.activeLayerIndex += 1;
        this.render();
        this.onLayersChange();
        showToast(t('imageImportedToast', { name: cleanName }), 'fa-regular fa-image');
      };
      img.onerror = () => {
        showToast(t('errInvalidImage'), 'fa-solid fa-triangle-exclamation');
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  /**
   * Render layers list for the current frame (top layer shown first).
   */
  render() {
    if (!this.project) return;
    const frame = this.project.getCurrentFrame();
    if (!frame) return;

    this.titleEl.textContent = t('layersTitle', { n: this.project.currentFrameIndex + 1 });

    const activeLayer = this.project.getActiveLayer();
    if (activeLayer) {
      const pct = Math.round(activeLayer.opacity * 100);
      this.opacitySlider.value = pct;
      this.opacityVal.textContent = `${pct}%`;
      this.blendSelect.setValue(activeLayer.blendMode || 'source-over');
      this.lockAlphaBtn.classList.toggle('active', Boolean(activeLayer.lockAlpha));
      this.clipLayerBtn.classList.toggle('active', Boolean(activeLayer.clipping));
    }

    this.listEl.innerHTML = '';

    for (let i = frame.layers.length - 1; i >= 0; i--) {
      const layer = frame.layers[i];
      const item = document.createElement('div');
      item.className = 'layer-item';
      item.draggable = true;
      if (i === this.project.activeLayerIndex) item.classList.add('active');
      if (layer.clipping) item.classList.add('clipped');

      const eyeBtn = document.createElement('button');
      eyeBtn.type = 'button';
      eyeBtn.className = 'paper-btn icon-sm ghost';
      eyeBtn.title = layer.visible ? t('hideLayerTooltip') : t('showLayerTooltip');
      eyeBtn.innerHTML = layer.visible
        ? '<i class="fa-regular fa-eye"></i>'
        : '<i class="fa-regular fa-eye-slash"></i>';
      eyeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        layer.visible = !layer.visible;
        this.project.isDirty = true;
        this.render();
        this.onLayersChange();
      });

      const pinBtn = document.createElement('button');
      pinBtn.type = 'button';
      pinBtn.className = `paper-btn icon-sm ${layer.global ? 'active' : 'ghost'}`;
      pinBtn.title = layer.global ? t('unpinLayerTooltip') : t('pinLayerTooltip');
      pinBtn.innerHTML = '<i class="fa-solid fa-thumbtack"></i>';
      pinBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        layer.global = !layer.global;
        this.project.isDirty = true;
        this.render();
        this.onLayersChange();
        showToast(
          layer.global ? t('layerPinnedToast', { name: layer.name }) : t('layerUnpinnedToast', { name: layer.name }),
          'fa-solid fa-thumbtack',
          1800
        );
      });

      const thumbWrap = document.createElement('div');
      thumbWrap.className = 'layer-thumb checkerboard';
      const thumbCanvas = document.createElement('canvas');
      resizeCanvas(thumbCanvas, 76, 52).drawImage(layer.canvas, 0, 0, 76, 52);
      thumbWrap.appendChild(thumbCanvas);

      const info = document.createElement('div');
      info.className = 'layer-info';
      const nameEl = document.createElement('div');
      nameEl.className = 'layer-name';
      nameEl.textContent = layer.name;
      nameEl.title = t('renameLayerHint');
      const metaEl = document.createElement('div');
      metaEl.className = 'layer-meta';
      const tags = [`${Math.round(layer.opacity * 100)}%`];
      if (layer.lockAlpha) tags.push('Alpha');
      if (layer.clipping) tags.push('Clip');
      metaEl.textContent = tags.join(' · ');
      info.append(nameEl, metaEl);

      item.addEventListener('click', () => {
        this.kfTargetLayerId = null;
        this.project.activeLayerIndex = i;
        this.render();
        this.onLayersChange();
      });

      item.addEventListener('dblclick', async (e) => {
        e.stopPropagation();
        const nextName = await promptDialog({
          title: t('renameLayerTitle'),
          label: t('renameLayerLabel'),
          defaultValue: layer.name,
        });
        if (nextName) {
          layer.name = nextName;
          this.project.isDirty = true;
          this.render();
        }
      });

      // Drag-and-drop layer reordering
      item.addEventListener('dragstart', (e) => {
        this.draggedLayerIndex = i;
        item.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
      });
      item.addEventListener('dragend', () => {
        this.draggedLayerIndex = null;
        item.classList.remove('dragging');
        this.listEl.querySelectorAll('.layer-item.drag-over').forEach((el) => el.classList.remove('drag-over'));
      });
      item.addEventListener('dragover', (e) => {
        e.preventDefault();
        if (this.draggedLayerIndex === null || this.draggedLayerIndex === i) return;
        item.classList.add('drag-over');
      });
      item.addEventListener('dragleave', () => {
        item.classList.remove('drag-over');
      });
      item.addEventListener('drop', (e) => {
        e.preventDefault();
        item.classList.remove('drag-over');
        if (this.draggedLayerIndex === null || this.draggedLayerIndex === i) return;
        this.project.pushUndo(this.project.captureSnapshot('full'));
        const [moved] = frame.layers.splice(this.draggedLayerIndex, 1);
        frame.layers.splice(i, 0, moved);
        this.project.activeLayerIndex = i;
        this.draggedLayerIndex = null;
        this.render();
        this.onLayersChange();
      });

      item.append(eyeBtn, thumbWrap, info, pinBtn);
      this.listEl.appendChild(item);
    }

    // Show pinned (global) layers from other frames in this Screen
    const externalGlobals = this.project.getExternalGlobalLayers(this.project.getCurrentScreen(), frame);
    if (externalGlobals.length > 0) {
      const divider = document.createElement('div');
      divider.className = 'layers-pinned-divider';
      divider.textContent = t('pinnedLayersHeader');
      this.listEl.appendChild(divider);

      for (const { layer, frameIndex, layerIndex } of externalGlobals) {
        const gItem = document.createElement('div');
        gItem.className = 'layer-item pinned-ref';
        gItem.title = t('jumpToPinnedLayerHint', { frame: frameIndex + 1 });

        const eyeBtn = document.createElement('button');
        eyeBtn.type = 'button';
        eyeBtn.className = 'paper-btn icon-sm ghost';
        eyeBtn.title = layer.visible ? t('hideLayerTooltip') : t('showLayerTooltip');
        eyeBtn.innerHTML = layer.visible
          ? '<i class="fa-regular fa-eye"></i>'
          : '<i class="fa-regular fa-eye-slash"></i>';
        eyeBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          layer.visible = !layer.visible;
          this.project.isDirty = true;
          this.render();
          this.onLayersChange();
        });

        const thumbWrap = document.createElement('div');
        thumbWrap.className = 'layer-thumb checkerboard';
        const thumbCanvas = document.createElement('canvas');
        resizeCanvas(thumbCanvas, 76, 52).drawImage(layer.canvas, 0, 0, 76, 52);
        thumbWrap.appendChild(thumbCanvas);

        const info = document.createElement('div');
        info.className = 'layer-info';
        const nameEl = document.createElement('div');
        nameEl.className = 'layer-name';
        nameEl.textContent = layer.name;
        const metaEl = document.createElement('div');
        metaEl.className = 'layer-meta';
        metaEl.textContent = `Frame #${frameIndex + 1} · ${Math.round(layer.opacity * 100)}%`;
        info.append(nameEl, metaEl);

        const kfSelectBtn = document.createElement('button');
        kfSelectBtn.type = 'button';
        kfSelectBtn.className = `paper-btn icon-sm ${this.kfTargetLayerId === layer.id ? 'active' : 'ghost'}`;
        kfSelectBtn.title = t('kfTargetPinnedTooltip');
        kfSelectBtn.innerHTML = '<i class="fa-solid fa-diamond" style="font-size:9px;"></i>';
        kfSelectBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.kfTargetLayerId = this.kfTargetLayerId === layer.id ? null : layer.id;
          this.render();
          this.onLayersChange();
        });

        const unpinBtn = document.createElement('button');
        unpinBtn.type = 'button';
        unpinBtn.className = 'paper-btn icon-sm active';
        unpinBtn.title = t('unpinLayerTooltip');
        unpinBtn.innerHTML = '<i class="fa-solid fa-thumbtack"></i>';
        unpinBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          layer.global = false;
          if (this.kfTargetLayerId === layer.id) this.kfTargetLayerId = null;
          this.project.isDirty = true;
          this.render();
          this.onLayersChange();
        });

        gItem.addEventListener('click', () => {
          this.kfTargetLayerId = null;
          this.project.currentFrameIndex = frameIndex;
          this.project.activeLayerIndex = layerIndex;
          this.project.selectedFrameIndices = new Set([frameIndex]);
          this.render();
          this.onLayersChange();
        });

        const gActions = document.createElement('div');
        gActions.style.display = 'flex';
        gActions.style.gap = '2px';
        gActions.append(kfSelectBtn, unpinBtn);

        gItem.append(eyeBtn, thumbWrap, info, gActions);
        this.listEl.appendChild(gItem);
      }
    }

    this.syncKeyframeUI();
  }
}
