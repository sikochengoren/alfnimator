// MP4 & GIF Video Exporter using mp4-muxer + WebCodecs VideoEncoder and pure-JS GIF89a encoder
import { Muxer, ArrayBufferTarget } from '/vendor/mp4-muxer.mjs';
import { applyCompositorToCanvas } from './compositor.js';
import { encodeGif89a } from './gifEncoder.js';

/**
 * Build flattened export frame schedule honoring per-frame duration and smooth sub-frame keyframes.
 * @param {import('./projectModel.js').ProjectModel} project
 * @param {string} mode
 * @param {number} startFrame
 * @param {number} fps
 * @return {Array<{frame: object, screen: object, frameIdx: number, evalPos: number}>}
 */
function buildExportFrames(project, mode, startFrame, fps) {
  const animFps = Math.max(1, project.fps || 12);
  const segments = [];
  if (mode === 'allScreens') {
    for (const screen of project.screens) {
      const ticks = project.getScreenTotalTicks(screen);
      segments.push({ screen, startFrameIdx: 0, totalTicks: ticks });
    }
  } else {
    const sf = Math.max(0, Math.min(project.frames.length - 1, Number(startFrame) || 0));
    const curScreen = project.getCurrentScreen();
    let ticks = 0;
    for (let i = sf; i < curScreen.frames.length; i++) {
      ticks += Math.max(1, Math.round(Number(curScreen.frames[i].duration) || 1));
    }
    segments.push({ screen: curScreen, startFrameIdx: sf, totalTicks: Math.max(1, ticks) });
  }

  const framesToExport = [];
  for (const seg of segments) {
    const segDurSec = seg.totalTicks / animFps;
    const outFrameCount = Math.max(1, Math.round(segDurSec * fps));
    let prefixTicks = 0;
    for (let p = 0; p < seg.startFrameIdx; p++) {
      prefixTicks += Math.max(1, Math.round(Number(seg.screen.frames[p].duration) || 1));
    }
    for (let k = 0; k < outFrameCount; k++) {
      const localTick = (k / fps) * animFps;
      const { frameIndex, floatFramePos } = project.resolveContinuousTick(seg.screen, prefixTicks + localTick);
      framesToExport.push({
        frame: seg.screen.frames[frameIndex],
        screen: seg.screen,
        frameIdx: frameIndex,
        evalPos: project.smoothKeyframes ? floatFramePos : frameIndex,
      });
    }
  }
  return framesToExport;
}

/**
 * Export ProjectModel frames (current screen or all screens) into an H.264 MP4 Blob using mp4-muxer.
 * @param {import('./projectModel.js').ProjectModel} project
 * @param {{fps?: number, bitrate?: number, mode?: string, startFrame?: number, loopCount?: number, onProgress?: Function}} options
 * @return {Promise<Blob>}
 */
export async function exportProjectToMp4(project, options = {}) {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') {
    throw new Error('Browser does not support WebCodecs VideoEncoder for MP4 export.');
  }

  const animFps = Math.max(1, project.fps || 12);
  const fps = Math.max(1, Math.min(60, Number(options.fps) || animFps));
  const bitrate = Number(options.bitrate) || 4_000_000;
  const mode = options.mode || 'current';
  const loopCount = Math.max(1, Math.min(50, Math.round(Number(options.loopCount) || 1)));
  const applyCompositor = options.applyCompositor !== false;

  const framesToExport = buildExportFrames(project, mode, options.startFrame, fps);

  // H.264 requires even width and height
  const width = project.width % 2 === 0 ? project.width : project.width + 1;
  const height = project.height % 2 === 0 ? project.height : project.height + 1;

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: {
      codec: 'avc',
      width,
      height,
    },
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
    throw new Error('Codec H.264 (AVC) tidak tersedia pada browser ini.');
  }

  encoder.configure({
    codec: selectedCodec,
    width,
    height,
    bitrate,
    framerate: fps,
  });

  const rawCanvas = document.createElement('canvas');
  rawCanvas.width = width;
  rawCanvas.height = height;
  const rawCtx = rawCanvas.getContext('2d');

  const renderCanvas = document.createElement('canvas');
  renderCanvas.width = width;
  renderCanvas.height = height;
  const rctx = renderCanvas.getContext('2d');

  const singlePassFrames = framesToExport.length;
  const totalFrames = singlePassFrames * loopCount;
  const frameDurationUs = Math.round(1_000_000 / fps);

  for (let i = 0; i < totalFrames; i++) {
    if (encodeError) throw encodeError;
    const item = framesToExport[i % singlePassFrames];
    rawCtx.fillStyle = '#ffffff';
    rawCtx.fillRect(0, 0, width, height);
    project.renderFrameObjToContext(item.frame, rawCtx, false, item.screen, true, item.evalPos);
    if (project.showAnimTemplate) {
      project.renderAnimTemplate(rawCtx, item.screen, item.frameIdx);
    }

    rctx.clearRect(0, 0, width, height);
    if (applyCompositor) {
      const compCfg = project.getEffectiveCompositor(item.screen);
      applyCompositorToCanvas(rawCanvas, rctx, compCfg, i);
    } else {
      rctx.drawImage(rawCanvas, 0, 0);
    }

    const timestamp = i * frameDurationUs;
    const videoFrame = new VideoFrame(renderCanvas, {
      timestamp,
      duration: frameDurationUs,
    });

    const isKeyFrame = i % Math.max(1, fps) === 0;
    encoder.encode(videoFrame, { keyFrame: isKeyFrame });
    videoFrame.close();

    if (options.onProgress) {
      options.onProgress(Math.round(((i + 1) / totalFrames) * 90));
    }
    // Yield to UI thread so progress bar updates smoothly
    await new Promise((r) => setTimeout(r, 0));
  }

  await encoder.flush();
  encoder.close();
  if (encodeError) throw encodeError;

  muxer.finalize();
  if (options.onProgress) options.onProgress(100);

  return new Blob([target.buffer], { type: 'video/mp4' });
}

