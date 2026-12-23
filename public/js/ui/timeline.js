// Bottom Animation Timeline: Frames, Multi-select, Sort/Dup/Del, Onion Skin, FPS, Playback, Start-Play Marker, Multi-Screen Strip
import * as api from '../api.js';
import { promptDialog, showToast } from './dialog.js';
import { resizeCanvas } from '../engine/projectModel.js';
import { t } from '../i18n.js';

export class TimelineUI {
  /**
   * @param {{onFrameChange: Function, onPlayStateChange: Function}} callbacks
   */
  constructor({ onFrameChange, onPlayStateChange }) {
    this.onFrameChange = onFrameChange;
    this.onPlayStateChange = onPlayStateChange;

    this.project = null;
    this.framesEl = document.getElementById('timelineFrames');
    this.screenTabsEl = document.getElementById('screenTabs');
    this.fpsInput = document.getElementById('tlFpsInput');
    this.playBtn = document.getElementById('tlPlayBtn');
    this.topPlayBtn = document.getElementById('topPlayBtn');
    this.onionToggleBtn = document.getElementById('tlOnionToggleBtn');
    this.onionSettingsBtn = document.getElementById('tlOnionSettingsBtn');

    this.isPlaying = false;
    this.playRafId = null;
    this.onionPopover = null;
    this.draggedFrameIndex = null;

    this.bindEvents();
  }

  /**
   * Attach project model to TimelineUI.
   * @param {import('../engine/projectModel.js').ProjectModel} project
   */
  setProject(project) {
    this.stop();
    this.project = project;
    this.fpsInput.value = project.fps;
    this.syncOnionButton();
    this.render();
  }

