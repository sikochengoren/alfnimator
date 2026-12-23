// Alfnimator v2026.12.20 - Main Application Controller
import * as api from './api.js';
import { getLang, setLang, t } from './i18n.js';
import {
  openModal,
  confirmDialog,
  promptDialog,
  createCustomSelect,
  showToast,
} from './ui/dialog.js';
import { ColorPickerUI } from './ui/colorPicker.js';
import { LayersPanelUI } from './ui/layersPanel.js';
import { TimelineUI } from './ui/timeline.js';
import { CompositorUI } from './ui/compositorUI.js';
import { EditingUI } from './ui/editingUI.js';
import { ProjectModel } from './engine/projectModel.js';
import { CanvasEngine } from './engine/canvasEngine.js';
import { BRUSH_PRESETS, renderBrushPreview } from './engine/brushes.js';
import { exportProjectToMp4, exportProjectToGif, downloadBlob } from './engine/exporter.js';
import { TimelapseRecorder, exportTimelapseToMp4 } from './engine/timelapse.js';
import { exportEditingToMp4 } from './engine/editingEngine.js';
import { bindShortcuts } from './shortcuts.js';

const homeView = document.getElementById('homeView');
const workspaceView = document.getElementById('workspaceView');
const projectListEl = document.getElementById('projectList');
const projectCountMeta = document.getElementById('projectCountMeta');
const themeToggleBtn = document.getElementById('themeToggleBtn');
const langToggleBtn = document.getElementById('langToggleBtn');
const openProjectFileInput = document.getElementById('openProjectFileInput');
const projectThumbFileInput = document.getElementById('projectThumbFileInput');
const homeGridViewBtn = document.getElementById('homeGridViewBtn');
const homeListViewBtn = document.getElementById('homeListViewBtn');
const projectsDirPathEl = document.getElementById('projectsDirPath');
const changeProjectsDirBtn = document.getElementById('changeProjectsDirBtn');

let activeProjectsDir = '';
let homeViewMode = localStorage.getItem('alfnimator_home_view') === 'list' ? 'list' : 'grid';
let pendingThumbProjectId = null;

const wsProjectNameEl = document.getElementById('wsProjectName');
const wsDirtyDot = document.getElementById('wsDirtyDot');
const timelapseToggleBtn = document.getElementById('timelapseToggleBtn');
const timelapseCountLabel = document.getElementById('timelapseCountLabel');
const animateMiddle = document.getElementById('animateMiddle');
const compositorMiddle = document.getElementById('compositorMiddle');
const editingView = document.getElementById('editingView');
const timelinePanelEl = document.getElementById('timelinePanel');
const resizerBottomEl = document.getElementById('resizerBottom');
const modeAnimateBtn = document.getElementById('modeAnimateBtn');
const modeCompositeBtn = document.getElementById('modeCompositeBtn');
const modeEditingBtn = document.getElementById('modeEditingBtn');

let workspaceMode = 'animate'; // 'animate' | 'composite' | 'editing'

const brushSizeSlider = document.getElementById('brushSizeSlider');
const brushSizeVal = document.getElementById('brushSizeVal');
const brushOpacitySlider = document.getElementById('brushOpacitySlider');
const brushOpacityVal = document.getElementById('brushOpacityVal');
const brushStabilizerSlider = document.getElementById('brushStabilizerSlider');
const brushStabilizerVal = document.getElementById('brushStabilizerVal');
const brushPreviewCanvas = document.getElementById('brushPreviewCanvas');
const railFlipBtn = document.getElementById('railFlipBtn');
const railTemplateBtn = document.getElementById('railTemplateBtn');
const brushListPanel = document.getElementById('brushListPanel');
const brushTaperBtn = document.getElementById('brushTaperBtn');
const hardEdgeThresholdRow = document.getElementById('hardEdgeThresholdRow');
const hardEdgeThresholdSlider = document.getElementById('hardEdgeThresholdSlider');
const hardEdgeThresholdVal = document.getElementById('hardEdgeThresholdVal');
const eraserHardEdgeRow = document.getElementById('eraserHardEdgeRow');
const eraserHardEdgeBtn = document.getElementById('eraserHardEdgeBtn');

const ctrlSections = {
  brush: document.getElementById('ctrlBrush'),
  eraser: document.getElementById('ctrlBrush'),
  bucket: document.getElementById('ctrlBucket'),
  lasso: document.getElementById('ctrlLasso'),
  move: document.getElementById('ctrlMove'),
  eyedropper: document.getElementById('ctrlEyedropper'),
  hand: document.getElementById('ctrlHand'),
};

const lassoHintText = document.getElementById('lassoHintText');
const lassoTransformControls = document.getElementById('lassoTransformControls');
const lassoScaleSlider = document.getElementById('lassoScaleSlider');
const lassoScaleVal = document.getElementById('lassoScaleVal');
const lassoRotSlider = document.getElementById('lassoRotSlider');
const lassoRotVal = document.getElementById('lassoRotVal');
const handZoomSlider = document.getElementById('handZoomSlider');
const handZoomVal = document.getElementById('handZoomVal');

let currentProject = null;

const timelapseRecorder = new TimelapseRecorder({
  onCountChange: (count) => {
    timelapseCountLabel.textContent = `TL: ${count}`;
  },
});

// Initialize Workspace Modules
const canvasEngine = new CanvasEngine({
  onCanvasMutated: () => {
    updateDirtyIndicator();
    layersPanel.render();
    timeline.render();
    timelapseRecorder.captureStep();
  },
  onEyedropperPick: (hex, keepCurrentTool = false) => {
    colorPicker.setColorHex(hex, true);
    if (!keepCurrentTool) selectTool('brush');
    showToast(t('pickedColorToast', { hex }), 'fa-solid fa-eye-dropper', 1400);
  },
  onTransformChange: (tr) => {
    syncLassoControlUI(tr);
  },
  onBucketSameLayerHint: () => {
    showBucketSameLayerHintOnce();
  },
});

const colorPicker = new ColorPickerUI({
  onColorChange: (hex) => {
    canvasEngine.color = hex;
    if (canvasEngine.activeTool === 'eraser' || canvasEngine.activeBrush === 'eraser') {
      selectBrush(canvasEngine.lastDrawBrush || 'pen');
    }
    updateBrushPreviewUI();
  },
  onTransparentSelect: () => {
    selectBrush('eraser');
  },
});

const layersPanel = new LayersPanelUI({
  onLayersChange: () => {
    updateDirtyIndicator();
    canvasEngine.invalidateOnionCache();
    canvasEngine.render();
    timeline.render();
    timelapseRecorder.captureStep();
  },
});

const compositorUI = new CompositorUI({
  onConfigChange: () => {
    updateDirtyIndicator();
  },
});

const editingUI = new EditingUI({
  onEditingChange: () => {
    updateDirtyIndicator();
  },
});

const timeline = new TimelineUI({
  onFrameChange: () => {
    if (canvasEngine.lassoTransform) canvasEngine.commitLassoTransform();
    updateDirtyIndicator();
    if (workspaceMode === 'composite') {
      if (!timeline.isPlaying) {
        compositorUI.syncControls();
      }
      compositorUI.renderPreview();
    } else {
      canvasEngine.render();
      if (!timeline.isPlaying) {
        layersPanel.render();
      }
    }
  },
  onPlayStateChange: (playing) => {
    if (playing && canvasEngine.lassoTransform) canvasEngine.commitLassoTransform();
    canvasEngine.isPlaying = playing;
    canvasEngine.syncBrushCursor();
    if (workspaceMode === 'composite') {
      compositorUI.renderPreview();
    } else {
      canvasEngine.render();
    }
  },
});

/**
 * Switch workspace between Animate, Composite, and Editing modes.
 * @param {string} mode
 */
function setWorkspaceMode(mode) {
  const next = mode === 'composite' || mode === 'editing' ? mode : 'animate';
  if (next !== 'animate' && canvasEngine.lassoTransform) {
    canvasEngine.commitLassoTransform();
  }
  if (workspaceMode === 'editing' && next !== 'editing') {
    editingUI.onLeaveMode();
  }
  if (next === 'editing') {
    timeline.stop();
  }

  workspaceMode = next;
  const isAnim = next === 'animate';
  const isComp = next === 'composite';
  const isEdit = next === 'editing';

  animateMiddle.classList.toggle('hidden', !isAnim);
  compositorMiddle.classList.toggle('hidden', !isComp);
  editingView.classList.toggle('hidden', !isEdit);
  timelinePanelEl.classList.toggle('hidden', isEdit);
  resizerBottomEl.classList.toggle('hidden', isEdit);

  modeAnimateBtn.classList.toggle('active', isAnim);
  modeCompositeBtn.classList.toggle('active', isComp);
  modeEditingBtn.classList.toggle('active', isEdit);
  compositorUI.isActive = isComp;

  if (isComp) {
    compositorUI.syncControls();
    compositorUI.renderPreview();
  } else if (isEdit) {
    editingUI.onEnterMode();
  } else {
    canvasEngine.render();
    layersPanel.render();
  }
}

/**
 * Apply and persist Light/Dark theme (default: light).
 * @param {string} theme
 */
