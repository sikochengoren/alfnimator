// Lightweight Stroke-Based Timelapse Recorder & MP4 Exporter (zero lag during drawing)
import { Muxer, ArrayBufferTarget } from '/vendor/mp4-muxer.mjs';
import * as api from '../api.js';

export class TimelapseRecorder {
  /**
   * @param {{onCountChange?: Function}} callbacks
   */
  constructor(callbacks = {}) {
    this.onCountChange = callbacks.onCountChange;
    this.project = null;
    this.stepCount = 0;
    this.maxWidth = 1280; // 720p lightweight capture
    this.scratchCanvas = document.createElement('canvas');
    this.queue = Promise.resolve();
    this.pendingCapture = false;
  }

  /**
   * Attach a ProjectModel and load its current timelapse snapshot count from backend.
   * @param {import('./projectModel.js').ProjectModel} project
   */
  async attachProject(project) {
    this.project = project;
    this.stepCount = 0;
    this.pendingCapture = false;
    if (!project) return;
    try {
      const info = await api.fetchTimelapseInfo(project.id);
      this.stepCount = info.count || 0;
      this.onCountChange?.(this.stepCount);
    } catch {
      this.stepCount = 0;
    }
  }

  /**
   * Compute even-dimensioned target size (max 1280px wide) preserving aspect ratio.
   * @param {number} srcW
   * @param {number} srcH
   * @return {{w: number, h: number}}
   */
  getTargetDimensions(srcW, srcH) {
    const scale = srcW > this.maxWidth ? this.maxWidth / srcW : 1;
    let w = Math.max(64, Math.round(srcW * scale));
    let h = Math.max(64, Math.round(srcH * scale));
    if (w % 2 !== 0) w += 1;
    if (h % 2 !== 0) h += 1;
    return { w, h };
  }

  /**
   * Capture a single clean composite snapshot (no onion skin, no UI handles)
   * and upload asynchronously to Bun disk storage.
   */
  captureStep() {
    if (!this.project || !this.project.timelapseEnabled) return;
    if (this.pendingCapture) return;
    this.pendingCapture = true;

    // Run on next animation frame / microtask so stroke commit finishes instantly
    requestAnimationFrame(() => {
      this.pendingCapture = false;
      if (!this.project || !this.project.timelapseEnabled) return;

      const projectId = this.project.id;
      const { w, h } = this.getTargetDimensions(this.project.width, this.project.height);
      if (this.scratchCanvas.width !== w || this.scratchCanvas.height !== h) {
        this.scratchCanvas.width = w;
        this.scratchCanvas.height = h;
      }

      const ctx = this.scratchCanvas.getContext('2d');
      ctx.save();
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.scale(w / this.project.width, h / this.project.height);
      this.project.renderFrameToContext(this.project.currentFrameIndex, ctx, false, true);
      if (this.project.showAnimTemplate) {
        this.project.renderAnimTemplate(ctx, this.project.getCurrentScreen(), this.project.currentFrameIndex);
      }
      ctx.restore();

      this.scratchCanvas.toBlob(
        (blob) => {
          if (!blob) return;
          this.queue = this.queue
            .then(() => api.appendTimelapseSnapshot(projectId, blob))
            .then((res) => {
              if (this.project && this.project.id === projectId) {
                this.stepCount = res.count || this.stepCount + 1;
                this.onCountChange?.(this.stepCount);
              }
            })
            .catch(() => {
              // Silent fail so drawing is never interrupted
            });
        },
        'image/webp',
        0.8
      );
    });
  }

  /**
   * Clear all recorded timelapse snapshots for the current project.
   */
  async clear() {
    if (!this.project) return;
    await this.queue;
    await api.clearTimelapseSnapshots(this.project.id);
    this.stepCount = 0;
    this.onCountChange?.(0);
  }
}

/**
 * Load an image URL as an HTMLImageElement.
 * @param {string} url
 * @return {Promise<HTMLImageElement>}
 */
function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to load timelapse snapshot.'));
    img.src = url;
  });
}