  /**
   * Bind timeline toolbar actions.
   */
  bindEvents() {
    document.getElementById('tlStartBtn').addEventListener('click', () => {
      if (!this.project) return;
      this.goToFrame(0);
    });

    document.getElementById('tlEndBtn').addEventListener('click', () => {
      if (!this.project) return;
      this.goToFrame(this.project.frames.length - 1);
    });

    document.getElementById('tlPrevBtn').addEventListener('click', () => this.stepFrame(-1));
    document.getElementById('tlNextBtn').addEventListener('click', () => this.stepFrame(1));

    this.playBtn.addEventListener('click', () => this.togglePlay());

    this.fpsInput.addEventListener('change', () => {
      if (!this.project) return;
      const val = Math.max(1, Math.min(60, Number(this.fpsInput.value) || 12));
      this.fpsInput.value = val;
      this.project.fps = val;
      this.project.isDirty = true;
      if (this.isPlaying) {
        this.stop();
        this.play();
      }
    });

    document.getElementById('tlAddFrameBtn').addEventListener('click', () => this.addFrame());
    document.getElementById('tlDupFrameBtn').addEventListener('click', () => this.duplicateFrames());
    document.getElementById('tlDupReverseFrameBtn').addEventListener('click', () => this.duplicateFramesReverse());
    document.getElementById('tlDelFrameBtn').addEventListener('click', () => this.deleteFrames());

    document.getElementById('tlSelectAllBtn').addEventListener('click', () => {
      if (!this.project) return;
      if (this.project.selectedFrameIndices.size === this.project.frames.length) {
        this.project.selectedFrameIndices = new Set([this.project.currentFrameIndex]);
      } else {
        this.project.selectedFrameIndices = new Set(this.project.frames.map((_, i) => i));
      }
      this.render();
    });

    document.getElementById('tlMoveLeftBtn').addEventListener('click', () => {
      if (!this.project) return;
      if (this.project.moveSelectedFrames(-1)) {
        this.render();
        this.onFrameChange();
      }
    });

    document.getElementById('tlMoveRightBtn').addEventListener('click', () => {
      if (!this.project) return;
      if (this.project.moveSelectedFrames(1)) {
        this.render();
        this.onFrameChange();
      }
    });

    document.getElementById('tlReverseBtn').addEventListener('click', () => {
      if (!this.project) return;
      this.project.reverseSelectedFrames();
      this.render();
      this.onFrameChange();
      showToast(t('reversedToast'), 'fa-solid fa-arrow-right-arrow-left');
    });

    this.onionToggleBtn.addEventListener('click', () => {
      if (!this.project) return;
      this.project.onionSkin.enabled = !this.project.onionSkin.enabled;
      this.syncOnionButton();
      this.onFrameChange();
    });

    this.onionSettingsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleOnionPopover();
    });

    // Screen Strip Controls
    document.getElementById('addScreenBtn').addEventListener('click', async () => {
      if (!this.project) return;
      this.stop();
      const defaultTitle = `Screen ${this.project.screens.length + 1}`;
      const title = await promptDialog({
        title: t('addScreenTitle'),
        label: t('screenTitleLabel'),
        defaultValue: defaultTitle,
        confirmLabel: t('addBtn'),
      });
      if (title === null) return;
      this.project.addScreen(title || defaultTitle);
      this.render();
      this.onFrameChange();
      showToast(t('screenAddedToast', { title: this.project.getCurrentScreen().title }), 'fa-solid fa-clapperboard');
    });

    document.getElementById('dupScreenBtn').addEventListener('click', () => {
      if (!this.project) return;
      this.stop();
      this.project.duplicateCurrentScreen();
      this.render();
      this.onFrameChange();
      showToast(t('screenDuplicatedToast'), 'fa-regular fa-copy');
    });

    document.getElementById('delScreenBtn').addEventListener('click', () => {
      if (!this.project) return;
      this.stop();
      if (!this.project.deleteCurrentScreen()) {
        showToast(t('minOneScreenToast'), 'fa-solid fa-circle-info');
        return;
      }
      this.render();
      this.onFrameChange();
      showToast(t('screenDeletedToast'), 'fa-regular fa-trash-can');
    });
  }

  /**
   * Sync active highlight on Onion Skin button.
   */
  syncOnionButton() {
    if (!this.project) return;
    this.onionToggleBtn.classList.toggle('active', this.project.onionSkin.enabled);
  }

  /**
   * Toggle custom PaperStyle popover for Onion Skin settings (prev green, next red defaults).
   */
  toggleOnionPopover() {
    if (this.onionPopover) {
      this.onionPopover.cleanup();
      this.onionPopover = null;
      return;
    }
    if (!this.project) return;

    const os = this.project.onionSkin;
    const rect = this.onionSettingsBtn.getBoundingClientRect();
    const pop = document.createElement('div');
    pop.className = 'paper-popover';
    pop.style.right = `${Math.max(12, window.innerWidth - rect.right)}px`;
    pop.style.bottom = `${window.innerHeight - rect.top + 8}px`;

    pop.innerHTML = `
      <div class="panel-header" style="margin-bottom:8px;">
        <span class="panel-title">${t('onionSkinLabel')}</span>
      </div>
      <div class="control-row">
        <div class="control-label-line"><span>${t('onionPrevLabel')}</span><span id="osPrevVal" class="control-val">${os.prevCount}</span></div>
        <input id="osPrevRange" class="paper-slider" type="range" min="0" max="5" value="${os.prevCount}" />
      </div>
      <div class="control-row">
        <div class="control-label-line"><span>${t('onionNextLabel')}</span><span id="osNextVal" class="control-val">${os.nextCount}</span></div>
        <input id="osNextRange" class="paper-slider" type="range" min="0" max="5" value="${os.nextCount}" />
      </div>
      <div class="control-row">
        <div class="control-label-line"><span>${t('opacityLabel')}</span><span id="osOpacityVal" class="control-val">${Math.round(os.opacity * 100)}%</span></div>
        <input id="osOpacityRange" class="paper-slider" type="range" min="10" max="80" value="${Math.round(os.opacity * 100)}" />
      </div>
    `;

    pop.addEventListener('click', (ev) => ev.stopPropagation());
    document.body.appendChild(pop);

    pop.querySelector('#osPrevRange').addEventListener('input', (e) => {
      os.prevCount = Number(e.target.value);
      pop.querySelector('#osPrevVal').textContent = os.prevCount;
      this.onFrameChange();
    });
    pop.querySelector('#osNextRange').addEventListener('input', (e) => {
      os.nextCount = Number(e.target.value);
      pop.querySelector('#osNextVal').textContent = os.nextCount;
      this.onFrameChange();
    });
    pop.querySelector('#osOpacityRange').addEventListener('input', (e) => {
      os.opacity = Number(e.target.value) / 100;
      pop.querySelector('#osOpacityVal').textContent = `${e.target.value}%`;
      this.onFrameChange();
    });

    const onOutside = () => {
      if (this.onionPopover) {
        this.onionPopover.cleanup();
        this.onionPopover = null;
      }
    };
    setTimeout(() => document.addEventListener('click', onOutside), 0);

    this.onionPopover = {
      cleanup() {
        pop.remove();
        document.removeEventListener('click', onOutside);
      },
    };
  }

  /**
   * Jump to a specific frame index.
   * @param {number} index
   */
  goToFrame(index) {
    if (!this.project) return;
    const clamped = Math.max(0, Math.min(this.project.frames.length - 1, index));
    this.project.currentFrameIndex = clamped;
    this.project.activeLayerIndex = Math.min(
      this.project.activeLayerIndex,
      this.project.frames[clamped].layers.length - 1
    );
    this.project.selectedFrameIndices = new Set([clamped]);
    this.render();
    this.onFrameChange();
  }

  /**
   * Step current frame by delta (-1 or +1).
   * @param {number} delta
   */
  stepFrame(delta) {
    if (!this.project) return;
    const next = (this.project.currentFrameIndex + delta + this.project.frames.length) % this.project.frames.length;
    this.goToFrame(next);
  }

  /**
   * Add a blank frame after current frame.
   */
  addFrame() {
    if (!this.project) return;
    this.stop();
    this.project.addFrame();
    this.render();
    this.onFrameChange();
  }

  /**
   * Duplicate currently selected frames.
   */
  duplicateFrames() {
    if (!this.project) return;
    this.stop();
    this.project.duplicateSelectedFrames();
    this.render();
    this.onFrameChange();
  }

  /**
   * Duplicate currently selected frames in reversed order (e.g. 1 2 3 4 -> 4 3 2 1).
   */
  duplicateFramesReverse() {
    if (!this.project) return;
    this.stop();
    this.project.duplicateSelectedFramesReverse();
    this.render();
    this.onFrameChange();
    showToast(t('dupReverseToast'), 'fa-solid fa-retweet');
  }

  /**
   * Delete currently selected frames.
   */
  deleteFrames() {
    if (!this.project) return;
    this.stop();
    if (!this.project.deleteSelectedFrames()) {
      showToast(t('minOneFrameToast'), 'fa-solid fa-circle-info');
      return;
    }
    this.render();
    this.onFrameChange();
  }

  /**
   * Toggle animation playback from startPlayFrame.
   */
  togglePlay() {
    if (this.isPlaying) this.stop();
    else this.play();
  }

  /**
   * Start drift-free animation playback using requestAnimationFrame + elapsed-time accumulator,
   * honoring each frame's hold duration.
   */
  play() {
    if (!this.project || this.project.frames.length === 0) return;
    this.isPlaying = true;
    this.syncPlayIcons();
    this.onPlayStateChange(true);

    if (this.project.currentFrameIndex < this.project.startPlayFrame) {
      this.project.currentFrameIndex = this.project.startPlayFrame;
    }

    let lastTime = performance.now();
    let accumulatorMs = 0;

    const tick = (now) => {
      if (!this.isPlaying || !this.project) return;
      const dt = Math.min(250, Math.max(0, now - lastTime));
      lastTime = now;
      accumulatorMs += dt;

      const baseFrameMs = 1000 / Math.max(1, this.project.fps || 12);
      let advanced = false;

      while (true) {
        const curFrame = this.project.frames[this.project.currentFrameIndex];
        const holdDur = Math.max(1, Math.round(Number(curFrame?.duration) || 1));
        const neededMs = baseFrameMs * holdDur;
        if (accumulatorMs < neededMs) break;
        accumulatorMs -= neededMs;

        let next = this.project.currentFrameIndex + 1;
        if (next >= this.project.frames.length) {
          next = this.project.startPlayFrame;
        }
        this.project.currentFrameIndex = next;
        advanced = true;
      }

      if (this.project.smoothKeyframes) {
        const curFrame = this.project.frames[this.project.currentFrameIndex];
        const holdDur = Math.max(1, Math.round(Number(curFrame?.duration) || 1));
        const neededMs = baseFrameMs * holdDur;
        const frac = Math.max(0, Math.min(0.9999, accumulatorMs / neededMs));
        // Only interpolate forward if there is a next frame (avoid overshooting past last frame)
        const isLast = this.project.currentFrameIndex >= this.project.frames.length - 1;
        this.project.playbackFrameFloat = isLast
          ? this.project.currentFrameIndex
          : this.project.currentFrameIndex + frac;
        this.onFrameChange();
        if (advanced) this.highlightActiveCardOnly();
      } else {
        this.project.playbackFrameFloat = null;
        if (advanced) {
          this.onFrameChange();
          this.highlightActiveCardOnly();
        }
      }

      this.playRafId = requestAnimationFrame(tick);
    };

    this.playRafId = requestAnimationFrame(tick);
  }

  /**
   * Stop animation playback.
   */
  stop() {
    if (!this.isPlaying) return;
    this.isPlaying = false;
    if (this.project) this.project.playbackFrameFloat = null;
    if (this.playRafId !== null) {
      cancelAnimationFrame(this.playRafId);
      this.playRafId = null;
    }
    this.syncPlayIcons();
    this.onPlayStateChange(false);
    this.render();
  }

  /**
   * Sync Play/Stop icons on both Top Bar and Timeline Toolbar.
   */
  syncPlayIcons() {
    const icon = this.isPlaying ? '<i class="fa-solid fa-stop"></i>' : '<i class="fa-solid fa-play"></i>';
    this.playBtn.innerHTML = icon;
    this.topPlayBtn.innerHTML = icon;
    this.topPlayBtn.classList.toggle('active', this.isPlaying);
  }

  /**
   * Lightweight active-card highlight update during playback (avoids re-rendering thumbnails).
   */
  highlightActiveCardOnly() {
    const cards = this.framesEl.querySelectorAll('.frame-card');
    cards.forEach((card, i) => {
      card.classList.toggle('active', i === this.project.currentFrameIndex);
    });
  }

  /**
   * Render Screen tabs below the timeline frame strip.
   */
  renderScreens() {
    if (!this.project || !this.screenTabsEl) return;
    this.screenTabsEl.innerHTML = '';

    this.project.screens.forEach((screen, sIdx) => {
      const tab = document.createElement('div');
      tab.className = 'screen-tab';
      if (sIdx === this.project.currentScreenIndex) tab.classList.add('active');
      tab.title = t('renameScreenHint');

      const titleSpan = document.createElement('span');
      titleSpan.textContent = screen.title;

      const countSpan = document.createElement('span');
      countSpan.className = 'screen-tab-count';
      countSpan.textContent = `(${screen.frames.length}f)`;

      tab.append(titleSpan, countSpan);

      tab.addEventListener('click', () => {
        if (this.isPlaying) this.stop();
        if (sIdx === this.project.currentScreenIndex) return;
        this.project.selectScreen(sIdx);
        this.render();
        this.onFrameChange();
      });

      tab.addEventListener('dblclick', async (e) => {
        e.stopPropagation();
        const nextTitle = await promptDialog({
          title: t('renameScreenTitle'),
          label: t('screenTitleLabel'),
          defaultValue: screen.title,
        });
        if (nextTitle) {
          screen.title = nextTitle;
          this.project.isDirty = true;
          this.renderScreens();
          this.onFrameChange();
        }
      });

      this.screenTabsEl.appendChild(tab);
    });
  }

  /**
   * Render all frame cards with live composite thumbnails and drag-and-drop sorting.
   */
  render() {
    if (!this.project) return;
    this.renderScreens();
    this.framesEl.innerHTML = '';

    this.project.frames.forEach((frame, idx) => {
      const card = document.createElement('div');
      card.className = 'frame-card';
      card.draggable = true;
      if (idx === this.project.currentFrameIndex) card.classList.add('active');
      if (this.project.selectedFrameIndices.has(idx)) card.classList.add('selected');
      if (idx === this.project.startPlayFrame) card.classList.add('start-play');

      const top = document.createElement('div');
      top.className = 'frame-card-top';
      const numSpan = document.createElement('span');
      const kfLayer = this.project._activeKeyframeLayer || this.project.getActiveLayer();
      const hasKfHere = Boolean(kfLayer?.keyframes?.some((k) => k.frameIndex === idx));
      numSpan.innerHTML = hasKfHere
        ? `#${idx + 1} <i class="fa-solid fa-diamond frame-kf-diamond" title="Keyframe"></i>`
        : `#${idx + 1}`;

      const topActions = document.createElement('div');
      topActions.style.display = 'inline-flex';
      topActions.style.alignItems = 'center';
      topActions.style.gap = '5px';

      const thumbPin = document.createElement('i');
      thumbPin.className = 'fa-solid fa-camera frame-start-pin';
      thumbPin.title = t('setFrameAsThumbTooltip');
      thumbPin.addEventListener('click', async (e) => {
        e.stopPropagation();
        const thumbUrl = this.project.generateFrameThumbnail(this.project.getCurrentScreen(), frame);
        if (!thumbUrl) return;
        this.project.thumbnail = thumbUrl;
        this.project.customThumbnail = true;
        this.project.isDirty = true;
        try {
          await api.updateProjectMeta(this.project.id, { thumbnail: thumbUrl, customThumbnail: true });
        } catch {
          // Will also persist on Ctrl+S
        }
        showToast(t('frameSetAsThumbToast', { n: idx + 1 }), 'fa-solid fa-camera');
      });

      const startPin = document.createElement('i');
      startPin.className = 'fa-solid fa-flag frame-start-pin';
      startPin.title = t('setStartPlayTooltip');
      startPin.addEventListener('click', (e) => {
        e.stopPropagation();
        this.project.startPlayFrame = idx;
        this.project.isDirty = true;
        this.render();
        showToast(t('startPlayToast', { n: idx + 1 }), 'fa-solid fa-flag');
      });

      topActions.append(thumbPin, startPin);
      top.append(numSpan, topActions);

      const thumbWrap = document.createElement('div');
      thumbWrap.className = 'frame-thumb';
      const thumbCanvas = document.createElement('canvas');
      const tctx = resizeCanvas(thumbCanvas, 96, 60);
      tctx.fillStyle = '#ffffff';
      tctx.fillRect(0, 0, 96, 60);
      const scale = Math.min(96 / this.project.width, 60 / this.project.height);
      const dw = this.project.width * scale;
      const dh = this.project.height * scale;
      const dx = (96 - dw) / 2;
      const dy = (60 - dh) / 2;
      tctx.save();
      tctx.translate(dx, dy);
      tctx.scale(scale, scale);
      this.project.renderFrameToContext(idx, tctx, false);
      tctx.restore();
      thumbWrap.appendChild(thumbCanvas);

      const dur = Math.max(1, Math.round(Number(frame.duration) || 1));
      const bottom = document.createElement('div');
      bottom.className = 'frame-card-bottom';
      bottom.innerHTML = `
        <span>${frame.layers.length}L</span>
        <div class="frame-dur-ctrl" title="Frame Hold Duration (1 = normal, 2+ = delay)">
          <button type="button" class="frame-dur-btn dur-dec">−</button>
          <span class="frame-dur-val ${dur > 1 ? 'held' : ''}">${dur}×</span>
          <button type="button" class="frame-dur-btn dur-inc">+</button>
        </div>
      `;

      const adjustDuration = (delta) => {
        const nextDur = Math.max(1, Math.min(99, (Number(frame.duration) || 1) + delta));
        if (nextDur === frame.duration) return;
        frame.duration = nextDur;
        this.project.isDirty = true;
        this.render();
        this.onFrameChange();
      };

      bottom.querySelector('.dur-dec').addEventListener('click', (e) => {
        e.stopPropagation();
        adjustDuration(-1);
      });
      bottom.querySelector('.dur-inc').addEventListener('click', (e) => {
        e.stopPropagation();
        adjustDuration(1);
      });

      card.addEventListener('click', (e) => {
        if (this.isPlaying) this.stop();
        if (e.ctrlKey || e.metaKey) {
          if (this.project.selectedFrameIndices.has(idx) && this.project.selectedFrameIndices.size > 1) {
            this.project.selectedFrameIndices.delete(idx);
          } else {
            this.project.selectedFrameIndices.add(idx);
          }
          this.project.currentFrameIndex = idx;
        } else if (e.shiftKey) {
          const from = Math.min(this.project.currentFrameIndex, idx);
          const to = Math.max(this.project.currentFrameIndex, idx);
          for (let i = from; i <= to; i++) this.project.selectedFrameIndices.add(i);
          this.project.currentFrameIndex = idx;
        } else {
          this.project.selectedFrameIndices = new Set([idx]);
          this.project.currentFrameIndex = idx;
        }
        this.project.activeLayerIndex = Math.min(
          this.project.activeLayerIndex,
          this.project.frames[this.project.currentFrameIndex].layers.length - 1
        );
        this.render();
        this.onFrameChange();
      });

      // Drag-and-drop reorder
      card.addEventListener('dragstart', () => {
        this.draggedFrameIndex = idx;
      });
      card.addEventListener('dragover', (e) => e.preventDefault());
      card.addEventListener('drop', (e) => {
        e.preventDefault();
        if (this.draggedFrameIndex === null || this.draggedFrameIndex === idx) return;
        this.project.pushUndo(this.project.captureSnapshot('full'));
        const [moved] = this.project.frames.splice(this.draggedFrameIndex, 1);
        this.project.frames.splice(idx, 0, moved);
        this.project.currentFrameIndex = idx;
        this.project.selectedFrameIndices = new Set([idx]);
        this.draggedFrameIndex = null;
        this.render();
        this.onFrameChange();
      });

      card.append(top, thumbWrap, bottom);
      this.framesEl.appendChild(card);
    });
  }
}