function applyTheme(theme) {
  const next = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('alfnimator_theme', next);
  themeToggleBtn.innerHTML = next === 'dark'
    ? '<i class="fa-solid fa-sun"></i>'
    : '<i class="fa-solid fa-moon"></i>';
}

/**
 * Format ISO date string into readable date/time based on active language.
 * @param {string} iso
 * @return {string}
 */
function formatDate(iso) {
  try {
    const locale = getLang() === 'id' ? 'id-ID' : 'en-US';
    return new Date(iso).toLocaleString(locale, {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '-';
  }
}

/**
 * Initialize draggable panel resizers for Left Sidebar, Right Sidebar, and Bottom Timeline.
 */
function initPanelResizers() {
  const leftSidebar = document.getElementById('leftSidebar');
  const rightSidebar = document.getElementById('rightSidebar');
  const timelinePanel = document.getElementById('timelinePanel');
  const resizerLeft = document.getElementById('resizerLeft');
  const resizerRight = document.getElementById('resizerRight');
  const resizerBottom = document.getElementById('resizerBottom');

  const savedLeft = Number(localStorage.getItem('alf_panel_left'));
  const savedRight = Number(localStorage.getItem('alf_panel_right'));
  const savedBottom = Number(localStorage.getItem('alf_panel_bottom'));
  if (savedLeft >= 195 && savedLeft <= 480) leftSidebar.style.width = `${savedLeft}px`;
  if (savedRight >= 185 && savedRight <= 440) rightSidebar.style.width = `${savedRight}px`;
  if (savedBottom >= 156 && savedBottom <= 440) timelinePanel.style.height = `${savedBottom}px`;

  /**
   * Attach pointer drag resize handler to a resizer element.
   * @param {HTMLElement} handle
   * @param {Function} onMove
   * @param {Function} onEnd
   */
  const bindDrag = (handle, onMove, onEnd) => {
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      handle.classList.add('dragging');
      handle.setPointerCapture(e.pointerId);
      const startX = e.clientX;
      const startY = e.clientY;
      const initRect = handle.id === 'resizerLeft'
        ? leftSidebar.getBoundingClientRect()
        : handle.id === 'resizerRight'
          ? rightSidebar.getBoundingClientRect()
          : timelinePanel.getBoundingClientRect();

      const moveHandler = (ev) => onMove(ev.clientX - startX, ev.clientY - startY, initRect);
      const upHandler = () => {
        handle.classList.remove('dragging');
        handle.removeEventListener('pointermove', moveHandler);
        handle.removeEventListener('pointerup', upHandler);
        handle.removeEventListener('pointercancel', upHandler);
        if (onEnd) onEnd();
      };
      handle.addEventListener('pointermove', moveHandler);
      handle.addEventListener('pointerup', upHandler);
      handle.addEventListener('pointercancel', upHandler);
    });
  };

  bindDrag(
    resizerLeft,
    (dx, _dy, rect) => {
      const next = Math.max(195, Math.min(480, Math.round(rect.width + dx)));
      leftSidebar.style.width = `${next}px`;
    },
    () => localStorage.setItem('alf_panel_left', String(parseInt(leftSidebar.style.width, 10) || 274))
  );

  bindDrag(
    resizerRight,
    (dx, _dy, rect) => {
      const next = Math.max(185, Math.min(440, Math.round(rect.width - dx)));
      rightSidebar.style.width = `${next}px`;
    },
    () => localStorage.setItem('alf_panel_right', String(parseInt(rightSidebar.style.width, 10) || 248))
  );

  bindDrag(
    resizerBottom,
    (_dx, dy, rect) => {
      const next = Math.max(156, Math.min(440, Math.round(rect.height - dy)));
      timelinePanel.style.height = `${next}px`;
    },
    () => localStorage.setItem('alf_panel_bottom', String(parseInt(timelinePanel.style.height, 10) || 204))
  );
}

/**
 * Update unsaved indicator dot in workspace top bar and sync Electron window title/dirty state.
 */
function updateDirtyIndicator() {
  const dirty = Boolean(currentProject?.isDirty);
  wsDirtyDot.classList.toggle('hidden', !dirty);
  if (window.alfnimator) {
    window.alfnimator.setDirty(dirty, currentProject?.name || '');
    if (currentProject) {
      window.alfnimator.setTitle(`${currentProject.name}${dirty ? ' *' : ''} — Alfnimator`);
    } else {
      window.alfnimator.setTitle('Alfnimator');
    }
  }
}

/**
 * Show a one-time dismissible hint when bucket-filling on a layer that already contains line art.
 */
function showBucketSameLayerHintOnce() {
  const KEY = 'alf_bucket_same_layer_hint_dismissed';
  try {
    if (localStorage.getItem(KEY)) return;
  } catch {
    return;
  }
  if (document.getElementById('bucketSameLayerHintBanner')) return;

  const banner = document.createElement('div');
  banner.id = 'bucketSameLayerHintBanner';
  banner.className = 'paper-hint-banner';
  banner.innerHTML = `
    <i class="fa-solid fa-lightbulb" style="flex-shrink:0;"></i>
    <span style="flex:1;">${t('bucketSameLayerHint')}</span>
    <button type="button" class="paper-btn" style="padding:3px 9px;font-size:11px;flex-shrink:0;">${t('dismissBtn')}</button>
  `;
  banner.querySelector('button').addEventListener('click', () => {
    try {
      localStorage.setItem(KEY, '1');
    } catch {
      // Ignore storage errors
    }
    banner.remove();
  });
  document.body.appendChild(banner);
}

/**
 * Update brush control sliders & live preview canvas.
 */
function updateBrushPreviewUI() {
  brushSizeSlider.value = canvasEngine.brushSize;
  brushSizeVal.textContent = `${canvasEngine.brushSize} px`;
  const opPct = Math.round(canvasEngine.brushOpacity * 100);
  brushOpacitySlider.value = opPct;
  brushOpacityVal.textContent = `${opPct}%`;
  if (brushStabilizerSlider) {
    brushStabilizerSlider.value = canvasEngine.brushStabilizer;
    brushStabilizerVal.textContent = `${canvasEngine.brushStabilizer}%`;
  }
  if (brushTaperBtn) {
    brushTaperBtn.classList.toggle('active', canvasEngine.brushTaper);
  }

  const effectiveBrush = canvasEngine.activeTool === 'eraser' ? 'eraser' : canvasEngine.activeBrush;
  if (hardEdgeThresholdRow) {
    hardEdgeThresholdRow.classList.toggle('hidden', effectiveBrush !== 'hardEdge');
    hardEdgeThresholdSlider.value = canvasEngine.hardEdgeThreshold;
    hardEdgeThresholdVal.textContent = `${canvasEngine.hardEdgeThreshold}`;
  }
  if (eraserHardEdgeRow) {
    eraserHardEdgeRow.classList.toggle('hidden', effectiveBrush !== 'eraser');
    eraserHardEdgeBtn.classList.toggle('active', canvasEngine.eraserHardEdge);
  }

  renderBrushPreview(brushPreviewCanvas, {
    brushId: effectiveBrush,
    size: canvasEngine.brushSize,
    opacity: canvasEngine.brushOpacity,
    taper: canvasEngine.brushTaper,
    color: canvasEngine.color,
    hardEdgeThreshold: canvasEngine.hardEdgeThreshold,
    eraserHardEdge: canvasEngine.eraserHardEdge,
  });
  canvasEngine.syncBrushCursor();
}

/**
 * Sync Lasso Transform sliders and button visibility in the Left Sidebar.
 * @param {object|null} tr
 */
function syncLassoControlUI(tr) {
  if (!tr) {
    lassoHintText.classList.remove('hidden');
    lassoTransformControls.classList.add('hidden');
    return;
  }
  lassoHintText.classList.add('hidden');
  lassoTransformControls.classList.remove('hidden');
  const scalePct = Math.round(Math.abs(tr.scaleX) * 100);
  const rotDeg = Math.round(((tr.rotation * 180) / Math.PI) % 360);
  const normDeg = rotDeg > 180 ? rotDeg - 360 : (rotDeg < -180 ? rotDeg + 360 : rotDeg);
  lassoScaleSlider.value = Math.max(10, Math.min(350, scalePct));
  lassoScaleVal.textContent = `${scalePct}%`;
  lassoRotSlider.value = normDeg;
  lassoRotVal.textContent = `${normDeg}°`;
}

/**
 * Switch active tool on the far-left tool rail and swap Left Sidebar Tool Control panel.
 * @param {string} toolId
 */
