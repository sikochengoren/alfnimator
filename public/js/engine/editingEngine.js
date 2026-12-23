// Editing Mode Frame Renderer & Final MP4 (+ Audio) Exporter using mp4-muxer + WebCodecs
import { Muxer, ArrayBufferTarget } from '/vendor/mp4-muxer.mjs';
import { applyCompositorToCanvas } from './compositor.js';
import { connectVocalDspChain, applyNoiseGateToBuffer } from './dubbing.js';

const mediaCache = new Map();
const rawScreenCanvas = document.createElement('canvas');
const compScreenCanvas = document.createElement('canvas');
const chromaCanvas = document.createElement('canvas');

/**
 * Parse #rrggbb hex string into RGB tuple (defaults to pure green #00ff00).
 * @param {string} hex
 * @return {{r: number, g: number, b: number}}
 */
function parseKeyColor(hex) {
  const m = String(hex || '#00ff00').trim().match(/^#?([0-9a-f]{6})$/i);
  if (!m) return { r: 0, g: 255, b: 0 };
  const n = parseInt(m[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

/**
 * Apply Green Screen (Chroma Key) transparency + edge spill suppression onto an offscreen canvas.
 * @param {HTMLImageElement|HTMLVideoElement} source
 * @param {number} srcW
 * @param {number} srcH
 * @param {object} clip
 * @return {HTMLCanvasElement}
 */
function applyChromaKey(source, srcW, srcH, clip) {
  if (chromaCanvas.width !== srcW || chromaCanvas.height !== srcH) {
    chromaCanvas.width = srcW;
    chromaCanvas.height = srcH;
  }
  const cctx = chromaCanvas.getContext('2d', { willReadFrequently: true });
  cctx.clearRect(0, 0, srcW, srcH);
  cctx.drawImage(source, 0, 0, srcW, srcH);

  const imgData = cctx.getImageData(0, 0, srcW, srcH);
  const d = imgData.data;
  const key = parseKeyColor(clip.chromaColor || '#00ff00');
  const sim = Math.max(0.02, (clip.chromaSimilarity ?? 38) / 100);
  const smooth = Math.max(0.005, (clip.chromaSmoothness ?? 14) / 100);
  const isGreenish = key.g >= key.r && key.g >= key.b;

  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3];
    if (a === 0) continue;
    const r = d[i];
    const g = d[i + 1];
    const b = d[i + 2];

    const dr = (r - key.r) / 255;
    const dg = (g - key.g) / 255;
    const db = (b - key.b) / 255;
    const dist = Math.sqrt(dr * dr + dg * dg + db * db) / 1.73205;

    if (dist <= sim) {
      d[i + 3] = 0;
    } else if (dist < sim + smooth) {
      const factor = (dist - sim) / smooth;
      d[i + 3] = Math.round(a * factor);
      // Subtle spill suppression on feathered edge pixels
      if (isGreenish && g > Math.max(r, b)) {
        d[i + 1] = Math.round(Math.max(r, b) + (g - Math.max(r, b)) * factor * 0.5);
      }
    }
  }

  cctx.putImageData(imgData, 0, 0);
  return chromaCanvas;
}

/**
 * Load and cache an HTMLImageElement from URL.
 * @param {string} src
 * @return {Promise<HTMLImageElement>}
 */
export function getCachedImage(src) {
  if (mediaCache.has(src)) return mediaCache.get(src);
  const promise = new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load image: ${src}`));
    img.src = src;
  });
  mediaCache.set(src, promise);
  return promise;
}

/**
 * Load and cache an HTMLVideoElement from URL.
 * @param {string} src
 * @return {Promise<HTMLVideoElement>}
 */
export function getCachedVideo(src) {
  if (mediaCache.has(src)) return mediaCache.get(src);
  const promise = new Promise((resolve, reject) => {
    const vid = document.createElement('video');
    vid.crossOrigin = 'anonymous';
    vid.muted = true;
    vid.playsInline = true;
    vid.preload = 'auto';
    vid.onloadeddata = () => resolve(vid);
    vid.onerror = () => reject(new Error(`Failed to load video: ${src}`));
    vid.src = src;
  });
  mediaCache.set(src, promise);
  return promise;
}

/**
 * Seek an HTMLVideoElement to a specific timestamp and wait until frame is ready.
 * @param {HTMLVideoElement} video
 * @param {number} targetSec
 * @return {Promise<void>}
 */
function seekVideoExact(video, targetSec) {
  const clamped = Math.max(0, Math.min(Math.max(0, (video.duration || 0) - 0.02), targetSec));
  if (Math.abs(video.currentTime - clamped) < 0.015 && video.readyState >= 2) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const onSeeked = () => {
      video.removeEventListener('seeked', onSeeked);
      resolve();
    };
    video.addEventListener('seeked', onSeeked, { once: true });
    video.currentTime = clamped;
    setTimeout(resolve, 250);
  });
}

/**
 * Draw a visual source (canvas, image, or video) with clip transform properties.
 * @param {CanvasRenderingContext2D} ctx
 * @param {HTMLCanvasElement|HTMLImageElement|HTMLVideoElement} source
 * @param {number} srcW
 * @param {number} srcH
 * @param {number} canvasW
 * @param {number} canvasH
 * @param {object} clip
 * @param {boolean} fitToCanvas
 */
function drawTransformedVisual(ctx, source, srcW, srcH, canvasW, canvasH, clip, fitToCanvas = false) {
  if (!srcW || !srcH) return;
  const opacity = Math.max(0, Math.min(1, (clip.opacity ?? 100) / 100));
  if (opacity <= 0) return;

  const scaleFactor = Math.max(0.05, (clip.scale ?? 100) / 100);
  const baseScale = fitToCanvas
    ? Math.min(canvasW / srcW, canvasH / srcH)
    : Math.min(1, canvasW / srcW, canvasH / srcH);
  const drawW = srcW * baseScale * scaleFactor;
  const drawH = srcH * baseScale * scaleFactor;
  const cx = canvasW / 2 + ((clip.x || 0) / 100) * canvasW;
  const cy = canvasH / 2 + ((clip.y || 0) / 100) * canvasH;
  const rad = ((clip.rotation || 0) * Math.PI) / 180;

  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.globalCompositeOperation = clip.blendMode || 'source-over';
  ctx.translate(cx, cy);
  ctx.rotate(rad);
  ctx.drawImage(source, -drawW / 2, -drawH / 2, drawW, drawH);
  ctx.restore();
}

/**
 * Render a styled Text clip onto the editing canvas.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} canvasW
 * @param {number} canvasH
 * @param {object} clip
 */
function drawTextClip(ctx, canvasW, canvasH, clip) {
  const opacity = Math.max(0, Math.min(1, (clip.opacity ?? 100) / 100));
  if (opacity <= 0 || !clip.text) return;

  const scaleFactor = Math.max(0.1, (clip.scale ?? 100) / 100);
  const fontSize = Math.max(12, Number(clip.fontSize) || 48);
  const cx = canvasW / 2 + ((clip.x || 0) / 100) * canvasW;
  const cy = canvasH / 2 + ((clip.y || 0) / 100) * canvasH;
  const rad = ((clip.rotation || 0) * Math.PI) / 180;
  const lines = String(clip.text).split('\n');
  const lineHeight = fontSize * 1.25;

  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.translate(cx, cy);
  ctx.rotate(rad);
  ctx.scale(scaleFactor, scaleFactor);
  ctx.font = `700 ${fontSize}px 'Futura Handwritten', 'Trebuchet MS', sans-serif`;
  ctx.textAlign = clip.align || 'center';
  ctx.textBaseline = 'middle';

  let maxLineW = 0;
  for (const line of lines) {
    maxLineW = Math.max(maxLineW, ctx.measureText(line).width);
  }
  const totalH = lines.length * lineHeight;

  // Optional background pill behind text
  const bgAlpha = Math.max(0, Math.min(1, (clip.bgOpacity ?? 0) / 100));
  if (bgAlpha > 0) {
    const padX = fontSize * 0.45;
    const padY = fontSize * 0.25;
    ctx.save();
    ctx.globalAlpha = opacity * bgAlpha;
    ctx.fillStyle = clip.bgColor || '#000000';
    ctx.beginPath();
    ctx.roundRect(
      -maxLineW / 2 - padX,
      -totalH / 2 - padY,
      maxLineW + padX * 2,
      totalH + padY * 2,
      10
    );
    ctx.fill();
    ctx.restore();
  }

  const borderW = Math.max(0, Number(clip.borderWidth) || 0);
  if (borderW > 0) {
    ctx.lineJoin = 'round';
    ctx.miterLimit = 2;
    ctx.lineWidth = borderW * 2;
    ctx.strokeStyle = clip.borderColor || '#ffffff';
  }

  ctx.fillStyle = clip.color || '#111111';
  lines.forEach((line, idx) => {
    const y = (idx - (lines.length - 1) / 2) * lineHeight;
    if (borderW > 0) ctx.strokeText(line, 0, y);
    ctx.fillText(line, 0, y);
  });

  ctx.restore();
}

/**
 * Render one complete frame of the Editing timeline at timeSec onto targetCtx.
 * Combines: Composited Animation Screens -> Image/Video Overlays -> Text Overlays.
 * @param {import('./projectModel.js').ProjectModel} project
 * @param {CanvasRenderingContext2D} targetCtx
 * @param {number} timeSec
 * @param {{exactVideoSeek?: boolean}} options
 */
export async function renderEditingFrame(project, targetCtx, timeSec, options = {}) {
  const w = project.width;
  const h = project.height;

  targetCtx.save();
  targetCtx.globalCompositeOperation = 'source-over';
  targetCtx.globalAlpha = 1;
  targetCtx.fillStyle = '#ffffff';
  targetCtx.fillRect(0, 0, w, h);
  targetCtx.restore();

  if (rawScreenCanvas.width !== w || rawScreenCanvas.height !== h) {
    rawScreenCanvas.width = w;
    rawScreenCanvas.height = h;
    compScreenCanvas.width = w;
    compScreenCanvas.height = h;
  }

  const clips = project.editing?.clips || [];
  const isAtTime = (c) => timeSec >= c.startSec && timeSec < c.startSec + c.durationSec;

  // 1. Animation Screen Clips (rendered with Compositor!)
  const screenClips = clips.filter((c) => c.track === 'screen' && isAtTime(c));
  for (const clip of screenClips) {
    const screen = project.screens.find((s) => s.id === clip.screenId) || project.screens[0];
    if (!screen || screen.frames.length === 0) continue;

    const localSec = Math.max(0, (Number(clip.trimStartSec) || 0) + (timeSec - clip.startSec) * (Number(clip.speed) || 1));
    const floatTick = localSec * (project.fps || 12);
    const { frameIndex: frameIdx, floatFramePos } = project.resolveContinuousTick(screen, floatTick);
    const kfEvalPos = project.smoothKeyframes ? floatFramePos : frameIdx;

    const rctx = rawScreenCanvas.getContext('2d');
    rctx.fillStyle = '#ffffff';
    rctx.fillRect(0, 0, w, h);
    project.renderFrameObjToContext(screen.frames[frameIdx], rctx, false, screen, true, kfEvalPos);
    if (project.showAnimTemplate) {
      project.renderAnimTemplate(rctx, screen, frameIdx);
    }

    const cctx = compScreenCanvas.getContext('2d');
    cctx.clearRect(0, 0, w, h);
    const compCfg = project.getEffectiveCompositor(screen);
    applyCompositorToCanvas(rawScreenCanvas, cctx, compCfg, Math.floor(timeSec * (project.fps || 12)));

    drawTransformedVisual(targetCtx, compScreenCanvas, w, h, w, h, clip, true);
  }

  // 2. Image & Video Overlay Clips (with optional Green Screen / Chroma Key)
  const overlayClips = clips.filter((c) => c.track === 'overlay' && isAtTime(c));
  for (const clip of overlayClips) {
    if (!clip.src) continue;
    try {
      if (clip.type === 'image') {
        const img = await getCachedImage(clip.src);
        const src = clip.chromaEnabled
          ? applyChromaKey(img, img.naturalWidth, img.naturalHeight, clip)
          : img;
        drawTransformedVisual(targetCtx, src, img.naturalWidth, img.naturalHeight, w, h, clip, false);
      } else if (clip.type === 'video') {
        const vid = await getCachedVideo(clip.src);
        const mediaTime = Math.max(0, (clip.trimStartSec || 0) + (timeSec - clip.startSec));
        if (options.exactVideoSeek) {
          await seekVideoExact(vid, mediaTime);
        } else if (Math.abs(vid.currentTime - mediaTime) > 0.12) {
          vid.currentTime = Math.min(Math.max(0, (vid.duration || 0) - 0.02), mediaTime);
        }
        if (vid.readyState >= 2) {
          const src = clip.chromaEnabled
            ? applyChromaKey(vid, vid.videoWidth, vid.videoHeight, clip)
            : vid;
          drawTransformedVisual(targetCtx, src, vid.videoWidth, vid.videoHeight, w, h, clip, false);
        }
      }
    } catch {
      // Skip unloaded media asset gracefully
    }
  }

  // 3. Text Clips
  const textClips = clips.filter((c) => c.track === 'text' && isAtTime(c));
  for (const clip of textClips) {
    drawTextClip(targetCtx, w, h, clip);
  }
}

/**
 * Mix all non-muted Audio clips offline into a single stereo AudioBuffer for MP4 muxing.
 * @param {Array<object>} audioClips
 * @param {number} totalDurationSec
 * @param {number} sampleRate
 * @return {Promise<AudioBuffer|null>}
 */
async function mixAudioClipsOffline(audioClips, totalDurationSec, sampleRate = 48000) {
  const activeClips = audioClips.filter((c) => c.src && !c.muted && (c.volume ?? 100) > 0);
  if (activeClips.length === 0) return null;

  const totalSamples = Math.max(1, Math.ceil(totalDurationSec * sampleRate));
  const offlineCtx = new OfflineAudioContext(2, totalSamples, sampleRate);
  let scheduledAny = false;

  for (const clip of activeClips) {
    try {
      const res = await fetch(clip.src);
      if (!res.ok) continue;
      const arrBuf = await res.arrayBuffer();
      const decoded = await offlineCtx.decodeAudioData(arrBuf);

      if (clip.cleanVocal) {
        applyNoiseGateToBuffer(decoded, clip.vocalPreset || 'studio', clip.noiseGate ?? 45);
      }

      const srcNode = offlineCtx.createBufferSource();
      srcNode.buffer = decoded;

      const gainNode = offlineCtx.createGain();
      const vol = Math.max(0, Math.min(2, (clip.volume ?? 100) / 100));
      const start = Math.max(0, Number(clip.startSec) || 0);
      const dur = Math.max(0.05, Number(clip.durationSec) || decoded.duration);
      const offset = Math.max(0, Number(clip.trimStartSec) || 0);
      const fadeIn = Math.max(0, Math.min(dur / 2, Number(clip.fadeIn) || 0));
      const fadeOut = Math.max(0, Math.min(dur / 2, Number(clip.fadeOut) || 0));

      gainNode.gain.setValueAtTime(fadeIn > 0 ? 0.0001 : vol, start);
      if (fadeIn > 0) gainNode.gain.linearRampToValueAtTime(vol, start + fadeIn);
      if (fadeOut > 0) {
        gainNode.gain.setValueAtTime(vol, Math.max(start + fadeIn, start + dur - fadeOut));
        gainNode.gain.linearRampToValueAtTime(0.0001, start + dur);
      }

      if (clip.cleanVocal) {
        connectVocalDspChain(offlineCtx, srcNode, gainNode, clip.vocalPreset || 'studio');
      } else {
        srcNode.connect(gainNode);
      }
      gainNode.connect(offlineCtx.destination);
      srcNode.start(start, offset, dur);
      scheduledAny = true;
    } catch {
      // Skip unsupported audio file
    }
  }

  if (!scheduledAny) return null;
  return offlineCtx.startRendering();
}

/**
 * Export the final Edited timeline (Composited Screens + Overlays + Text + Audio) to MP4.
 * @param {import('./projectModel.js').ProjectModel} project
 * @param {{fps?: number, bitrate?: number, onProgress?: Function}} options
 * @return {Promise<Blob>}
 */
export async function exportEditingToMp4(project, options = {}) {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') {
    throw new Error('Browser does not support WebCodecs VideoEncoder for MP4 export.');
  }

  const fps = Math.max(1, Math.min(60, Number(options.fps) || project.fps || 24));
  const bitrate = Number(options.bitrate) || 5_000_000;
  const totalDuration = project.getEditingDuration();
  const totalFrames = Math.max(1, Math.ceil(totalDuration * fps));

  const width = project.width % 2 === 0 ? project.width : project.width + 1;
  const height = project.height % 2 === 0 ? project.height : project.height + 1;

  // Prepare mixed audio if Audio clips exist and AAC AudioEncoder is supported
  const audioClips = (project.editing?.clips || []).filter((c) => c.track === 'audio');
  let mixedAudio = null;
  let canEncodeAudio = false;
  if (audioClips.length > 0 && typeof AudioEncoder !== 'undefined' && typeof AudioData !== 'undefined') {
    try {
      const support = await AudioEncoder.isConfigSupported({
        codec: 'mp4a.40.2',
        numberOfChannels: 2,
        sampleRate: 48000,
        bitrate: 128_000,
      });
      if (support.supported) {
        mixedAudio = await mixAudioClipsOffline(audioClips, totalDuration, 48000);
        canEncodeAudio = Boolean(mixedAudio);
      }
    } catch {
      canEncodeAudio = false;
    }
  }

  const target = new ArrayBufferTarget();
  const muxerOpts = {
    target,
    video: { codec: 'avc', width, height },
    fastStart: 'in-memory',
  };
  if (canEncodeAudio) {
    muxerOpts.audio = { codec: 'aac', numberOfChannels: 2, sampleRate: 48000 };
  }
  const muxer = new Muxer(muxerOpts);

  let encodeError = null;
  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (err) => { encodeError = err; },
  });

  const codecCandidates = ['avc1.420028', 'avc1.4d0028', 'avc1.640028', 'avc1.42001f'];
  let selectedCodec = null;
  for (const codec of codecCandidates) {
    const support = await VideoEncoder.isConfigSupported({ codec, width, height, bitrate, framerate: fps });
    if (support.supported) { selectedCodec = codec; break; }
  }
  if (!selectedCodec) throw new Error('H.264 (AVC) codec is not available in this browser.');

  videoEncoder.configure({ codec: selectedCodec, width, height, bitrate, framerate: fps });

  const renderCanvas = document.createElement('canvas');
  renderCanvas.width = width;
  renderCanvas.height = height;
  const rctx = renderCanvas.getContext('2d');
  const frameDurationUs = Math.round(1_000_000 / fps);

  for (let i = 0; i < totalFrames; i++) {
    if (encodeError) throw encodeError;
    const tSec = i / fps;
    await renderEditingFrame(project, rctx, tSec, { exactVideoSeek: true });

    const videoFrame = new VideoFrame(renderCanvas, {
      timestamp: i * frameDurationUs,
      duration: frameDurationUs,
    });
    videoEncoder.encode(videoFrame, { keyFrame: i % Math.max(1, fps) === 0 });
    videoFrame.close();

    if (options.onProgress) {
      options.onProgress(Math.round(((i + 1) / totalFrames) * (canEncodeAudio ? 82 : 92)));
    }
    await new Promise((r) => setTimeout(r, 0));
  }

  await videoEncoder.flush();
  videoEncoder.close();
  if (encodeError) throw encodeError;

  // Encode mixed audio track if present
  if (canEncodeAudio && mixedAudio) {
    const audioEncoder = new AudioEncoder({
      output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
      error: (err) => { encodeError = err; },
    });
    audioEncoder.configure({
      codec: 'mp4a.40.2',
      numberOfChannels: 2,
      sampleRate: 48000,
      bitrate: 128_000,
    });

    const left = mixedAudio.getChannelData(0);
    const right = mixedAudio.numberOfChannels > 1 ? mixedAudio.getChannelData(1) : left;
    const chunkSize = 4800; // 100ms chunks
    for (let offset = 0; offset < mixedAudio.length; offset += chunkSize) {
      const frames = Math.min(chunkSize, mixedAudio.length - offset);
      const planar = new Float32Array(frames * 2);
      planar.set(left.subarray(offset, offset + frames), 0);
      planar.set(right.subarray(offset, offset + frames), frames);

      const audioData = new AudioData({
        format: 'f32-planar',
        sampleRate: 48000,
        numberOfFrames: frames,
        numberOfChannels: 2,
        timestamp: Math.round((offset / 48000) * 1_000_000),
        data: planar,
      });
      audioEncoder.encode(audioData);
      audioData.close();
    }
    await audioEncoder.flush();
    audioEncoder.close();
    if (encodeError) throw encodeError;
  }

  muxer.finalize();
  if (options.onProgress) options.onProgress(100);

  return new Blob([target.buffer], { type: 'video/mp4' });
}