/**
 * Export ProjectModel frames (current screen or all screens) into an animated GIF89a Blob.
 * @param {import('./projectModel.js').ProjectModel} project
 * @param {{fps?: number, mode?: string, startFrame?: number, loopCount?: number, scale?: number, applyCompositor?: boolean, onProgress?: Function}} options
 * @return {Promise<Blob>}
 */
export async function exportProjectToGif(project, options = {}) {
  const animFps = Math.max(1, project.fps || 12);
  // GIF89a frame delay has 10ms (centisecond) precision; cap at 50 fps
  const fps = Math.max(1, Math.min(50, Number(options.fps) || animFps));
  const mode = options.mode || 'current';
  const loopCount = Math.max(0, Math.min(50, Math.round(Number(options.loopCount ?? 0))));
  const scale = Math.max(0.25, Math.min(1, Number(options.scale) || 1));
  const applyCompositor = options.applyCompositor !== false;

  const framesToExport = buildExportFrames(project, mode, options.startFrame, fps);
  const srcW = project.width;
  const srcH = project.height;
  const outW = Math.max(16, Math.round(srcW * scale));
  const outH = Math.max(16, Math.round(srcH * scale));

  const rawCanvas = document.createElement('canvas');
  rawCanvas.width = srcW;
  rawCanvas.height = srcH;
  const rawCtx = rawCanvas.getContext('2d');

  const compCanvas = document.createElement('canvas');
  compCanvas.width = srcW;
  compCanvas.height = srcH;
  const compCtx = compCanvas.getContext('2d');

  const outCanvas = document.createElement('canvas');
  outCanvas.width = outW;
  outCanvas.height = outH;
  const outCtx = outCanvas.getContext('2d', { willReadFrequently: true });

  const delayCs = Math.max(2, Math.round(100 / fps));
  const gifFrames = [];

  for (let i = 0; i < framesToExport.length; i++) {
    const item = framesToExport[i];
    rawCtx.fillStyle = '#ffffff';
    rawCtx.fillRect(0, 0, srcW, srcH);
    project.renderFrameObjToContext(item.frame, rawCtx, false, item.screen, true, item.evalPos);
    if (project.showAnimTemplate) {
      project.renderAnimTemplate(rawCtx, item.screen, item.frameIdx);
    }

    let sourceForOut = rawCanvas;
    if (applyCompositor) {
      compCtx.clearRect(0, 0, srcW, srcH);
      const compCfg = project.getEffectiveCompositor(item.screen);
      applyCompositorToCanvas(rawCanvas, compCtx, compCfg, i);
      sourceForOut = compCanvas;
    }

    outCtx.clearRect(0, 0, outW, outH);
    outCtx.drawImage(sourceForOut, 0, 0, outW, outH);
    const rgba = outCtx.getImageData(0, 0, outW, outH).data;
    gifFrames.push({ rgba: new Uint8ClampedArray(rgba), delayCs });

    if (options.onProgress) {
      options.onProgress(Math.round(((i + 1) / framesToExport.length) * 45));
    }
    await new Promise((r) => setTimeout(r, 0));
  }

  const gifBytes = await encodeGif89a(outW, outH, gifFrames, {
    loopCount,
    onProgress: (encPct) => {
      if (options.onProgress) {
        options.onProgress(45 + Math.round(encPct * 0.55));
      }
    },
  });

  if (options.onProgress) options.onProgress(100);
  return new Blob([gifBytes], { type: 'image/gif' });
}

/**
 * Save a Blob via Electron native Save Dialog (when available) or browser download fallback.
 * @param {Blob} blob
 * @param {string} filename
 * @param {Array<{name: string, extensions: Array<string>}>|null} filters
 * @return {Promise<boolean>}
 */
export async function downloadBlob(blob, filename, filters = null) {
  if (window.alfnimator?.saveFile) {
    const ext = filename.split('.').pop()?.toLowerCase() || 'mp4';
    const defaultFilters = filters || (
      ext === 'alf'
        ? [{ name: 'Alfnimator Project', extensions: ['alf'] }]
        : ext === 'png'
          ? [{ name: 'PNG Image', extensions: ['png'] }]
          : ext === 'gif'
            ? [{ name: 'Animated GIF', extensions: ['gif'] }]
            : [{ name: 'MP4 Video', extensions: ['mp4'] }]
    );
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const res = await window.alfnimator.saveFile({
      defaultName: filename,
      data: bytes,
      filters: defaultFilters,
    });
    return Boolean(res?.saved);
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  return true;
}