function selectTool(toolId) {
  if (canvasEngine.activeTool !== toolId && canvasEngine.lassoTransform) {
    canvasEngine.commitLassoTransform();
  }
  canvasEngine.activeTool = toolId;
  if (toolId === 'eraser') {
    canvasEngine.activeBrush = 'eraser';
    colorPicker.setTransparentMode(true);
  } else if (toolId === 'brush') {
    if (canvasEngine.activeBrush === 'eraser') {
      canvasEngine.activeBrush = canvasEngine.lastDrawBrush || 'pen';
    }
    colorPicker.setTransparentMode(false);
  }

  document.querySelectorAll('#toolRail .tool-rail-btn[data-tool]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tool === toolId);
  });

  document.querySelectorAll('#brushList .brush-card').forEach((card) => {
    const isMatch = (toolId === 'brush' || toolId === 'eraser') && card.dataset.brush === canvasEngine.activeBrush;
    card.classList.toggle('active', isMatch);
  });

  // Show only the control panel for the active tool
  const activePanel = ctrlSections[toolId] || ctrlSections.brush;
  document.querySelectorAll('#toolControlPanel .tool-ctrl-section').forEach((sec) => {
    sec.classList.toggle('hidden', sec !== activePanel);
  });
  // Show Brush presets list when Brush or Eraser is active
  brushListPanel.classList.toggle('hidden', toolId !== 'brush' && toolId !== 'eraser');

  if (toolId === 'hand') {
    const zPct = Math.round(canvasEngine.zoom * 100);
    handZoomSlider.value = Math.max(15, Math.min(400, zPct));
    handZoomVal.textContent = `${zPct}%`;
  }

  canvasEngine.viewport.classList.toggle('panning', toolId === 'hand');
  canvasEngine.syncBrushCursor();
  updateBrushPreviewUI();
}

/**
 * Select a brush preset (Pencil, Pen, Airbrush, Crayon, Blur, or Eraser).
 * @param {string} brushId
 */
function selectBrush(brushId) {
  const preset = BRUSH_PRESETS[brushId];
  if (!preset) return;
  canvasEngine.activeBrush = brushId;
  if (!preset.isEraser) {
    canvasEngine.lastDrawBrush = brushId;
    selectTool('brush');
  } else {
    selectTool('eraser');
  }
}

/**
 * Compress an uploaded image File into a crisp 16:9-friendly custom thumbnail data URL (max 640px wide).
 * @param {File} file
 * @return {Promise<string>}
 */
function compressThumbnailFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, 640 / img.width);
        const w = Math.max(64, Math.round(img.width * scale));
        const h = Math.max(64, Math.round(img.height * scale));
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        c.getContext('2d').drawImage(img, 0, 0, w, h);
        resolve(c.toDataURL('image/webp', 0.82));
      };
      img.onerror = () => reject(new Error(t('errInvalidImage')));
      img.src = reader.result;
    };
    reader.onerror = () => reject(new Error(t('errInvalidImage')));
    reader.readAsDataURL(file);
  });
}

/**
 * Trigger encrypted .alf project save/export for sharing (uses native Save Dialog in Electron).
 * @param {object} proj
 */