/**
 * Export stored timelapse snapshots for a project into an H.264 MP4 Blob using mp4-muxer.
 * @param {import('./projectModel.js').ProjectModel} project
 * @param {{durationMode?: string, bitrate?: number, onProgress?: Function}} options
 * @return {Promise<Blob>}
 */
export async function exportTimelapseToMp4(project, options = {}) {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') {
    throw new Error('Browser does not support WebCodecs VideoEncoder for MP4 export.');
  }

  const info = await api.fetchTimelapseInfo(project.id);
  const allFiles = info.files || [];
  if (allFiles.length === 0) {
    throw new Error('No timelapse snapshots recorded yet.');
  }

  const durationMode = options.durationMode || 'full'; // 'full', '15', '30', '60'
  const bitrate = Number(options.bitrate) || 5_000_000;
  const fps = durationMode === 'full' ? 24 : 30;

  // Subsample evenly if target duration is shorter than full snapshot count
  let selectedFiles = allFiles;
  if (durationMode !== 'full') {
    const targetSec = Math.max(5, Number(durationMode) || 30);
    const maxFrames = targetSec * fps;
    if (allFiles.length > maxFrames) {
      selectedFiles = [];
      for (let i = 0; i < maxFrames; i++) {
        const idx = Math.min(allFiles.length - 1, Math.floor((i * (allFiles.length - 1)) / (maxFrames - 1)));
        selectedFiles.push(allFiles[idx]);
      }
    }
  }

  // Probe first frame for exact dimensions
  const firstUrl = `/api/projects/${encodeURIComponent(project.id)}/timelapse/${encodeURIComponent(selectedFiles[0])}`;
  const firstImg = await loadImage(firstUrl);
  const width = firstImg.naturalWidth % 2 === 0 ? firstImg.naturalWidth : firstImg.naturalWidth + 1;
  const height = firstImg.naturalHeight % 2 === 0 ? firstImg.naturalHeight : firstImg.naturalHeight + 1;

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: { codec: 'avc', width, height },
    fastStart: 'in-memory',
  });

  let encodeError = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (err) => {
      encodeError = err;
    },
  });

  const codecCandidates = ['avc1.420028', 'avc1.4d0028', 'avc1.640028', 'avc1.42001f'];
  let selectedCodec = null;
  for (const codec of codecCandidates) {
    const support = await VideoEncoder.isConfigSupported({
      codec,
      width,
      height,
      bitrate,
      framerate: fps,
    });
    if (support.supported) {
      selectedCodec = codec;
      break;
    }
  }
  if (!selectedCodec) {
    throw new Error('H.264 (AVC) codec is not available in this browser.');
  }

  encoder.configure({ codec: selectedCodec, width, height, bitrate, framerate: fps });

  const renderCanvas = document.createElement('canvas');
  renderCanvas.width = width;
  renderCanvas.height = height;
  const rctx = renderCanvas.getContext('2d');
  const frameDurationUs = Math.round(1_000_000 / fps);

  for (let i = 0; i < selectedFiles.length; i++) {
    if (encodeError) throw encodeError;
    const img = i === 0
      ? firstImg
      : await loadImage(`/api/projects/${encodeURIComponent(project.id)}/timelapse/${encodeURIComponent(selectedFiles[i])}`);

    rctx.fillStyle = '#ffffff';
    rctx.fillRect(0, 0, width, height);
    rctx.drawImage(img, 0, 0, width, height);

    const videoFrame = new VideoFrame(renderCanvas, {
      timestamp: i * frameDurationUs,
      duration: frameDurationUs,
    });
    encoder.encode(videoFrame, { keyFrame: i % fps === 0 });
    videoFrame.close();

    if (options.onProgress) {
      options.onProgress(Math.round(((i + 1) / selectedFiles.length) * 90));
    }
    await new Promise((r) => setTimeout(r, 0));
  }

  await encoder.flush();
  encoder.close();
  if (encodeError) throw encodeError;

  muxer.finalize();
  if (options.onProgress) options.onProgress(100);

  return new Blob([target.buffer], { type: 'video/mp4' });
}
