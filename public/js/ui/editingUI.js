// Editing Mode UI Controller: Multi-Track Timeline, Playback (Video + Audio), Clip Properties Inspector
import * as api from '../api.js';
import { uid } from '../engine/projectModel.js';
import { renderEditingFrame } from '../engine/editingEngine.js';
import { VocalDubbingRecorder, VOCAL_PRESETS, connectVocalDspChain } from '../engine/dubbing.js';
import { createCustomSelect, showToast } from './dialog.js';
import { openColorPickerPopover } from './colorPicker.js';
import { t } from '../i18n.js';

const BLEND_MODES = [
  { value: 'source-over', label: 'Normal' },
  { value: 'multiply', label: 'Multiply' },
  { value: 'screen', label: 'Screen' },
  { value: 'overlay', label: 'Overlay' },
  { value: 'lighten', label: 'Lighten' },
];

/**
 * Format seconds as MM:SS.d string.
 * @param {number} sec
 * @return {string}
 */
function formatTime(sec) {
  const safe = Math.max(0, Number(sec) || 0);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  return `${String(mins).padStart(2, '0')}:${rem.toFixed(1).padStart(4, '0')}`;
}

/**
 * Probe natural duration (in seconds) of an uploaded audio or video URL.
 * @param {string} url
 * @param {string} tag
 * @return {Promise<number>}
 */
function probeMediaDuration(url, tag) {
  return new Promise((resolve) => {
    const el = document.createElement(tag);
    el.preload = 'metadata';
    el.onloadedmetadata = () => resolve(Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 3);
    el.onerror = () => resolve(3);
    el.src = url;
  });
}

export class EditingUI {
  /**
   * @param {{onEditingChange: Function}} callbacks
   */
  constructor({ onEditingChange }) {
    this.onEditingChange = onEditingChange;
    this.project = null;
    this.isActive = false;

    this.playheadSec = 0;
    this.pxPerSec = 90;
    this.selectedClipId = null;
    this.isPlaying = false;
    this.rafId = null;
    this.lastFrameTime = 0;
    this.activeAudioNodes = new Map(); // clipId -> { audio, ctx, gainNode, gateNode, analyser, buf, cleanVocal, vocalPreset }
    this.liveAudioCtx = null;
    this.renderBusy = false;

    this.undoStack = [];
    this.redoStack = [];
    this.maxHistory = 50;

    this.previewCanvas = document.getElementById('editPreviewCanvas');
    this.previewCtx = this.previewCanvas.getContext('2d');
    this.screensBinEl = document.getElementById('editScreensBin');
    this.propsBodyEl = document.getElementById('editPropsBody');
    this.quickActionsEl = document.getElementById('editClipQuickActions');
    this.playBtn = document.getElementById('editPlayBtn');
    this.topPlayBtn = document.getElementById('topPlayBtn');
    this.timeDisplayEl = document.getElementById('editTimeDisplay');
    this.zoomSlider = document.getElementById('editZoomSlider');

    this.tracksCanvasEl = document.getElementById('editTracksCanvas');
    this.rulerEl = document.getElementById('editRuler');
    this.playheadEl = document.getElementById('editPlayhead');
    this.lanes = {
      text: document.querySelector('.edit-track-lane[data-track="text"]'),
      overlay: document.querySelector('.edit-track-lane[data-track="overlay"]'),
      screen: document.querySelector('.edit-track-lane[data-track="screen"]'),
      audio: document.querySelector('.edit-track-lane[data-track="audio"]'),
    };
    this.trackHeaders = {
      text: document.querySelector('.edit-track-label[data-track-header="text"]'),
      overlay: document.querySelector('.edit-track-label[data-track-header="overlay"]'),
      screen: document.querySelector('.edit-track-label[data-track-header="screen"]'),
      audio: document.querySelector('.edit-track-label[data-track-header="audio"]'),
    };

    this.imgInput = document.getElementById('editImageFileInput');
    this.vidInput = document.getElementById('editVideoFileInput');
    this.audInput = document.getElementById('editAudioFileInput');
    this.dubBtn = document.getElementById('editDubBtn');
    this.dubLabel = document.getElementById('editDubLabel');
    this.dubMeterWrap = document.getElementById('editDubMeterWrap');
    this.dubMeterFill = document.getElementById('editDubMeterFill');

    this.dubStartSec = 0;
    this.dubRecorder = new VocalDubbingRecorder({
      onLevel: (lvl) => {
        if (this.dubMeterFill) {
          this.dubMeterFill.style.width = `${Math.round(lvl * 100)}%`;
        }
      },
    });

    this.bindEvents();
  }

  /**
   * Attach a ProjectModel to EditingUI.
   * @param {import('../engine/projectModel.js').ProjectModel} project
   */
  setProject(project) {
    this.stop();
    this.project = project;
    this.playheadSec = 0;
    this.selectedClipId = null;
    this.undoStack = [];
    this.redoStack = [];
    if (!project) return;
    this.previewCanvas.width = project.width;
    this.previewCanvas.height = project.height;
    project.syncScreensToEditing(false);
    this.renderAll();
  }

  /**
   * Called whenever user switches into Editing Mode.
   */
  onEnterMode() {
    this.isActive = true;
    if (!this.project) return;
    this.project.syncScreensToEditing(false);
    this.renderAll();
  }

  /**
   * Called whenever user leaves Editing Mode.
   */
  onLeaveMode() {
    this.isActive = false;
    if (this.dubRecorder.isRecording) {
      this.stopDubbing();
    }
    this.stop();
  }

  /**
   * Capture a deep copy of current Editing clips for Undo/Redo.
   * @return {{clips: Array<object>, selectedClipId: string|null}}
   */
  captureHistorySnapshot() {
    return {
      clips: (this.project?.editing?.clips || []).map((c) => ({ ...c })),
      selectedClipId: this.selectedClipId,
    };
  }

  /**
   * Push a snapshot onto the Editing undo stack.
   * @param {object|null} preCaptured
   */
  pushHistory(preCaptured = null) {
    if (!this.project) return;
    this.undoStack.push(preCaptured || this.captureHistorySnapshot());
    if (this.undoStack.length > this.maxHistory) this.undoStack.shift();
    this.redoStack = [];
  }