async function shareProjectAlf(proj) {
  const safeName = String(proj.name || 'project').replace(/[^a-zA-Z0-9_-]/g, '_');
  if (window.alfnimator?.saveFile) {
    try {
      const res = await fetch(api.getShareAlfUrl(proj.id));
      if (!res.ok) throw new Error('Failed to export .alf');
      const blob = await res.blob();
      const saved = await downloadBlob(blob, `${safeName}.alf`, [
        { name: 'Alfnimator Project', extensions: ['alf'] },
      ]);
      if (saved) showToast(t('shareAlfToast', { name: proj.name }), 'fa-solid fa-share-nodes');
    } catch (err) {
      showToast(err.message || t('exportFailed'), 'fa-solid fa-triangle-exclamation');
    }
    return;
  }

  const a = document.createElement('a');
  a.href = api.getShareAlfUrl(proj.id);
  a.download = `${safeName}.alf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  showToast(t('shareAlfToast', { name: proj.name }), 'fa-solid fa-share-nodes');
}

/**
 * Load and render project list on the Homepage (Grid View default, or List View).
 */
async function refreshProjectList() {
  try {
    const cfg = await api.fetchAppConfig().catch(() => null);
    if (cfg?.projectsDir) {
      activeProjectsDir = cfg.projectsDir;
      projectsDirPathEl.textContent = activeProjectsDir;
      projectsDirPathEl.title = activeProjectsDir;
    }
    if (cfg?.version) {
      document.title = `Alfnimator — ${cfg.version}`;
      const footerVer = document.querySelector('.home-footer span');
      if (footerVer) footerVer.textContent = `Alfnimator ${cfg.version}`;
    }
    const projects = await api.fetchProjects();
    projectCountMeta.textContent = t('projectCount', { n: projects.length });
    projectListEl.classList.toggle('grid-view', homeViewMode === 'grid');
    homeGridViewBtn.classList.toggle('active', homeViewMode === 'grid');
    homeListViewBtn.classList.toggle('active', homeViewMode === 'list');
    projectListEl.innerHTML = '';

    if (projects.length === 0) {
      projectListEl.innerHTML = `
        <div class="empty-state">
          <i class="fa-solid fa-clapperboard"></i>
          <h3>${t('emptyTitle')}</h3>
          <p>${t('emptyDesc')}</p>
        </div>
      `;
      return;
    }

    for (const proj of projects) {
      if (homeViewMode === 'grid') {
        const card = document.createElement('div');
        card.className = 'project-grid-card';
        card.innerHTML = `
          <div class="project-card-thumb">
            ${proj.thumbnail
              ? `<img src="${proj.thumbnail}" alt="" />`
              : `<div class="project-thumb-placeholder"><i class="fa-regular fa-file-video"></i><span>${proj.width} × ${proj.height}</span></div>`}
            <button type="button" class="paper-btn icon-sm project-thumb-edit-btn" title="${t('setCustomThumbTooltip')}">
              <i class="fa-solid fa-camera"></i>
            </button>
          </div>
          <div class="project-card-body">
            <div class="project-card-title-row">
              <div class="project-item-name" style="font-size:15px;">
                <span></span>
              </div>
              <div class="project-item-actions">
                <button type="button" class="paper-btn icon-sm ghost share-proj-btn" title="${t('shareAlfTooltip')}">
                  <i class="fa-solid fa-share-nodes"></i>
                </button>
                <button type="button" class="paper-btn icon-sm ghost edit-proj-btn" title="${t('editProjectTooltip')}">
                  <i class="fa-regular fa-pen-to-square"></i>
                </button>
                <button type="button" class="paper-btn icon-sm ghost del-proj-btn" title="${t('deleteProjectTooltip')}">
                  <i class="fa-regular fa-trash-can"></i>
                </button>
              </div>
            </div>
            <div class="project-card-meta-row">
              <div style="display:flex;gap:5px;">
                <div class="project-badge">${proj.width}×${proj.height}</div>
                <div class="project-badge">${proj.fps} fps</div>
              </div>
              <div class="project-date"><i class="fa-regular fa-clock"></i> ${formatDate(proj.lastOpened)}</div>
            </div>
          </div>
        `;
        card.querySelector('.project-item-name span').textContent = proj.name;
        card.addEventListener('click', () => openProjectById(proj.id));
        card.querySelector('.project-thumb-edit-btn').addEventListener('click', (e) => {
          e.stopPropagation();
          pendingThumbProjectId = proj.id;
          projectThumbFileInput.value = '';
          projectThumbFileInput.click();
        });
        card.querySelector('.share-proj-btn').addEventListener('click', (e) => {
          e.stopPropagation();
          shareProjectAlf(proj);
        });
        card.querySelector('.edit-proj-btn').addEventListener('click', (e) => {
          e.stopPropagation();
          openEditProjectDialog(proj);
        });
        card.querySelector('.del-proj-btn').addEventListener('click', async (e) => {
          e.stopPropagation();
          const ok = await confirmDialog({
            title: t('deleteProjectTitle'),
            message: t('deleteProjectMsg', { name: proj.name }),
            confirmLabel: t('deleteBtn'),
          });
          if (!ok) return;
          await api.deleteProject(proj.id);
          showToast(t('projectDeleted'), 'fa-regular fa-trash-can');
          refreshProjectList();
        });
        projectListEl.appendChild(card);
        continue;
      }

      const item = document.createElement('div');
      item.className = 'project-list-item';
      item.innerHTML = `
        <div class="project-item-name">
          <i class="fa-regular fa-file-video"></i>
          <span></span>
        </div>
        <div class="project-badge"><i class="fa-solid fa-expand"></i> ${proj.width} × ${proj.height}</div>
        <div class="project-badge"><i class="fa-solid fa-gauge-high"></i> ${proj.fps} fps</div>
        <div class="project-date"><i class="fa-regular fa-clock"></i> ${formatDate(proj.lastOpened)}</div>
        <div class="project-item-actions">
          <button type="button" class="paper-btn icon-sm ghost share-proj-btn" title="${t('shareAlfTooltip')}">
            <i class="fa-solid fa-share-nodes"></i>
          </button>
          <button type="button" class="paper-btn icon-sm ghost edit-proj-btn" title="${t('editProjectTooltip')}">
            <i class="fa-regular fa-pen-to-square"></i>
          </button>
          <button type="button" class="paper-btn icon-sm ghost del-proj-btn" title="${t('deleteProjectTooltip')}">
            <i class="fa-regular fa-trash-can"></i>
          </button>
        </div>
      `;
      item.querySelector('.project-item-name span').textContent = proj.name;

      item.addEventListener('click', () => openProjectById(proj.id));
      item.querySelector('.share-proj-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        shareProjectAlf(proj);
      });
      item.querySelector('.edit-proj-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        openEditProjectDialog(proj);
      });
      item.querySelector('.del-proj-btn').addEventListener('click', async (e) => {
        e.stopPropagation();
        const ok = await confirmDialog({
          title: t('deleteProjectTitle'),
          message: t('deleteProjectMsg', { name: proj.name }),
          confirmLabel: t('deleteBtn'),
        });
        if (!ok) return;
        await api.deleteProject(proj.id);
        showToast(t('projectDeleted'), 'fa-regular fa-trash-can');
        refreshProjectList();
      });

      projectListEl.appendChild(item);
    }
  } catch (err) {
    showToast(err.message || t('errLoadProjects'), 'fa-solid fa-triangle-exclamation');
  }
}

/**
 * Open a project by ID and switch into Canvas Workspace view.
 * @param {string} id
 */
async function openProjectById(id) {
  try {
    const raw = await api.loadProject(id);
    await enterWorkspace(raw);
  } catch (err) {
    showToast(err.message || t('errOpenProject'), 'fa-solid fa-triangle-exclamation');
  }
}

/**
 * Hydrate ProjectModel and display the Canvas Workspace.
 * @param {object} rawProject
 */
async function enterWorkspace(rawProject) {
  currentProject = await ProjectModel.fromJSON(rawProject);
  wsProjectNameEl.textContent = currentProject.name;
  updateDirtyIndicator();

  homeView.classList.add('hidden');
  workspaceView.classList.remove('hidden');

  colorPicker.setPalette(currentProject.palette, (nextPalette) => {
    currentProject.palette = nextPalette;
    currentProject.isDirty = true;
    updateDirtyIndicator();
  });

  canvasEngine.loadProject(currentProject);
  layersPanel.setProject(currentProject);
  timeline.setProject(currentProject);
  compositorUI.setProject(currentProject);
  editingUI.setProject(currentProject);
  setWorkspaceMode('animate');
  timelapseRecorder.attachProject(currentProject);
  timelapseToggleBtn.classList.toggle('active', Boolean(currentProject.timelapseEnabled));
  selectBrush('pen');
  railFlipBtn.classList.remove('active');
  railTemplateBtn.classList.toggle('active', Boolean(currentProject.showAnimTemplate));
}

/**
 * Save active project to Bun backend disk storage.
 */
async function saveCurrentProject() {
  if (!currentProject) return;
  try {
    await api.saveProject(currentProject.id, currentProject.toJSON());
    currentProject.isDirty = false;
    updateDirtyIndicator();
    showToast(t('projectSaved'), 'fa-regular fa-floppy-disk');
  } catch (err) {
    showToast(err.message || t('errSaveProject'), 'fa-solid fa-triangle-exclamation');
  }
}

/**
 * Close workspace and return to Homepage (prompts with custom dialog if unsaved).
 */
async function closeWorkspace() {
  if (!currentProject) return;
  timeline.stop();
  editingUI.stop();
  if (currentProject.isDirty) {
    const shouldSave = await confirmDialog({
      title: t('saveChangesTitle'),
      message: t('saveChangesMsg', { name: currentProject.name }),
      confirmLabel: t('saveAndClose'),
      cancelLabel: t('closeWithoutSave'),
    });
    if (shouldSave) {
      await saveCurrentProject();
    }
  }
  currentProject = null;
  workspaceView.classList.add('hidden');
  homeView.classList.remove('hidden');
  updateDirtyIndicator();
  refreshProjectList();
}

/**
 * Open native OS Folder Picker (Electron) to choose the external projects storage folder.
 */
async function openFolderPickerDialog() {
  if (window.alfnimator?.chooseProjectsFolder) {
    try {
      const chosen = await window.alfnimator.chooseProjectsFolder();
      if (!chosen) return;
      const res = await api.updateProjectsDir(chosen);
      activeProjectsDir = res.projectsDir;
      projectsDirPathEl.textContent = activeProjectsDir;
      projectsDirPathEl.title = activeProjectsDir;
      showToast(t('folderUpdatedToast'), 'fa-solid fa-folder-tree');
      refreshProjectList();
    } catch (err) {
      showToast(err.message || t('errInvalidFolder'), 'fa-solid fa-triangle-exclamation');
    }
    return;
  }

  // Fallback prompt if running outside Electron
  const entered = await promptDialog({
    title: t('changeFolderTitle'),
    label: t('projectsFolderLabel'),
    defaultValue: activeProjectsDir,
    confirmLabel: t('selectFolderBtn'),
  });
  if (!entered) return;
  try {
    const res = await api.updateProjectsDir(entered);
    activeProjectsDir = res.projectsDir;
    projectsDirPathEl.textContent = activeProjectsDir;
    projectsDirPathEl.title = activeProjectsDir;
    showToast(t('folderUpdatedToast'), 'fa-solid fa-folder-tree');
    refreshProjectList();
  } catch (err) {
    showToast(err.message || t('errInvalidFolder'), 'fa-solid fa-triangle-exclamation');
  }
}

/**
 * Open Custom Dialog for editing existing Project Name, Canvas Size, and FPS from Homepage.
 * @param {{id: string, name: string, width: number, height: number, fps: number}} proj
 */
function openEditProjectDialog(proj) {
  const form = document.createElement('div');
  form.style.display = 'flex';
  form.style.flexDirection = 'column';
  form.style.gap = '12px';

  form.innerHTML = `
    <div class="form-group">
      <label class="form-label">${t('projectNameLabel')}</label>
      <input id="epName" class="paper-input" type="text" />
    </div>
    <div class="form-group">
      <label class="form-label">${t('canvasPresetLabel')}</label>
      <div id="epPresetWrap"></div>
    </div>
    <div class="form-row">
      <div class="form-group">
        <label class="form-label">${t('widthLabel')}</label>
        <input id="epWidth" class="paper-input" type="number" min="64" max="4096" value="${proj.width}" />
      </div>
      <div class="form-group">
        <label class="form-label">${t('heightLabel')}</label>
        <input id="epHeight" class="paper-input" type="number" min="64" max="4096" value="${proj.height}" />
      </div>
    </div>
    <div class="form-group">
      <label class="form-label">${t('fpsLabel')}</label>
      <input id="epFps" class="paper-input" type="number" min="1" max="60" value="${proj.fps}" />
    </div>
  `;

  const nameInput = form.querySelector('#epName');
  nameInput.value = proj.name;
  const widthInput = form.querySelector('#epWidth');
  const heightInput = form.querySelector('#epHeight');
  const fpsInput = form.querySelector('#epFps');

  const presetOptions = [
    { value: 'custom', label: 'Custom' },
    { value: '1280x720', label: 'HD 720p (1280 × 720)' },
    { value: '1920x1080', label: 'Full HD 1080p (1920 × 1080)' },
    { value: '1080x1080', label: 'Square (1080 × 1080)' },
    { value: '1080x1920', label: 'Vertical Portrait (1080 × 1920)' },
    { value: '800x600', label: 'Classic Sketch (800 × 600)' },
  ];
  const curSizeKey = `${proj.width}x${proj.height}`;
  const matchedPreset = presetOptions.some((o) => o.value === curSizeKey) ? curSizeKey : 'custom';

  const presetSelect = createCustomSelect({
    value: matchedPreset,
    options: presetOptions,
    onChange: (val) => {
      if (val === 'custom') return;
      const [w, h] = val.split('x').map(Number);
      widthInput.value = w;
      heightInput.value = h;
    },
  });
  form.querySelector('#epPresetWrap').appendChild(presetSelect.element);

  openModal({
    title: t('editProjectTitle'),
    content: form,
    actions: [
      { label: t('cancel'), onClick: ({ close }) => close() },
      {
        label: t('saveBtn'),
        variant: 'primary',
        onClick: async ({ close }) => {
          const name = nameInput.value.trim() || proj.name;
          const width = Math.max(64, Math.min(4096, Number(widthInput.value) || proj.width));
          const height = Math.max(64, Math.min(4096, Number(heightInput.value) || proj.height));
          const fps = Math.max(1, Math.min(60, Number(fpsInput.value) || proj.fps));
          close();
          try {
            await api.updateProjectMeta(proj.id, { name, width, height, fps });
            showToast(t('projectUpdated', { name }), 'fa-regular fa-pen-to-square');
            refreshProjectList();
          } catch (err) {
            showToast(err.message || t('errUpdateProject'), 'fa-solid fa-triangle-exclamation');
          }
        },
      },
    ],
  });
}

/**
 * Open Custom Dialog for creating a New Project (zero native <select> or prompts).
 */
function openNewProjectDialog() {
  const form = document.createElement('div');
  form.style.display = 'flex';
  form.style.flexDirection = 'column';
  form.style.gap = '12px';

  form.innerHTML = `
    <div class="form-group">
      <label class="form-label">${t('projectNameLabel')}</label>
      <input id="npName" class="paper-input" type="text" value="${t('defaultProjectName')}" />
    </div>
    <div class="form-group">
      <label class="form-label">${t('canvasPresetLabel')}</label>
      <div id="npPresetWrap"></div>
    </div>
    <div class="form-row">
      <div class="form-group">
        <label class="form-label">${t('widthLabel')}</label>
        <input id="npWidth" class="paper-input" type="number" min="64" max="4096" value="1280" />
      </div>
      <div class="form-group">
        <label class="form-label">${t('heightLabel')}</label>
        <input id="npHeight" class="paper-input" type="number" min="64" max="4096" value="720" />
      </div>
    </div>
    <div class="form-group">
      <label class="form-label">${t('fpsLabel')}</label>
      <div id="npFpsWrap"></div>
    </div>
  `;

  const widthInput = form.querySelector('#npWidth');
  const heightInput = form.querySelector('#npHeight');

  const presetSelect = createCustomSelect({
    value: '1280x720',
    options: [
      { value: '1280x720', label: 'HD 720p (1280 × 720)' },
      { value: '1920x1080', label: 'Full HD 1080p (1920 × 1080)' },
      { value: '1080x1080', label: 'Square (1080 × 1080)' },
      { value: '1080x1920', label: 'Vertical Portrait (1080 × 1920)' },
      { value: '800x600', label: 'Classic Sketch (800 × 600)' },
    ],
    onChange: (val) => {
      const [w, h] = val.split('x').map(Number);
      widthInput.value = w;
      heightInput.value = h;
    },
  });
  form.querySelector('#npPresetWrap').appendChild(presetSelect.element);

  const fpsSelect = createCustomSelect({
    value: '12',
    options: [
      { value: '8', label: '8 fps (Sketchy)' },
      { value: '12', label: '12 fps (Anime / Traditional)' },
      { value: '24', label: '24 fps (Cinema)' },
      { value: '30', label: '30 fps (Smooth)' },
      { value: '60', label: '60 fps (Ultra Smooth)' },
    ],
  });
  form.querySelector('#npFpsWrap').appendChild(fpsSelect.element);

  openModal({
    title: t('newProjectTitle'),
    content: form,
    actions: [
      { label: t('cancel'), onClick: ({ close }) => close() },
      {
        label: t('createProjectBtn'),
        variant: 'primary',
        onClick: async ({ close }) => {
          const name = form.querySelector('#npName').value.trim() || t('defaultProjectName');
          const width = Math.max(64, Math.min(4096, Number(widthInput.value) || 1280));
          const height = Math.max(64, Math.min(4096, Number(heightInput.value) || 720));
          const fps = Number(fpsSelect.getValue()) || 12;
          close();
          try {
            const proj = await api.createProject({ name, width, height, fps });
            await enterWorkspace(proj);
            showToast(t('projectCreated', { name: proj.name }), 'fa-solid fa-plus');
          } catch (err) {
            showToast(err.message || t('errCreateProject'), 'fa-solid fa-triangle-exclamation');
          }
        },
      },
    ],
  });
}

/**
 * Open Custom Dialog for Exporting Animation MP4 or Timelapse MP4 (via mp4-muxer).
 */
function openExportDialog() {
  if (!currentProject) return;
  timeline.stop();
  editingUI.stop();

  const defaultMode = workspaceMode === 'editing' ? 'editing' : 'animation';

  const wrap = document.createElement('div');
  wrap.style.display = 'flex';
  wrap.style.flexDirection = 'column';
  wrap.style.gap = '12px';

  wrap.innerHTML = `
    <div class="form-group">
      <label class="form-label">${t('exportTypeLabel')}</label>
      <div id="expTypeWrap"></div>
    </div>

    <div id="expEditingSection" class="${defaultMode === 'editing' ? '' : 'hidden'}" style="display:flex;flex-direction:column;gap:12px;">
      <div class="form-row">
        <div class="form-group">
          <label class="form-label">${t('exportFpsLabel')}</label>
          <input id="expEditFps" class="paper-input" type="number" min="1" max="60" value="${Math.max(24, currentProject.fps || 24)}" />
        </div>
        <div class="form-group">
          <label class="form-label">${t('exportDurationLabel')}</label>
          <div class="paper-input" style="font-family:var(--font-mono);">${currentProject.getEditingDuration().toFixed(1)}s</div>
        </div>
      </div>
      <div class="form-group">
        <label class="form-label">${t('exportQualityLabel')}</label>
        <div id="expEditQualityWrap"></div>
      </div>
      <p class="tool-ctrl-hint">${t('exportEditingHint')}</p>
    </div>

    <div id="expAnimSection" class="${defaultMode === 'animation' ? '' : 'hidden'}" style="display:flex;flex-direction:column;gap:12px;">
      <div class="form-row">
        <div class="form-group">
          <label class="form-label">${t('exportFpsLabel')}</label>
          <input id="expFps" class="paper-input" type="number" min="1" max="60" value="${currentProject.fps}" />
        </div>
        <div class="form-group">
          <label id="expLoopsLabel" class="form-label">${t('exportLoopLabel')}</label>
          <input id="expLoops" class="paper-input" type="number" min="1" max="50" value="1" />
        </div>
      </div>
      <div id="expQualityGroup" class="form-group">
        <label class="form-label">${t('exportQualityLabel')}</label>
        <div id="expQualityWrap"></div>
      </div>
      <div id="expGifScaleGroup" class="form-group hidden">
        <label class="form-label">${t('exportGifScaleLabel')}</label>
        <div id="expGifScaleWrap"></div>
      </div>
      <div class="form-group">
        <label class="form-label">${t('exportRangeLabel')}</label>
        <div id="expRangeWrap"></div>
      </div>
      <div class="form-group">
        <button id="expApplyCompBtn" type="button" class="paper-btn active" style="width:100%;font-size:12px;">
          <i class="fa-solid fa-wand-magic-sparkles"></i>
          <span data-i18n="exportApplyCompositor">${t('exportApplyCompositor')}</span>
        </button>
      </div>
    </div>

    <div id="expTimelapseSection" class="hidden" style="display:flex;flex-direction:column;gap:12px;">
      <div class="form-row">
        <div class="form-group">
          <label class="form-label">${t('timelapseStepsLabel')}</label>
          <div id="expTlStepsBadge" class="paper-input" style="font-family:var(--font-mono);">${timelapseRecorder.stepCount}</div>
        </div>
        <div class="form-group">
          <label class="form-label">${t('timelapseDurationLabel')}</label>
          <div id="expTlDurationWrap"></div>
        </div>
      </div>
      <div class="form-group">
        <label class="form-label">${t('exportQualityLabel')}</label>
        <div id="expTlQualityWrap"></div>
      </div>
      <div>
        <button id="expClearTlBtn" type="button" class="paper-btn" style="font-size:12px;">
          <i class="fa-regular fa-trash-can"></i>
          <span>${t('timelapseClearBtn')}</span>
        </button>
      </div>
    </div>

    <div id="expProgressBox" class="form-group hidden">
      <div class="control-label-line">
        <span id="expStatusText">${t('exportRendering')}</span>
        <span id="expPctText" class="control-val">0%</span>
      </div>
      <div class="progress-track">
        <div id="expProgressFill" class="progress-fill"></div>
      </div>
    </div>
  `;

  const editSection = wrap.querySelector('#expEditingSection');
  const animSection = wrap.querySelector('#expAnimSection');
  const tlSection = wrap.querySelector('#expTimelapseSection');
  const tlStepsBadge = wrap.querySelector('#expTlStepsBadge');
  const qualityGroup = wrap.querySelector('#expQualityGroup');
  const gifScaleGroup = wrap.querySelector('#expGifScaleGroup');
  const expLoopsInput = wrap.querySelector('#expLoops');
  const expLoopsLabel = wrap.querySelector('#expLoopsLabel');
  const expFpsInput = wrap.querySelector('#expFps');

  const typeSelect = createCustomSelect({
    value: defaultMode,
    options: [
      { value: 'editing', label: t('exportTypeEditing') },
      { value: 'animation', label: t('exportTypeAnimation') },
      { value: 'gif', label: t('exportTypeGif') },
      { value: 'timelapse', label: `${t('exportTypeTimelapse')} (${timelapseRecorder.stepCount})` },
    ],
    onChange: (val) => {
      const isAnimOrGif = val === 'animation' || val === 'gif';
      editSection.classList.toggle('hidden', val !== 'editing');
      animSection.classList.toggle('hidden', !isAnimOrGif);
      tlSection.classList.toggle('hidden', val !== 'timelapse');
      qualityGroup.classList.toggle('hidden', val === 'gif');
      gifScaleGroup.classList.toggle('hidden', val !== 'gif');
      if (val === 'gif') {
        expLoopsLabel.textContent = t('exportGifLoopLabel');
        expLoopsInput.min = '0';
        expLoopsInput.value = '0';
        expFpsInput.max = '50';
        if (Number(expFpsInput.value) > 50) expFpsInput.value = '50';
      } else {
        expLoopsLabel.textContent = t('exportLoopLabel');
        expLoopsInput.min = '1';
        if (Number(expLoopsInput.value) < 1) expLoopsInput.value = '1';
        expFpsInput.max = '60';
      }
    },
  });
  wrap.querySelector('#expTypeWrap').appendChild(typeSelect.element);

  const qualityOptions = [
    { value: '2500000', label: 'Standard (2.5 Mbps)' },
    { value: '5000000', label: 'High (5 Mbps)' },
    { value: '10000000', label: 'Ultra (10 Mbps)' },
  ];
  const editQualitySelect = createCustomSelect({ value: '5000000', options: qualityOptions });
  wrap.querySelector('#expEditQualityWrap').appendChild(editQualitySelect.element);
  const qualitySelect = createCustomSelect({ value: '5000000', options: qualityOptions });
  wrap.querySelector('#expQualityWrap').appendChild(qualitySelect.element);

  const gifScaleSelect = createCustomSelect({
    value: '1',
    options: [
      { value: '1', label: `100% (${currentProject.width}×${currentProject.height})` },
      { value: '0.75', label: `75% (${Math.round(currentProject.width * 0.75)}×${Math.round(currentProject.height * 0.75)})` },
      { value: '0.5', label: `50% (${Math.round(currentProject.width * 0.5)}×${Math.round(currentProject.height * 0.5)})` },
    ],
  });
  wrap.querySelector('#expGifScaleWrap').appendChild(gifScaleSelect.element);

  const tlQualitySelect = createCustomSelect({ value: '5000000', options: qualityOptions });
  wrap.querySelector('#expTlQualityWrap').appendChild(tlQualitySelect.element);

  const tlDurationSelect = createCustomSelect({
    value: 'full',
    options: [
      { value: 'full', label: t('timelapseFull') },
      { value: '15', label: t('timelapse15s') },
      { value: '30', label: t('timelapse30s') },
      { value: '60', label: t('timelapse60s') },
    ],
  });
  wrap.querySelector('#expTlDurationWrap').appendChild(tlDurationSelect.element);

  const totalAllScreensFrames = currentProject.screens.reduce((sum, s) => sum + s.frames.length, 0);
  const activeScreenTitle = currentProject.getCurrentScreen()?.title || 'Screen 1';
  const rangeSelect = createCustomSelect({
    value: 'allScreens',
    options: [
      { value: 'allScreens', label: t('exportRangeAllScreens', { total: totalAllScreensFrames }) },
      { value: 'all', label: t('exportRangeAll', { screen: activeScreenTitle, total: currentProject.frames.length }) },
      { value: 'startPlay', label: t('exportRangeStart', { start: currentProject.startPlayFrame + 1, total: currentProject.frames.length }) },
    ],
  });
  wrap.querySelector('#expRangeWrap').appendChild(rangeSelect.element);

  const applyCompBtn = wrap.querySelector('#expApplyCompBtn');
  let applyCompositorFlag = Boolean(
    currentProject.compositor?.enabled ||
    currentProject.screens.some((s) => s.compositor?.enabled)
  );
  applyCompBtn.classList.toggle('active', applyCompositorFlag);
  applyCompBtn.addEventListener('click', () => {
    applyCompositorFlag = !applyCompositorFlag;
    applyCompBtn.classList.toggle('active', applyCompositorFlag);
  });

  wrap.querySelector('#expClearTlBtn').addEventListener('click', async () => {
    if (timelapseRecorder.stepCount === 0) return;
    const ok = await confirmDialog({
      title: t('timelapseClearTitle'),
      message: t('timelapseClearMsg', { n: timelapseRecorder.stepCount }),
      confirmLabel: t('deleteBtn'),
    });
    if (!ok) return;
    await timelapseRecorder.clear();
    tlStepsBadge.textContent = '0';
    showToast(t('timelapseClearedToast'), 'fa-regular fa-trash-can');
  });

  openModal({
    title: t('exportTitle'),
    content: wrap,
    actions: [
      { label: t('cancel'), onClick: ({ close }) => close() },
      {
        label: t('exportBtn'),
        variant: 'primary',
        onClick: async ({ close, button }) => {
          button.disabled = true;
          const progressBox = wrap.querySelector('#expProgressBox');
          const progressFill = wrap.querySelector('#expProgressFill');
          const pctText = wrap.querySelector('#expPctText');
          const statusText = wrap.querySelector('#expStatusText');
          progressBox.classList.remove('hidden');
          statusText.textContent = t('exportRendering');

          const safeName = currentProject.name.replace(/[^a-zA-Z0-9_-]/g, '_') || 'alfnimator';
          const onProgress = (pct) => {
            progressFill.style.width = `${pct}%`;
            pctText.textContent = `${pct}%`;
          };

          try {
            const exportMode = typeSelect.getValue();
            if (exportMode === 'editing') {
              currentProject.syncScreensToEditing(false);
              const fps = Number(wrap.querySelector('#expEditFps').value) || 24;
              const bitrate = Number(editQualitySelect.getValue()) || 5000000;
              const blob = await exportEditingToMp4(currentProject, {
                fps,
                bitrate,
                onProgress,
              });
              const saved = await downloadBlob(blob, `${safeName}_final.mp4`);
              if (saved) showToast(t('exportSuccess'), 'fa-solid fa-film');
            } else if (exportMode === 'timelapse') {
              const blob = await exportTimelapseToMp4(currentProject, {
                durationMode: tlDurationSelect.getValue(),
                bitrate: Number(tlQualitySelect.getValue()) || 5000000,
                onProgress,
              });
              const saved = await downloadBlob(blob, `${safeName}_timelapse.mp4`);
              if (saved) showToast(t('timelapseExportSuccess'), 'fa-solid fa-film');
            } else if (exportMode === 'gif') {
              statusText.textContent = t('exportGifRendering');
              const fps = Number(wrap.querySelector('#expFps').value) || currentProject.fps;
              const loopCount = Math.max(0, Math.min(50, Number(wrap.querySelector('#expLoops').value) || 0));
              const scale = Number(gifScaleSelect.getValue()) || 1;
              const rangeVal = rangeSelect.getValue();
              const mode = rangeVal === 'allScreens' ? 'allScreens' : 'current';
              const startFrame = rangeVal === 'startPlay' ? currentProject.startPlayFrame : 0;

              const blob = await exportProjectToGif(currentProject, {
                fps,
                mode,
                startFrame,
                loopCount,
                scale,
                applyCompositor: applyCompositorFlag,
                onProgress,
              });
              const saved = await downloadBlob(blob, `${safeName}.gif`);
              if (saved) showToast(t('exportGifSuccess'), 'fa-solid fa-images');
            } else {
              const fps = Number(wrap.querySelector('#expFps').value) || currentProject.fps;
              const loopCount = Math.max(1, Math.min(50, Number(wrap.querySelector('#expLoops').value) || 1));
              const bitrate = Number(qualitySelect.getValue()) || 5000000;
              const rangeVal = rangeSelect.getValue();
              const mode = rangeVal === 'allScreens' ? 'allScreens' : 'current';
              const startFrame = rangeVal === 'startPlay' ? currentProject.startPlayFrame : 0;

              const blob = await exportProjectToMp4(currentProject, {
                fps,
                bitrate,
                mode,
                startFrame,
                loopCount,
                applyCompositor: applyCompositorFlag,
                onProgress,
              });
              const saved = await downloadBlob(blob, `${safeName}.mp4`);
              if (saved) showToast(t('exportSuccess'), 'fa-solid fa-film');
            }
            close();
          } catch (err) {
            statusText.textContent = err.message || t('exportFailed');
            button.disabled = false;
            showToast(err.message || t('exportFailed'), 'fa-solid fa-triangle-exclamation', 3600);
          }
        },
      },
    ],
  });
}

/**
 * Bind all Homepage and Workspace UI button events.
 */
function bindUIEvents() {
  // Block native browser right-click context menu for desktop-app feel
  document.addEventListener('contextmenu', (e) => e.preventDefault());

  // Language Switcher (Default: English)
  const syncLangUI = () => {
    setLang(getLang());
    langToggleBtn.textContent = getLang().toUpperCase();
    refreshProjectList();
    if (currentProject) {
      layersPanel.render();
      timeline.render();
      colorPicker.renderPalette();
      compositorUI.syncControls();
      editingUI.renderAll();
    }
  };
  langToggleBtn.addEventListener('click', () => {
    setLang(getLang() === 'en' ? 'id' : 'en');
    syncLangUI();
  });
  setLang(getLang());
  langToggleBtn.textContent = getLang().toUpperCase();

  // Theme Switcher (Default: Light)
  const savedTheme = localStorage.getItem('alfnimator_theme') || 'light';
  applyTheme(savedTheme);
  themeToggleBtn.addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme');
    applyTheme(cur === 'dark' ? 'light' : 'dark');
  });

  // Resizable Panels
  initPanelResizers();

  // Homepage Actions
  homeGridViewBtn.addEventListener('click', () => {
    homeViewMode = 'grid';
    localStorage.setItem('alfnimator_home_view', 'grid');
    refreshProjectList();
  });
  homeListViewBtn.addEventListener('click', () => {
    homeViewMode = 'list';
    localStorage.setItem('alfnimator_home_view', 'list');
    refreshProjectList();
  });

  projectThumbFileInput.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    const targetId = pendingThumbProjectId;
    pendingThumbProjectId = null;
    if (!file || !targetId) return;
    try {
      const thumbDataUrl = await compressThumbnailFile(file);
      await api.updateProjectMeta(targetId, { thumbnail: thumbDataUrl, customThumbnail: true });
      showToast(t('thumbUpdatedToast'), 'fa-solid fa-camera');
      refreshProjectList();
    } catch (err) {
      showToast(err.message || t('errInvalidImage'), 'fa-solid fa-triangle-exclamation');
    }
  });

  changeProjectsDirBtn.addEventListener('click', openFolderPickerDialog);
  document.getElementById('newProjectBtn').addEventListener('click', openNewProjectDialog);
  document.getElementById('openProjectBtn').addEventListener('click', async () => {
    if (window.alfnimator?.openAlfFile) {
      try {
        const res = await window.alfnimator.openAlfFile();
        if (res?.project) {
          showToast(t('projectOpened', { name: res.project.name }), 'fa-regular fa-folder-open');
          await enterWorkspace(res.project);
        }
      } catch (err) {
        showToast(err.message || t('errInvalidProjectFile'), 'fa-solid fa-triangle-exclamation');
      }
      return;
    }
    openProjectFileInput.value = '';
    openProjectFileInput.click();
  });

  openProjectFileInput.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const imported = await api.importProjectFile(file);
      showToast(t('projectOpened', { name: imported.name }), 'fa-regular fa-folder-open');
      await enterWorkspace(imported);
    } catch (err) {
      showToast(err.message || t('errInvalidProjectFile'), 'fa-solid fa-triangle-exclamation');
    }
  });

  // Workspace Top Bar
  modeAnimateBtn.addEventListener('click', () => setWorkspaceMode('animate'));
  modeCompositeBtn.addEventListener('click', () => setWorkspaceMode('composite'));
  modeEditingBtn.addEventListener('click', () => setWorkspaceMode('editing'));
  timelapseToggleBtn.addEventListener('click', () => {
    if (!currentProject) return;
    currentProject.timelapseEnabled = !currentProject.timelapseEnabled;
    currentProject.isDirty = true;
    timelapseToggleBtn.classList.toggle('active', currentProject.timelapseEnabled);
    updateDirtyIndicator();
    showToast(
      currentProject.timelapseEnabled ? t('timelapseOnToast') : t('timelapseOffToast'),
      'fa-solid fa-circle-dot',
      1600
    );
  });
  document.getElementById('topSaveBtn').addEventListener('click', saveCurrentProject);
  document.getElementById('topPlayBtn').addEventListener('click', () => {
    if (workspaceMode === 'editing') editingUI.togglePlay();
    else timeline.togglePlay();
  });
  document.getElementById('topCloseBtn').addEventListener('click', closeWorkspace);
  document.getElementById('topExportBtn').addEventListener('click', openExportDialog);

  // Tool Rail Buttons
  document.querySelectorAll('#toolRail .tool-rail-btn[data-tool]').forEach((btn) => {
    btn.addEventListener('click', () => selectTool(btn.dataset.tool));
  });

  railFlipBtn.addEventListener('click', () => {
    const flipped = canvasEngine.toggleFlipWindow();
    railFlipBtn.classList.toggle('active', flipped);
  });

  const toggleAnimTemplate = () => {
    if (!currentProject) return;
    currentProject.showAnimTemplate = !currentProject.showAnimTemplate;
    currentProject.isDirty = true;
    railTemplateBtn.classList.toggle('active', currentProject.showAnimTemplate);
    canvasEngine.renderOverlay();
    updateDirtyIndicator();
    showToast(
      currentProject.showAnimTemplate ? t('templateShownToast') : t('templateHiddenToast'),
      'fa-regular fa-file-lines',
      1600
    );
  };

  railTemplateBtn.addEventListener('click', toggleAnimTemplate);

  document.getElementById('railResetViewBtn').addEventListener('click', () => {
    canvasEngine.fitToViewport();
  });

  // Brush Presets List
  document.querySelectorAll('#brushList .brush-card').forEach((card) => {
    card.addEventListener('click', () => selectBrush(card.dataset.brush));
  });

  // Brush Control Sliders
  brushSizeSlider.addEventListener('input', () => {
    canvasEngine.brushSize = Number(brushSizeSlider.value);
    updateBrushPreviewUI();
  });
  brushOpacitySlider.addEventListener('input', () => {
    canvasEngine.brushOpacity = Number(brushOpacitySlider.value) / 100;
    updateBrushPreviewUI();
  });
  brushStabilizerSlider?.addEventListener('input', () => {
    canvasEngine.brushStabilizer = Number(brushStabilizerSlider.value);
    updateBrushPreviewUI();
  });
  brushTaperBtn?.addEventListener('click', () => {
    canvasEngine.brushTaper = !canvasEngine.brushTaper;
    updateBrushPreviewUI();
  });
  hardEdgeThresholdSlider?.addEventListener('input', () => {
    canvasEngine.hardEdgeThreshold = Math.max(60, Math.min(200, Number(hardEdgeThresholdSlider.value) || 128));
    canvasEngine.saveHardEdgePrefs();
    updateBrushPreviewUI();
  });
  eraserHardEdgeBtn?.addEventListener('click', () => {
    canvasEngine.eraserHardEdge = !canvasEngine.eraserHardEdge;
    canvasEngine.saveHardEdgePrefs();
    updateBrushPreviewUI();
  });

  // Bucket Tool Control Sliders, Presets & Toggle
  const bucketExpandSlider = document.getElementById('bucketExpandSlider');
  const bucketExpandVal = document.getElementById('bucketExpandVal');
  const bucketToleranceSlider = document.getElementById('bucketToleranceSlider');
  const bucketToleranceVal = document.getElementById('bucketToleranceVal');
  const bucketOpacitySlider = document.getElementById('bucketOpacitySlider');
  const bucketOpacityVal = document.getElementById('bucketOpacityVal');
  const bucketRefAllBtn = document.getElementById('bucketRefAllBtn');
  const bucketPresetAnimeBtn = document.getElementById('bucketPresetAnimeBtn');
  const bucketPresetSmoothBtn = document.getElementById('bucketPresetSmoothBtn');

  const syncBucketPresetUI = () => {
    const { tolerance, expand } = canvasEngine.bucketSettings;
    bucketPresetAnimeBtn?.classList.toggle('active', tolerance === 0 && expand === 0);
    bucketPresetSmoothBtn?.classList.toggle('active', tolerance === 32 && expand === 2);
  };

  bucketPresetAnimeBtn?.addEventListener('click', () => {
    canvasEngine.bucketSettings.tolerance = 0;
    canvasEngine.bucketSettings.expand = 0;
    bucketToleranceSlider.value = 0;
    bucketToleranceVal.textContent = '0';
    bucketExpandSlider.value = 0;
    bucketExpandVal.textContent = '0 px';
    syncBucketPresetUI();
  });

  bucketPresetSmoothBtn?.addEventListener('click', () => {
    canvasEngine.bucketSettings.tolerance = 32;
    canvasEngine.bucketSettings.expand = 2;
    bucketToleranceSlider.value = 32;
    bucketToleranceVal.textContent = '32';
    bucketExpandSlider.value = 2;
    bucketExpandVal.textContent = '2 px';
    syncBucketPresetUI();
  });

  bucketExpandSlider.addEventListener('input', () => {
    const v = Number(bucketExpandSlider.value);
    canvasEngine.bucketSettings.expand = v;
    bucketExpandVal.textContent = `${v} px`;
    syncBucketPresetUI();
  });
  bucketToleranceSlider.addEventListener('input', () => {
    const v = Number(bucketToleranceSlider.value);
    canvasEngine.bucketSettings.tolerance = v;
    bucketToleranceVal.textContent = `${v}`;
    syncBucketPresetUI();
  });
  bucketOpacitySlider.addEventListener('input', () => {
    const v = Number(bucketOpacitySlider.value);
    canvasEngine.bucketSettings.opacity = v / 100;
    bucketOpacityVal.textContent = `${v}%`;
  });
  bucketRefAllBtn.addEventListener('click', () => {
    canvasEngine.bucketSettings.refAllLayers = !canvasEngine.bucketSettings.refAllLayers;
    bucketRefAllBtn.classList.toggle('active', canvasEngine.bucketSettings.refAllLayers);
  });
  syncBucketPresetUI();

  // Lasso Transform Control Sliders & Buttons
  lassoScaleSlider.addEventListener('input', () => {
    const tr = canvasEngine.lassoTransform;
    if (!tr) return;
    const s = Number(lassoScaleSlider.value) / 100;
    tr.scaleX = (tr.scaleX < 0 ? -1 : 1) * s;
    tr.scaleY = (tr.scaleY < 0 ? -1 : 1) * s;
    lassoScaleVal.textContent = `${lassoScaleSlider.value}%`;
    canvasEngine.render();
  });
  lassoRotSlider.addEventListener('input', () => {
    const tr = canvasEngine.lassoTransform;
    if (!tr) return;
    const deg = Number(lassoRotSlider.value);
    tr.rotation = (deg * Math.PI) / 180;
    lassoRotVal.textContent = `${deg}°`;
    canvasEngine.render();
  });
  document.getElementById('lassoFlipHBtn').addEventListener('click', () => {
    const tr = canvasEngine.lassoTransform;
    if (!tr) return;
    tr.scaleX *= -1;
    canvasEngine.render();
  });
  document.getElementById('lassoApplyBtn').addEventListener('click', () => {
    canvasEngine.commitLassoTransform();
  });
  document.getElementById('lassoCancelBtn').addEventListener('click', () => {
    canvasEngine.cancelLassoTransform();
  });

  // Eyedropper Control
  const eyedropperRefAllBtn = document.getElementById('eyedropperRefAllBtn');
  eyedropperRefAllBtn.addEventListener('click', () => {
    canvasEngine.eyedropperSampleAll = !canvasEngine.eyedropperSampleAll;
    eyedropperRefAllBtn.classList.toggle('active', canvasEngine.eyedropperSampleAll);
  });

  // Hand / Viewport Control
  handZoomSlider.addEventListener('input', () => {
    const nextZoom = Number(handZoomSlider.value) / 100;
    canvasEngine.zoom = nextZoom;
    handZoomVal.textContent = `${handZoomSlider.value}%`;
    canvasEngine.applyStageTransform();
    canvasEngine.renderOverlay();
  });
  document.getElementById('handResetViewBtn').addEventListener('click', () => {
    canvasEngine.fitToViewport();
    const zPct = Math.round(canvasEngine.zoom * 100);
    handZoomSlider.value = Math.max(15, Math.min(400, zPct));
    handZoomVal.textContent = `${zPct}%`;
  });

  // Bind Keyboard Shortcuts
  bindShortcuts({
    isWorkspaceActive: () => currentProject !== null && !workspaceView.classList.contains('hidden'),
    saveProject: saveCurrentProject,
    togglePlay: () => {
      if (workspaceMode === 'editing') editingUI.togglePlay();
      else timeline.togglePlay();
    },
    undo: () => {
      if (workspaceMode === 'editing') {
        editingUI.undo();
        return;
      }
      if (canvasEngine.lassoTransform) {
        canvasEngine.cancelLassoTransform();
        return;
      }
      if (currentProject?.undo()) {
        updateDirtyIndicator();
        canvasEngine.invalidateOnionCache();
        canvasEngine.render();
        layersPanel.render();
        timeline.render();
      }
    },
    redo: () => {
      if (workspaceMode === 'editing') {
        editingUI.redo();
        return;
      }
      if (currentProject?.redo()) {
        updateDirtyIndicator();
        canvasEngine.invalidateOnionCache();
        canvasEngine.render();
        layersPanel.render();
        timeline.render();
      }
    },
    selectBrushTool: () => { if (workspaceMode === 'animate') selectBrush(canvasEngine.lastDrawBrush || 'pen'); },
    selectEraserTool: () => { if (workspaceMode === 'animate') selectBrush('eraser'); },
    selectTool: (toolId) => { if (workspaceMode === 'animate') selectTool(toolId); },
    toggleAnimTemplate: () => { if (workspaceMode !== 'editing') toggleAnimTemplate(); },
    resetZoom: () => { if (workspaceMode === 'animate') canvasEngine.fitToViewport(); },
    toggleFlipWindow: () => {
      if (workspaceMode !== 'animate') return;
      const flipped = canvasEngine.toggleFlipWindow();
      railFlipBtn.classList.toggle('active', flipped);
    },
    adjustBrushSize: (delta) => {
      if (workspaceMode !== 'animate') return;
      canvasEngine.brushSize = Math.max(1, Math.min(120, canvasEngine.brushSize + delta));
      updateBrushPreviewUI();
    },
    addFrame: () => { if (workspaceMode !== 'editing') timeline.addFrame(); },
    duplicateFrame: () => { if (workspaceMode !== 'editing') timeline.duplicateFrames(); },
    deleteFrame: () => {
      if (workspaceMode === 'editing') {
        editingUI.deleteSelectedClip();
        return;
      }
      if (workspaceMode === 'animate') {
        timeline.deleteFrames();
      }
    },
    stepFrame: (delta) => { if (workspaceMode !== 'editing') timeline.stepFrame(delta); },
    copy: () => {
      if (workspaceMode === 'animate' && canvasEngine.copyOrCut(false)) showToast(t('copiedToast'), 'fa-regular fa-copy', 1400);
    },
    cut: () => {
      if (workspaceMode === 'animate' && canvasEngine.copyOrCut(true)) showToast(t('cutToast'), 'fa-solid fa-scissors', 1400);
    },
    paste: () => {
      if (workspaceMode === 'animate' && canvasEngine.pasteFromClipboard()) showToast(t('pastedToast'), 'fa-regular fa-paste', 1400);
    },
    commitTransform: () => (workspaceMode === 'animate' ? canvasEngine.commitLassoTransform() : false),
    clearSelection: () => { if (workspaceMode === 'animate') canvasEngine.clearSelection(); },
  });
}

/**
 * Parse total animation duration (in ms) from a GIF file's Graphic Control Extension blocks.
 * @param {string} url
 * @param {number} fallbackMs
 * @return {Promise<number>}
 */
async function getGifDurationMs(url, fallbackMs = 6800) {
  try {
    const res = await fetch(url);
    if (!res.ok) return fallbackMs;
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.length < 14) return fallbackMs;
    let i = 13;
    if (buf[10] & 0x80) i += 3 * (1 << ((buf[10] & 7) + 1));
    let totalCs = 0;
    while (i < buf.length) {
      const blockType = buf[i++];
      if (blockType === 0x3b) break;
      if (blockType === 0x21) {
        const label = buf[i++];
        if (label === 0xf9) {
          const sz = buf[i++];
          const delayCs = buf[i + 1] | (buf[i + 2] << 8);
          totalCs += delayCs || 10;
          i += sz;
          if (buf[i] === 0) i++;
        } else {
          while (i < buf.length) {
            const sz = buf[i++];
            if (sz === 0) break;
            i += sz;
          }
        }
      } else if (blockType === 0x2c) {
        const packed = buf[i + 8];
        i += 9;
        if (packed & 0x80) i += 3 * (1 << ((packed & 7) + 1));
        i++; // LZW min code size
        while (i < buf.length) {
          const sz = buf[i++];
          if (sz === 0) break;
          i += sz;
        }
      } else {
        break;
      }
    }
    return totalCs > 0 ? totalCs * 10 : fallbackMs;
  } catch {
    return fallbackMs;
  }
}

/**
 * Play fullscreen startup logo motion GIF; play ringtone at 50% of GIF duration and fade out when GIF finishes.
 */
function initStartupSplash() {
  const splash = document.getElementById('appSplash');
  const media = document.getElementById('appSplashMedia');
  if (!splash) return;

  const gifUrl = '/assets/Alfnimation%20Motion.gif';

  if (media) {
    media.addEventListener('error', () => {
      if (!media.src.includes('Logo.png')) {
        media.src = '/assets/Alfnimation%20Logo.png';
      }
    });
  }

  let dismissed = false;
  let ringtoneTimer = null;
  let finishTimer = null;
  const audio = new Audio('/assets/Alfnimation%20Ringtone.wav');
  audio.volume = 0.75;
  audio.preload = 'auto';

  const dismiss = (stopAudio = false) => {
    if (dismissed) return;
    dismissed = true;
    clearTimeout(ringtoneTimer);
    clearTimeout(finishTimer);
    window.removeEventListener('keydown', onKeySkip);
    if (stopAudio) {
      try {
        audio.pause();
        audio.currentTime = 0;
      } catch {
        // Ignore audio pause errors
      }
    }
    splash.classList.add('fade-out');
    setTimeout(() => splash.remove(), 480);
  };

  const onKeySkip = (e) => {
    if (e.key === 'Escape' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      dismiss(true);
    }
  };

  splash.addEventListener('click', () => dismiss(true));
  window.addEventListener('keydown', onKeySkip);

  // Sync timers to the exact GIF total duration (6800ms for Alfnimation Motion.gif)
  const startTimeline = (totalMs) => {
    if (dismissed) return;
    const halfMs = Math.round(totalMs / 2);
    ringtoneTimer = setTimeout(() => {
      if (dismissed) return;
      audio.play().catch(() => {
        // Autoplay blocked in non-Electron browser
      });
    }, halfMs);

    finishTimer = setTimeout(() => {
      dismiss(false);
    }, totalMs);
  };

  getGifDurationMs(gifUrl, 6800).then((totalMs) => {
    if (dismissed) return;
    if (!media || media.complete) {
      startTimeline(totalMs);
    } else {
      media.addEventListener('load', () => startTimeline(totalMs), { once: true });
      media.addEventListener('error', () => startTimeline(2400), { once: true });
    }
  });
}

// Boot Application
initStartupSplash();
bindUIEvents();
updateBrushPreviewUI();
refreshProjectList();

// Electron desktop hooks: file association (.alf launch & second-instance) + save-before-close
if (window.alfnimator) {
  window.alfnimator.onOpenProject(async (proj) => {
    if (!proj) return;
    await enterWorkspace(proj);
    showToast(t('projectOpened', { name: proj.name }), 'fa-regular fa-folder-open');
  });

  window.alfnimator.onRequestSaveBeforeClose(async () => {
    if (currentProject?.isDirty) {
      await saveCurrentProject();
    }
  });

  window.alfnimator.consumePendingProject().then(async (res) => {
    if (res?.project) {
      await enterWorkspace(res.project);
      showToast(t('projectOpened', { name: res.project.name }), 'fa-regular fa-folder-open');
    }
  });
}