  /**
   * Undo last Editing action.
   * @return {boolean}
   */
  undo() {
    if (!this.project || this.undoStack.length === 0) return false;
    this.stop();
    this.redoStack.push(this.captureHistorySnapshot());
    const snap = this.undoStack.pop();
    this.project.editing.clips = snap.clips.map((c) => ({ ...c }));
    this.selectedClipId = snap.selectedClipId;
    this.project.isDirty = true;
    this.renderAll();
    this.onEditingChange?.();
    return true;
  }

  /**
   * Redo last undone Editing action.
   * @return {boolean}
   */
  redo() {
    if (!this.project || this.redoStack.length === 0) return false;
    this.stop();
    this.undoStack.push(this.captureHistorySnapshot());
    const snap = this.redoStack.pop();
    this.project.editing.clips = snap.clips.map((c) => ({ ...c }));
    this.selectedClipId = snap.selectedClipId;
    this.project.isDirty = true;
    this.renderAll();
    this.onEditingChange?.();
    return true;
  }

  /**
   * Bind Editing buttons, file inputs, ruler scrubbing, canvas clip dragging, and inspector actions.
   */
  bindEvents() {
    document.getElementById('editStartBtn').addEventListener('click', () => {
      this.stop();
      this.playheadSec = 0;
      this.syncPlayheadUI();
      this.renderMonitor();
    });

    this.playBtn.addEventListener('click', () => this.togglePlay());
    document.getElementById('editUndoBtn').addEventListener('click', () => this.undo());
    document.getElementById('editRedoBtn').addEventListener('click', () => this.redo());
    document.getElementById('editSplitBtn').addEventListener('click', () => this.splitClipAtPlayhead());
    document.getElementById('editSplitClipBtn').addEventListener('click', () => this.splitClipAtPlayhead());

    // Free Drag-to-Move active visual clip directly on the Editing preview monitor canvas
    let canvasDrag = null;
    this.previewCanvas.addEventListener('pointerdown', (e) => {
      if (!this.project || this.isPlaying || e.button !== 0) return;
      const isAtPlayhead = (c) => this.playheadSec >= c.startSec && this.playheadSec < c.startSec + c.durationSec;

      // Prefer currently selected visual clip if active at playhead; otherwise pick topmost visible clip (text -> overlay -> screen)
      let targetClip = this.getSelectedClip();
      if (!targetClip || targetClip.track === 'audio' || !isAtPlayhead(targetClip)) {
        const trackOrder = ['text', 'overlay', 'screen'];
        targetClip = null;
        for (const tr of trackOrder) {
          const found = [...this.project.editing.clips].reverse().find((c) => c.track === tr && isAtPlayhead(c));
          if (found) {
            targetClip = found;
            break;
          }
        }
      }
      if (!targetClip) return;

      this.selectedClipId = targetClip.id;
      this.renderTimeline();
      this.renderInspector();

      const rect = this.previewCanvas.getBoundingClientRect();
      canvasDrag = {
        clip: targetClip,
        startX: e.clientX,
        startY: e.clientY,
        origX: Number(targetClip.x) || 0,
        origY: Number(targetClip.y) || 0,
        rectW: Math.max(1, rect.width),
        rectH: Math.max(1, rect.height),
        snapshot: this.captureHistorySnapshot(),
        moved: false,
      };
      this.previewCanvas.classList.add('dragging-clip');
      this.previewCanvas.setPointerCapture(e.pointerId);
    });

    this.previewCanvas.addEventListener('pointermove', (e) => {
      if (!canvasDrag) return;
      const dxPct = ((e.clientX - canvasDrag.startX) / canvasDrag.rectW) * 100;
      const dyPct = ((e.clientY - canvasDrag.startY) / canvasDrag.rectH) * 100;
      if (Math.abs(dxPct) > 0.1 || Math.abs(dyPct) > 0.1) canvasDrag.moved = true;
      canvasDrag.clip.x = Math.max(-100, Math.min(100, Math.round(canvasDrag.origX + dxPct)));
      canvasDrag.clip.y = Math.max(-100, Math.min(100, Math.round(canvasDrag.origY + dyPct)));
      this.project.isDirty = true;
      this.renderMonitor();
    });

    const finishCanvasDrag = () => {
      if (!canvasDrag) return;
      if (canvasDrag.moved) {
        this.pushHistory(canvasDrag.snapshot);
        this.renderInspector();
        this.onEditingChange?.();
      }
      canvasDrag = null;
      this.previewCanvas.classList.remove('dragging-clip');
    };
    this.previewCanvas.addEventListener('pointerup', finishCanvasDrag);
    this.previewCanvas.addEventListener('pointercancel', finishCanvasDrag);

    this.zoomSlider.addEventListener('input', () => {
      this.pxPerSec = Number(this.zoomSlider.value) || 90;
      this.renderTimeline();
    });

    document.getElementById('editSyncScreensBtn').addEventListener('click', () => {
      if (!this.project) return;
      this.stop();
      this.pushHistory();
      this.project.syncScreensToEditing(true);
      this.project.isDirty = true;
      this.renderAll();
      this.onEditingChange?.();
      showToast(t('editScreensSyncedToast'), 'fa-solid fa-rotate');
    });

    // Add Media Triggers
    document.getElementById('editAddImageBtn').addEventListener('click', () => {
      if (!this.project) return;
      this.imgInput.value = '';
      this.imgInput.click();
    });
    document.getElementById('editAddVideoBtn').addEventListener('click', () => {
      if (!this.project) return;
      this.vidInput.value = '';
      this.vidInput.click();
    });
    document.getElementById('editAddAudioBtn').addEventListener('click', () => {
      if (!this.project) return;
      this.audInput.value = '';
      this.audInput.click();
    });

    this.dubBtn.addEventListener('click', () => {
      if (!this.project) return;
      if (this.dubRecorder.isRecording) this.stopDubbing();
      else this.startDubbing();
    });

    document.getElementById('editAddTextBtn').addEventListener('click', () => {
      if (!this.project) return;
      this.pushHistory();
      const clip = {
        id: uid('clip'),
        track: 'text',
        type: 'text',
        name: 'Text',
        text: 'Alfnimator',
        startSec: Number(this.playheadSec.toFixed(2)),
        durationSec: 2.5,
        fontSize: 56,
        color: '#111111',
        borderColor: '#ffffff',
        borderWidth: 0,
        bgColor: '#ffffff',
        bgOpacity: 0,
        align: 'center',
        x: 0,
        y: 0,
        scale: 100,
        rotation: 0,
        opacity: 100,
      };
      this.project.editing.clips.push(clip);
      this.selectedClipId = clip.id;
      this.project.isDirty = true;
      this.renderAll();
      this.onEditingChange?.();
    });

    this.imgInput.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file || !this.project) return;
      try {
        const uploaded = await api.uploadProjectMedia(this.project.id, file);
        this.pushHistory();
        const clip = {
          id: uid('clip'),
          track: 'overlay',
          type: 'image',
          name: file.name.replace(/\.[^/.]+$/, '') || 'Image',
          src: uploaded.url,
          startSec: Number(this.playheadSec.toFixed(2)),
          durationSec: 3.0,
          x: 0,
          y: 0,
          scale: 100,
          rotation: 0,
          opacity: 100,
          blendMode: 'source-over',
        };
        this.project.editing.clips.push(clip);
        this.selectedClipId = clip.id;
        this.project.isDirty = true;
        this.renderAll();
        this.onEditingChange?.();
      } catch (err) {
        showToast(err.message || t('errUploadMedia'), 'fa-solid fa-triangle-exclamation');
      }
    });

    this.vidInput.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file || !this.project) return;
      try {
        const uploaded = await api.uploadProjectMedia(this.project.id, file);
        const dur = await probeMediaDuration(uploaded.url, 'video');
        this.pushHistory();
        const clip = {
          id: uid('clip'),
          track: 'overlay',
          type: 'video',
          name: file.name.replace(/\.[^/.]+$/, '') || 'Video',
          src: uploaded.url,
          startSec: Number(this.playheadSec.toFixed(2)),
          durationSec: Number(Math.max(0.5, dur).toFixed(2)),
          trimStartSec: 0,
          x: 0,
          y: 0,
          scale: 100,
          rotation: 0,
          opacity: 100,
          blendMode: 'source-over',
        };
        this.project.editing.clips.push(clip);
        this.selectedClipId = clip.id;
        this.project.isDirty = true;
        this.renderAll();
        this.onEditingChange?.();
      } catch (err) {
        showToast(err.message || t('errUploadMedia'), 'fa-solid fa-triangle-exclamation');
      }
    });

    this.audInput.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file || !this.project) return;
      try {
        const uploaded = await api.uploadProjectMedia(this.project.id, file);
        const dur = await probeMediaDuration(uploaded.url, 'audio');
        this.pushHistory();
        const clip = {
          id: uid('clip'),
          track: 'audio',
          type: 'audio',
          name: file.name.replace(/\.[^/.]+$/, '') || 'Audio',
          src: uploaded.url,
          startSec: Number(this.playheadSec.toFixed(2)),
          durationSec: Number(Math.max(0.5, dur).toFixed(2)),
          trimStartSec: 0,
          volume: 100,
          muted: false,
          fadeIn: 0,
          fadeOut: 0,
        };
        this.project.editing.clips.push(clip);
        this.selectedClipId = clip.id;
        this.project.isDirty = true;
        this.renderAll();
        this.onEditingChange?.();
      } catch (err) {
        showToast(err.message || t('errUploadMedia'), 'fa-solid fa-triangle-exclamation');
      }
    });

    // Quick Actions on Selected Clip
    document.getElementById('editDupClipBtn').addEventListener('click', () => {
      const clip = this.getSelectedClip();
      if (!clip || !this.project) return;
      this.pushHistory();
      const clone = {
        ...clip,
        id: uid('clip'),
        name: `${clip.name} Copy`,
        startSec: Number((clip.startSec + clip.durationSec).toFixed(2)),
      };
      this.project.editing.clips.push(clone);
      this.selectedClipId = clone.id;
      this.project.isDirty = true;
      this.renderAll();
      this.onEditingChange?.();
    });

    document.getElementById('editDelClipBtn').addEventListener('click', () => {
      this.deleteSelectedClip();
    });

    // Ruler Playhead Scrubbing
    let scrubbing = false;
    const scrubToEvent = (e) => {
      const rect = this.tracksCanvasEl.getBoundingClientRect();
      const x = Math.max(0, e.clientX - rect.left);
      this.playheadSec = Number((x / this.pxPerSec).toFixed(3));
      this.syncPlayheadUI();
      this.renderMonitor();
    };

    this.rulerEl.addEventListener('pointerdown', (e) => {
      if (this.isPlaying) this.stop();
      scrubbing = true;
      this.rulerEl.setPointerCapture(e.pointerId);
      scrubToEvent(e);
    });
    this.rulerEl.addEventListener('pointermove', (e) => {
      if (scrubbing) scrubToEvent(e);
    });
    this.rulerEl.addEventListener('pointerup', () => {
      scrubbing = false;
    });
  }

  /**
   * Split (Cut) the selected clip (or topmost clip under playhead) into 2 clips at playheadSec.
   * @return {boolean}
   */
  splitClipAtPlayhead() {
    if (!this.project) return false;
    this.stop();
    const cutAt = Number(this.playheadSec.toFixed(2));
    const isSplittable = (c) => cutAt > c.startSec + 0.08 && cutAt < c.startSec + c.durationSec - 0.08;

    let target = this.getSelectedClip();
    if (!target || !isSplittable(target)) {
      target = this.project.editing.clips.find(isSplittable) || null;
    }
    if (!target) {
      showToast(t('editSplitNoTargetToast'), 'fa-solid fa-scissors', 1800);
      return false;
    }

    this.pushHistory();
    const leftDur = Number((cutAt - target.startSec).toFixed(2));
    const rightDur = Number((target.startSec + target.durationSec - cutAt).toFixed(2));
    const rightTrimAdvance = target.type === 'screen'
      ? leftDur * (Number(target.speed) || 1)
      : leftDur;

    const rightClip = {
      ...target,
      id: uid('clip'),
      startSec: cutAt,
      durationSec: rightDur,
      trimStartSec: Number(((Number(target.trimStartSec) || 0) + rightTrimAdvance).toFixed(2)),
    };

    target.durationSec = leftDur;
    this.project.editing.clips.push(rightClip);
    this.selectedClipId = rightClip.id;
    this.project.isDirty = true;
    this.renderAll();
    this.onEditingChange?.();
    showToast(t('editSplitSuccessToast'), 'fa-solid fa-scissors', 1500);
    return true;
  }

  /**
   * Delete the currently selected clip in Editing Mode (supports Undo/Redo).
   * @return {boolean}
   */
  deleteSelectedClip() {
    if (!this.selectedClipId || !this.project) return false;
    this.pushHistory();
    this.stopAudioClip(this.selectedClipId);
    this.project.editing.clips = this.project.editing.clips.filter((c) => c.id !== this.selectedClipId);
    this.selectedClipId = null;
    this.project.isDirty = true;
    this.renderAll();
    this.onEditingChange?.();
    return true;
  }

  /**
   * Get currently selected clip object.
   * @return {object|null}
   */
  getSelectedClip() {
    if (!this.project || !this.selectedClipId) return null;
    return this.project.editing.clips.find((c) => c.id === this.selectedClipId) || null;
  }

  /**
   * Render Screens bin, NLE Timeline, Clip Inspector, and Preview Monitor.
   */
  renderAll() {
    if (!this.project) return;
    this.renderScreensBin();
    this.renderTimeline();
    this.renderInspector();
    this.renderMonitor();
  }

  /**
   * Render list of project Screens in the Left Panel (click + to append to Animation track).
   */
  renderScreensBin() {
    if (!this.project) return;
    this.screensBinEl.innerHTML = '';
    const fps = Math.max(1, this.project.fps || 12);

    this.project.screens.forEach((screen) => {
      const totalTicks = this.project.getScreenTotalTicks(screen);
      const dur = Math.max(0.2, Number((totalTicks / fps).toFixed(2)));
      const row = document.createElement('div');
      row.className = 'edit-screen-bin-item';
      row.innerHTML = `
        <div style="min-width:0;flex:1;">
          <div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"></div>
          <div class="control-val">${screen.frames.length}f · ${dur}s</div>
        </div>
        <button type="button" class="paper-btn icon-sm" title="${t('addBtn')}"><i class="fa-solid fa-plus"></i></button>
      `;
      row.querySelector('div > div').textContent = screen.title;
      row.querySelector('button').addEventListener('click', () => {
        this.pushHistory();
        const screenClips = this.project.editing.clips.filter((c) => c.track === 'screen');
        const endSec = screenClips.reduce((m, c) => Math.max(m, c.startSec + c.durationSec), 0);
        const clip = {
          id: uid('clip'),
          track: 'screen',
          type: 'screen',
          screenId: screen.id,
          name: screen.title,
          startSec: Number(endSec.toFixed(2)),
          durationSec: dur,
          speed: 1,
          x: 0,
          y: 0,
          scale: 100,
          rotation: 0,
          opacity: 100,
        };
        this.project.editing.clips.push(clip);
        this.selectedClipId = clip.id;
        this.project.isDirty = true;
        this.renderAll();
        this.onEditingChange?.();
      });
      this.screensBinEl.appendChild(row);
    });
  }

  /**
   * Render Multi-Track NLE Timeline ruler, clips, drag-to-move, and right-edge resize handles.
   */
  renderTimeline() {
    if (!this.project) return;
    const totalDur = Math.max(8, this.project.getEditingDuration() + 4);
    const totalW = Math.ceil(totalDur * this.pxPerSec);
    this.tracksCanvasEl.style.width = `${totalW}px`;

    // Ruler ticks
    this.rulerEl.innerHTML = '';
    for (let s = 0; s <= Math.ceil(totalDur); s++) {
      const tick = document.createElement('div');
      tick.className = 'edit-ruler-tick';
      tick.style.left = `${s * this.pxPerSec}px`;
      tick.textContent = `${s}s`;
      this.rulerEl.appendChild(tick);
    }

    const iconFor = (type) => {
      if (type === 'screen') return 'fa-solid fa-clapperboard';
      if (type === 'image') return 'fa-regular fa-image';
      if (type === 'video') return 'fa-solid fa-video';
      if (type === 'text') return 'fa-solid fa-font';
      return 'fa-solid fa-music';
    };

    // Pack clips per track into non-overlapping stacked sub-rows (like layers)
    const ROW_H = 40;
    const trackNames = ['text', 'overlay', 'screen', 'audio'];

    for (const trackName of trackNames) {
      const lane = this.lanes[trackName];
      const header = this.trackHeaders[trackName];
      if (!lane) continue;
      lane.innerHTML = '';

      const trackClips = this.project.editing.clips
        .filter((c) => c.track === trackName)
        .sort((a, b) => a.startSec - b.startSec);

      // Greedy interval packing into sub-rows
      const rowEnds = [];
      const placed = trackClips.map((clip) => {
        let rowIdx = rowEnds.findIndex((endSec) => clip.startSec >= endSec - 0.01);
        if (rowIdx === -1) {
          rowIdx = rowEnds.length;
          rowEnds.push(0);
        }
        rowEnds[rowIdx] = clip.startSec + clip.durationSec;
        return { clip, rowIdx };
      });

      const subRowCount = Math.max(1, rowEnds.length);
      const laneHeight = subRowCount * ROW_H;
      lane.style.height = `${laneHeight}px`;
      if (header) header.style.height = `${laneHeight}px`;

      for (const { clip, rowIdx } of placed) {
        const el = document.createElement('div');
        el.className = 'edit-clip';
        if (clip.id === this.selectedClipId) el.classList.add('selected');
        el.style.left = `${clip.startSec * this.pxPerSec}px`;
        el.style.top = `${rowIdx * ROW_H + 4}px`;
        el.style.width = `${Math.max(22, clip.durationSec * this.pxPerSec)}px`;
        el.innerHTML = `<i class="${iconFor(clip.type)}"></i><span class="edit-clip-name"></span><div class="edit-clip-resize"></div>`;
        el.querySelector('.edit-clip-name').textContent = clip.type === 'text' ? (clip.text || clip.name) : clip.name;

        // Drag clip body horizontally to reposition startSec
        el.addEventListener('pointerdown', (e) => {
          if (e.target.classList.contains('edit-clip-resize')) return;
          e.stopPropagation();
          this.selectedClipId = clip.id;
          this.renderInspector();
          this.tracksCanvasEl.querySelectorAll('.edit-clip').forEach((c) => c.classList.remove('selected'));
          el.classList.add('selected');

          const startX = e.clientX;
          const origStart = clip.startSec;
          const snap = this.captureHistorySnapshot();
          let moved = false;
          el.setPointerCapture(e.pointerId);

          const onMove = (ev) => {
            const dx = ev.clientX - startX;
            if (Math.abs(dx) > 2) moved = true;
            const nextStart = Math.max(0, Math.round((origStart + dx / this.pxPerSec) * 20) / 20);
            clip.startSec = Number(nextStart.toFixed(2));
            el.style.left = `${clip.startSec * this.pxPerSec}px`;
            this.project.isDirty = true;
            this.renderMonitor();
          };
          const onUp = () => {
            el.removeEventListener('pointermove', onMove);
            el.removeEventListener('pointerup', onUp);
            if (moved) this.pushHistory(snap);
            this.renderTimeline();
            this.renderInspector();
            this.onEditingChange?.();
          };
          el.addEventListener('pointermove', onMove);
          el.addEventListener('pointerup', onUp);
        });

        // Drag right edge handle to resize durationSec
        const resizeHandle = el.querySelector('.edit-clip-resize');
        resizeHandle.addEventListener('pointerdown', (e) => {
          e.stopPropagation();
          this.selectedClipId = clip.id;
          const startX = e.clientX;
          const origDur = clip.durationSec;
          const snap = this.captureHistorySnapshot();
          let resized = false;
          resizeHandle.setPointerCapture(e.pointerId);

          const onMove = (ev) => {
            const dx = ev.clientX - startX;
            if (Math.abs(dx) > 2) resized = true;
            const nextDur = Math.max(0.2, Math.round((origDur + dx / this.pxPerSec) * 20) / 20);
            clip.durationSec = Number(nextDur.toFixed(2));
            el.style.width = `${Math.max(22, clip.durationSec * this.pxPerSec)}px`;
            this.project.isDirty = true;
            this.renderMonitor();
          };
          const onUp = () => {
            resizeHandle.removeEventListener('pointermove', onMove);
            resizeHandle.removeEventListener('pointerup', onUp);
            if (resized) this.pushHistory(snap);
            this.renderTimeline();
            this.renderInspector();
            this.onEditingChange?.();
          };
          resizeHandle.addEventListener('pointermove', onMove);
          resizeHandle.addEventListener('pointerup', onUp);
        });

        lane.appendChild(el);
      }
    }

    this.syncPlayheadUI();
  }

  /**
   * Render Clip Properties Inspector in the Right Panel for the selected clip.
   */
  renderInspector() {
    const clip = this.getSelectedClip();
    this.quickActionsEl.classList.toggle('hidden', !clip);
    this.propsBodyEl.innerHTML = '';

    if (!clip) {
      this.propsBodyEl.innerHTML = `<p class="tool-ctrl-hint">${t('editSelectClipHint')}</p>`;
      return;
    }

    const notify = () => {
      this.project.isDirty = true;
      this.renderTimeline();
      this.renderMonitor();
      this.onEditingChange?.();
    };

    const addSlider = (label, key, min, max, step = 1, suffix = '') => {
      const row = document.createElement('div');
      row.className = 'control-row';
      const val = clip[key] ?? 0;
      row.innerHTML = `
        <div class="control-label-line">
          <span>${label}</span>
          <span class="control-val">${val}${suffix}</span>
        </div>
        <input class="paper-slider" type="range" min="${min}" max="${max}" step="${step}" value="${val}" />
      `;
      const valSpan = row.querySelector('.control-val');
      const sliderEl = row.querySelector('input');
      sliderEl.addEventListener('pointerdown', () => this.pushHistory());
      sliderEl.addEventListener('input', (e) => {
        clip[key] = Number(e.target.value);
        valSpan.textContent = `${clip[key]}${suffix}`;
        notify();
      });
      this.propsBodyEl.appendChild(row);
    };

    const addNumRow = (labelA, keyA, labelB, keyB, step = 0.1, min = 0) => {
      const row = document.createElement('div');
      row.className = 'form-row';
      row.innerHTML = `
        <div class="form-group">
          <label class="form-label">${labelA}</label>
          <input class="paper-input compact" type="number" step="${step}" min="${min}" value="${clip[keyA] ?? 0}" />
        </div>
        <div class="form-group">
          <label class="form-label">${labelB}</label>
          <input class="paper-input compact" type="number" step="${step}" min="${min}" value="${clip[keyB] ?? 0}" />
        </div>
      `;
      const inputs = row.querySelectorAll('input');
      inputs[0].addEventListener('change', () => {
        this.pushHistory();
        clip[keyA] = Math.max(min, Number(inputs[0].value) || 0);
        notify();
      });
      inputs[1].addEventListener('change', () => {
        this.pushHistory();
        clip[keyB] = Math.max(min, Number(inputs[1].value) || 0);
        notify();
      });
      this.propsBodyEl.appendChild(row);
    };

    // Clip Name
    const nameGroup = document.createElement('div');
    nameGroup.className = 'form-group';
    nameGroup.innerHTML = `<label class="form-label">${t('editClipName')}</label><input class="paper-input compact" type="text" />`;
    const nameInput = nameGroup.querySelector('input');
    nameInput.value = clip.name || '';
    nameInput.addEventListener('input', () => {
      clip.name = nameInput.value;
      this.project.isDirty = true;
      this.renderTimeline();
    });
    this.propsBodyEl.appendChild(nameGroup);

    // Timing: Start & Duration
    addNumRow(t('editStartSec'), 'startSec', t('editDurationSec'), 'durationSec', 0.1, 0);

    // Type-specific properties
    if (clip.type === 'text') {
      const txtGroup = document.createElement('div');
      txtGroup.className = 'form-group';
      txtGroup.innerHTML = `<label class="form-label">${t('editTextContent')}</label><textarea class="paper-input compact" rows="2"></textarea>`;
      const ta = txtGroup.querySelector('textarea');
      ta.value = clip.text || '';
      ta.addEventListener('input', () => {
        clip.text = ta.value;
        notify();
      });
      this.propsBodyEl.appendChild(txtGroup);

      const colorRow = document.createElement('div');
      colorRow.className = 'form-row';
      colorRow.innerHTML = `
        <div class="form-group">
          <label class="form-label">${t('editTextColor')}</label>
          <button type="button" class="paper-btn text-color-pick" style="width:100%;justify-content:flex-start;padding:4px 8px;font-size:11px;font-family:var(--font-mono);">
            <span class="swatch-preview" style="width:14px;height:14px;border:1.5px solid var(--border-ink);background:${clip.color || '#111111'};display:inline-block;"></span>
            <span class="hex-txt">${clip.color || '#111111'}</span>
          </button>
        </div>
        <div class="form-group">
          <label class="form-label">${t('editTextBgColor')}</label>
          <button type="button" class="paper-btn bg-color-pick" style="width:100%;justify-content:flex-start;padding:4px 8px;font-size:11px;font-family:var(--font-mono);">
            <span class="swatch-preview" style="width:14px;height:14px;border:1.5px solid var(--border-ink);background:${clip.bgColor || '#ffffff'};display:inline-block;"></span>
            <span class="hex-txt">${clip.bgColor || '#ffffff'}</span>
          </button>
        </div>
      `;

      const textPickBtn = colorRow.querySelector('.text-color-pick');
      textPickBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.pushHistory();
        openColorPickerPopover(textPickBtn, clip.color || '#111111', (hex) => {
          clip.color = hex;
          textPickBtn.querySelector('.swatch-preview').style.background = hex;
          textPickBtn.querySelector('.hex-txt').textContent = hex;
          this.project.isDirty = true;
          this.renderMonitor();
          this.onEditingChange?.();
        });
      });

      const bgPickBtn = colorRow.querySelector('.bg-color-pick');
      bgPickBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.pushHistory();
        openColorPickerPopover(bgPickBtn, clip.bgColor || '#ffffff', (hex) => {
          clip.bgColor = hex;
          bgPickBtn.querySelector('.swatch-preview').style.background = hex;
          bgPickBtn.querySelector('.hex-txt').textContent = hex;
          this.project.isDirty = true;
          this.renderMonitor();
          this.onEditingChange?.();
        });
      });
      this.propsBodyEl.appendChild(colorRow);

      // Text Border Color Picker + Border Width Slider
      const borderRow = document.createElement('div');
      borderRow.className = 'form-group';
      borderRow.innerHTML = `
        <label class="form-label">${t('editTextBorderColor')}</label>
        <button type="button" class="paper-btn border-color-pick" style="width:100%;justify-content:flex-start;padding:4px 8px;font-size:11px;font-family:var(--font-mono);">
          <span class="swatch-preview" style="width:14px;height:14px;border:1.5px solid var(--border-ink);background:${clip.borderColor || '#ffffff'};display:inline-block;"></span>
          <span class="hex-txt">${clip.borderColor || '#ffffff'}</span>
        </button>
      `;
      const borderPickBtn = borderRow.querySelector('.border-color-pick');
      borderPickBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.pushHistory();
        openColorPickerPopover(borderPickBtn, clip.borderColor || '#ffffff', (hex) => {
          clip.borderColor = hex;
          borderPickBtn.querySelector('.swatch-preview').style.background = hex;
          borderPickBtn.querySelector('.hex-txt').textContent = hex;
          this.project.isDirty = true;
          this.renderMonitor();
          this.onEditingChange?.();
        });
      });
      this.propsBodyEl.appendChild(borderRow);

      addSlider(t('editTextBorderWidth'), 'borderWidth', 0, 20, 1, ' px');
      addSlider(t('editFontSize'), 'fontSize', 14, 180, 2, ' px');
      addSlider(t('editTextBgOpacity'), 'bgOpacity', 0, 100, 5, '%');
    }

    if (clip.type === 'screen') {
      addSlider(t('editSpeed'), 'speed', 0.25, 3, 0.25, 'x');
    }

    if (clip.type === 'video') {
      addNumRow(t('editTrimStart'), 'trimStartSec', t('opacityLabel'), 'opacity', 0.1, 0);
    }

    if (clip.type === 'image' || clip.type === 'video') {
      const blendGroup = document.createElement('div');
      blendGroup.className = 'form-group';
      blendGroup.innerHTML = `<label class="form-label">${t('editBlendMode')}</label>`;
      const sel = createCustomSelect({
        value: clip.blendMode || 'source-over',
        options: BLEND_MODES,
        onChange: (val) => {
          this.pushHistory();
          clip.blendMode = val;
          notify();
        },
      });
      blendGroup.appendChild(sel.element);
      this.propsBodyEl.appendChild(blendGroup);

      // Green Screen (Chroma Key) Controls
      const chromaBtn = document.createElement('button');
      chromaBtn.type = 'button';
      chromaBtn.className = `paper-btn ${clip.chromaEnabled ? 'active' : ''}`;
      chromaBtn.style.width = '100%';
      chromaBtn.style.fontSize = '12px';
      chromaBtn.innerHTML = `<i class="fa-solid fa-wand-sparkles"></i><span>${t('editGreenScreen')}</span>`;
      chromaBtn.addEventListener('click', () => {
        this.pushHistory();
        clip.chromaEnabled = !clip.chromaEnabled;
        if (clip.chromaColor == null) clip.chromaColor = '#00ff00';
        if (clip.chromaSimilarity == null) clip.chromaSimilarity = 38;
        if (clip.chromaSmoothness == null) clip.chromaSmoothness = 14;
        this.renderInspector();
        notify();
      });
      this.propsBodyEl.appendChild(chromaBtn);

      if (clip.chromaEnabled) {
        const keyRow = document.createElement('div');
        keyRow.className = 'form-group';
        keyRow.innerHTML = `
          <label class="form-label">${t('editChromaColor')}</label>
          <div style="display:flex;gap:5px;align-items:center;">
            <input class="paper-input compact" type="text" value="${clip.chromaColor || '#00ff00'}" style="flex:1;" />
            <button type="button" class="paper-btn icon-sm" title="Green (#00ff00)" style="background:#00ff00;"></button>
            <button type="button" class="paper-btn icon-sm" title="Blue (#0000ff)" style="background:#0000ff;"></button>
          </div>
        `;
        const keyInput = keyRow.querySelector('input');
        const quickBtns = keyRow.querySelectorAll('button');
        keyInput.addEventListener('change', () => {
          this.pushHistory();
          clip.chromaColor = keyInput.value.trim() || '#00ff00';
          notify();
        });
        quickBtns[0].addEventListener('click', () => {
          this.pushHistory();
          clip.chromaColor = '#00ff00';
          keyInput.value = '#00ff00';
          notify();
        });
        quickBtns[1].addEventListener('click', () => {
          this.pushHistory();
          clip.chromaColor = '#0000ff';
          keyInput.value = '#0000ff';
          notify();
        });
        this.propsBodyEl.appendChild(keyRow);

        addSlider(t('editChromaSimilarity'), 'chromaSimilarity', 5, 90, 1, '%');
        addSlider(t('editChromaSmoothness'), 'chromaSmoothness', 0, 45, 1, '%');
      }
    }

    if (clip.track !== 'audio') {
      addSlider('Position X', 'x', -100, 100, 1, '%');
      addSlider('Position Y', 'y', -100, 100, 1, '%');
      addSlider(t('scaleLabel'), 'scale', 10, 300, 5, '%');
      addSlider(t('rotationLabel'), 'rotation', -180, 180, 1, '°');
      if (clip.type !== 'video') {
        addSlider(t('opacityLabel'), 'opacity', 0, 100, 1, '%');
      }
    } else {
      addSlider(t('editVolume'), 'volume', 0, 150, 5, '%');
      addNumRow(t('editFadeIn'), 'fadeIn', t('editFadeOut'), 'fadeOut', 0.1, 0);
      addNumRow(t('editTrimStart'), 'trimStartSec', t('editDurationSec'), 'durationSec', 0.1, 0);

      const muteBtn = document.createElement('button');
      muteBtn.type = 'button';
      muteBtn.className = `paper-btn ${clip.muted ? 'active' : ''}`;
      muteBtn.style.width = '100%';
      muteBtn.style.fontSize = '12px';
      muteBtn.innerHTML = `<i class="fa-solid ${clip.muted ? 'fa-volume-xmark' : 'fa-volume-high'}"></i><span>${clip.muted ? t('editMuted') : t('editUnmuted')}</span>`;
      muteBtn.addEventListener('click', () => {
        this.pushHistory();
        clip.muted = !clip.muted;
        if (clip.muted) this.stopAudioClip(clip.id);
        this.renderInspector();
        notify();
      });
      this.propsBodyEl.appendChild(muteBtn);

      // Clean Vocal Toggle & Preset Controls
      const cleanBtn = document.createElement('button');
      cleanBtn.type = 'button';
      cleanBtn.className = `paper-btn ${clip.cleanVocal ? 'active' : ''}`;
      cleanBtn.style.width = '100%';
      cleanBtn.style.fontSize = '12px';
      cleanBtn.innerHTML = `<i class="fa-solid fa-microphone-lines"></i><span>${t('editCleanVocal')}</span>`;
      cleanBtn.addEventListener('click', () => {
        this.pushHistory();
        clip.cleanVocal = !clip.cleanVocal;
        if (!clip.vocalPreset) clip.vocalPreset = 'studio';
        if (clip.noiseGate == null) clip.noiseGate = 45;
        this.stopAudioClip(clip.id);
        this.renderInspector();
        notify();
      });
      this.propsBodyEl.appendChild(cleanBtn);

      if (clip.cleanVocal) {
        const presetGroup = document.createElement('div');
        presetGroup.className = 'form-group';
        presetGroup.innerHTML = `<label class="form-label">${t('editVocalPreset')}</label>`;
        const presetSel = createCustomSelect({
          value: clip.vocalPreset || 'studio',
          options: Object.values(VOCAL_PRESETS).map((p) => ({ value: p.id, label: t(p.labelKey) })),
          onChange: (val) => {
            this.pushHistory();
            clip.vocalPreset = val;
            this.stopAudioClip(clip.id);
            notify();
          },
        });
        presetGroup.appendChild(presetSel.element);
        this.propsBodyEl.appendChild(presetGroup);

        addSlider(t('editNoiseGate'), 'noiseGate', 0, 100, 5, '%');
      }
    }
  }

  /**
   * Sync playhead vertical red line and time display readout.
   */
  syncPlayheadUI() {
    if (!this.project) return;
    this.playheadEl.style.left = `${this.playheadSec * this.pxPerSec}px`;
    this.timeDisplayEl.textContent = `${formatTime(this.playheadSec)} / ${formatTime(this.project.getEditingDuration())}`;
  }

  /**
   * Render current playhead timestamp onto the Editing preview monitor canvas.
   */
  async renderMonitor() {
    if (!this.project || !this.isActive || this.renderBusy) return;
    this.renderBusy = true;
    try {
      await renderEditingFrame(this.project, this.previewCtx, this.playheadSec, { exactVideoSeek: false });
    } finally {
      this.renderBusy = false;
    }
  }

  /**
   * Stop and dispose a single playing audio graph entry.
   * @param {string} clipId
   */
  stopAudioClip(clipId) {
    const entry = this.activeAudioNodes.get(clipId);
    if (entry) {
      entry.audio.pause();
      try { entry.source?.disconnect(); } catch {}
      try { entry.gainNode?.disconnect(); } catch {}
      this.activeAudioNodes.delete(clipId);
    }
  }

  /**
   * Stop all playing audio clips.
   */
  stopAllAudio() {
    for (const id of [...this.activeAudioNodes.keys()]) {
      this.stopAudioClip(id);
    }
  }

  /**
   * Sync live audio clips playback with current playheadSec, applying Clean Vocal DSP + Noise Gate when enabled.
   */
  syncLiveAudio() {
    if (!this.project || !this.isPlaying) return;
    const audioClips = this.project.editing.clips.filter((c) => c.track === 'audio');
    const activeIds = new Set();

    for (const clip of audioClips) {
      const inRange = !clip.muted &&
        clip.src &&
        this.playheadSec >= clip.startSec &&
        this.playheadSec < clip.startSec + clip.durationSec;

      if (!inRange) {
        this.stopAudioClip(clip.id);
        continue;
      }

      activeIds.add(clip.id);
      let entry = this.activeAudioNodes.get(clip.id);
      const targetTime = Math.max(0, (clip.trimStartSec || 0) + (this.playheadSec - clip.startSec));

      // Rebuild audio graph if cleanVocal or preset changed while playing
      if (entry && (entry.cleanVocal !== Boolean(clip.cleanVocal) || entry.vocalPreset !== (clip.vocalPreset || 'studio'))) {
        this.stopAudioClip(clip.id);
        entry = null;
      }

      if (!entry) {
        if (!this.liveAudioCtx) {
          this.liveAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
        }
        if (this.liveAudioCtx.state === 'suspended') {
          this.liveAudioCtx.resume().catch(() => {});
        }
        const audio = new Audio(clip.src);
        audio.crossOrigin = 'anonymous';
        audio.currentTime = targetTime;

        const source = this.liveAudioCtx.createMediaElementSource(audio);
        const gainNode = this.liveAudioCtx.createGain();
        const gateNode = this.liveAudioCtx.createGain();
        const analyser = this.liveAudioCtx.createAnalyser();
        analyser.fftSize = 256;

        gainNode.gain.value = Math.max(0, Math.min(2, (clip.volume ?? 100) / 100));
        gateNode.gain.value = 1;

        if (clip.cleanVocal) {
          connectVocalDspChain(this.liveAudioCtx, source, analyser, clip.vocalPreset || 'studio');
          analyser.connect(gateNode);
          gateNode.connect(gainNode);
        } else {
          source.connect(gainNode);
        }
        gainNode.connect(this.liveAudioCtx.destination);

        audio.play().catch(() => {});
        entry = {
          audio,
          source,
          gainNode,
          gateNode,
          analyser,
          buf: new Float32Array(analyser.fftSize),
          cleanVocal: Boolean(clip.cleanVocal),
          vocalPreset: clip.vocalPreset || 'studio',
        };
        this.activeAudioNodes.set(clip.id, entry);
      } else {
        entry.gainNode.gain.value = Math.max(0, Math.min(2, (clip.volume ?? 100) / 100));
        if (Math.abs(entry.audio.currentTime - targetTime) > 0.25) {
          entry.audio.currentTime = targetTime;
        }
        // Live Noise Gate envelope on playback when Clean Vocal is ON
        if (entry.cleanVocal && (clip.noiseGate ?? 45) > 0) {
          entry.analyser.getFloatTimeDomainData(entry.buf);
          let sumSq = 0;
          for (let i = 0; i < entry.buf.length; i++) sumSq += entry.buf[i] * entry.buf[i];
          const rms = Math.sqrt(sumSq / entry.buf.length);
          const preset = VOCAL_PRESETS[clip.vocalPreset || 'studio'] || VOCAL_PRESETS.studio;
          const thresh = preset.gateBase * (0.4 + ((clip.noiseGate ?? 45) / 100) * 1.8);
          const targetGate = rms < thresh ? Math.pow(rms / thresh, 2.5) : 1;
          entry.gateNode.gain.setTargetAtTime(targetGate, this.liveAudioCtx.currentTime, 0.025);
        }
      }
    }

    for (const id of [...this.activeAudioNodes.keys()]) {
      if (!activeIds.has(id)) this.stopAudioClip(id);
    }
  }

  /**
   * Start clean vocal dubbing synced with the Editing monitor playback from current playheadSec.
   */
  async startDubbing() {
    if (!this.project || this.dubRecorder.isRecording) return;
    try {
      this.stop();
      this.dubStartSec = Number(this.playheadSec.toFixed(2));
      await this.dubRecorder.start();
      this.dubBtn.classList.add('recording');
      this.dubLabel.textContent = t('editDubStop');
      this.dubMeterWrap.classList.remove('hidden');
      // Play visual monitor along with dubbing so animator can voice-act in sync
      this.play();
      showToast(t('editDubStartedToast'), 'fa-solid fa-microphone', 1800);
    } catch (err) {
      showToast(err.message || t('editDubMicError'), 'fa-solid fa-triangle-exclamation', 3200);
    }
  }

  /**
   * Stop vocal dubbing, upload clean WAV to Bun backend, and insert clip on Audio Track.
   */
  async stopDubbing() {
    if (!this.dubRecorder.isRecording) return;
    this.stop();
    this.dubBtn.classList.remove('recording');
    this.dubLabel.textContent = t('editDubStart');
    this.dubMeterWrap.classList.add('hidden');
    this.dubMeterFill.style.width = '0%';

    const result = await this.dubRecorder.stop();
    if (!result || !this.project) return;

    try {
      const dubCount = this.project.editing.clips.filter((c) => c.track === 'audio').length + 1;
      const fileName = `dub_${dubCount}_${Date.now()}.wav`;
      const wavFile = new File([result.blob], fileName, { type: 'audio/wav' });
      const uploaded = await api.uploadProjectMedia(this.project.id, wavFile);

      this.pushHistory();
      const clip = {
        id: uid('clip'),
        track: 'audio',
        type: 'audio',
        name: `Voice Dubbing ${dubCount}`,
        src: uploaded.url,
        startSec: this.dubStartSec,
        durationSec: result.durationSec,
        trimStartSec: 0,
        volume: 100,
        muted: false,
        fadeIn: 0.05,
        fadeOut: 0.05,
        cleanVocal: true,
        vocalPreset: 'studio',
        noiseGate: 45,
      };
      this.project.editing.clips.push(clip);
      this.selectedClipId = clip.id;
      this.project.isDirty = true;
      this.renderAll();
      this.onEditingChange?.();
      showToast(t('editDubSavedToast', { dur: result.durationSec }), 'fa-solid fa-microphone');
    } catch (err) {
      showToast(err.message || t('errUploadMedia'), 'fa-solid fa-triangle-exclamation');
    }
  }

  /**
   * Toggle Editing timeline playback (or stop dubbing if currently recording).
   */
  togglePlay() {
    if (this.dubRecorder.isRecording) {
      this.stopDubbing();
      return;
    }
    if (this.isPlaying) this.stop();
    else this.play();
  }

  /**
   * Start real-time Editing playback loop.
   */
  play() {
    if (!this.project) return;
    const totalDur = this.project.getEditingDuration();
    if (this.playheadSec >= totalDur) this.playheadSec = 0;
    this.isPlaying = true;
    this.lastFrameTime = performance.now();
    this.syncPlayIcons();

    const tick = (now) => {
      if (!this.isPlaying || !this.project) return;
      const dt = (now - this.lastFrameTime) / 1000;
      this.lastFrameTime = now;
      this.playheadSec += dt;

      const dur = this.project.getEditingDuration();
      if (this.playheadSec >= dur) {
        this.playheadSec = 0;
        this.stopAllAudio();
      }

      this.syncPlayheadUI();
      this.syncLiveAudio();
      this.renderMonitor();
      this.rafId = requestAnimationFrame(tick);
    };

    this.rafId = requestAnimationFrame(tick);
  }

  /**
   * Stop Editing playback loop and silence all audio.
   */
  stop() {
    if (!this.isPlaying) return;
    this.isPlaying = false;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = null;
    this.stopAllAudio();
    this.syncPlayIcons();
  }

  /**
   * Sync Play/Stop icons on both Editing transport bar and Top Bar.
   */
  syncPlayIcons() {
    const icon = this.isPlaying ? '<i class="fa-solid fa-stop"></i>' : '<i class="fa-solid fa-play"></i>';
    this.playBtn.innerHTML = icon;
    if (this.isActive && this.topPlayBtn) {
      this.topPlayBtn.innerHTML = icon;
      this.topPlayBtn.classList.toggle('active', this.isPlaying);
    }
  }
}
