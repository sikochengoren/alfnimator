// Voice Dubbing Recorder & Non-Destructive Clean Vocal DSP Engine (Live Playback + Offline MP4 Export)

export const VOCAL_PRESETS = {
  studio: {
    id: 'studio',
    labelKey: 'vocalPresetStudio',
    hpHz: 90,
    lpHz: 13000,
    mudHz: 280,
    mudGain: -3.0,
    warmHz: 170,
    warmGain: 1.0,
    presenceHz: 3200,
    presenceGain: 4.0,
    airHz: 9500,
    airGain: 2.5,
    compThreshold: -22,
    compRatio: 4,
    makeupGain: 1.25,
    gateBase: 0.014,
  },
  anime: {
    id: 'anime',
    labelKey: 'vocalPresetAnime',
    hpHz: 115,
    lpHz: 14000,
    mudHz: 260,
    mudGain: -4.2,
    warmHz: 160,
    warmGain: 0,
    presenceHz: 3800,
    presenceGain: 5.5,
    airHz: 10500,
    airGain: 3.5,
    compThreshold: -20,
    compRatio: 5,
    makeupGain: 1.35,
    gateBase: 0.018,
  },
  warm: {
    id: 'warm',
    labelKey: 'vocalPresetWarm',
    hpHz: 75,
    lpHz: 11500,
    mudHz: 320,
    mudGain: -2.0,
    warmHz: 180,
    warmGain: 3.2,
    presenceHz: 2800,
    presenceGain: 2.5,
    airHz: 8500,
    airGain: 1.0,
    compThreshold: -24,
    compRatio: 3.5,
    makeupGain: 1.2,
    gateBase: 0.012,
  },
  strongDenoise: {
    id: 'strongDenoise',
    labelKey: 'vocalPresetStrongDenoise',
    hpHz: 135,
    lpHz: 8500,
    mudHz: 250,
    mudGain: -4.5,
    warmHz: 160,
    warmGain: -1.0,
    presenceHz: 3000,
    presenceGain: 4.2,
    airHz: 7500,
    airGain: 0.5,
    compThreshold: -21,
    compRatio: 4.5,
    makeupGain: 1.3,
    gateBase: 0.026,
  },
};

/**
 * Connect a Web Audio Clean Vocal DSP node chain (works for both AudioContext and OfflineAudioContext).
 * @param {BaseAudioContext} ctx
 * @param {AudioNode} inputNode
 * @param {AudioNode} outputNode
 * @param {string} presetId
 */
export function connectVocalDspChain(ctx, inputNode, outputNode, presetId = 'studio') {
  const p = VOCAL_PRESETS[presetId] || VOCAL_PRESETS.studio;

  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = p.hpHz;
  hp.Q.value = 0.85;

  const mud = ctx.createBiquadFilter();
  mud.type = 'peaking';
  mud.frequency.value = p.mudHz;
  mud.Q.value = 1.2;
  mud.gain.value = p.mudGain;

  const warm = ctx.createBiquadFilter();
  warm.type = 'peaking';
  warm.frequency.value = p.warmHz;
  warm.Q.value = 1.0;
  warm.gain.value = p.warmGain;

  const presence = ctx.createBiquadFilter();
  presence.type = 'peaking';
  presence.frequency.value = p.presenceHz;
  presence.Q.value = 1.1;
  presence.gain.value = p.presenceGain;

  const air = ctx.createBiquadFilter();
  air.type = 'highshelf';
  air.frequency.value = p.airHz;
  air.gain.value = p.airGain;

  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = p.lpHz;
  lp.Q.value = 0.7;

  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = p.compThreshold;
  comp.knee.value = 16;
  comp.ratio.value = p.compRatio;
  comp.attack.value = 0.004;
  comp.release.value = 0.14;

  const makeup = ctx.createGain();
  makeup.gain.value = p.makeupGain;

  inputNode.connect(hp);
  hp.connect(mud);
  mud.connect(warm);
  warm.connect(presence);
  presence.connect(air);
  air.connect(lp);
  lp.connect(comp);
  comp.connect(makeup);
  makeup.connect(outputNode);
}

/**
 * Apply smooth envelope noise-gate directly on an AudioBuffer (used for clean offline MP4 export).
 * @param {AudioBuffer} buffer
 * @param {string} presetId
 * @param {number} gateStrengthPct
 */
export function applyNoiseGateToBuffer(buffer, presetId = 'studio', gateStrengthPct = 45) {
  if (gateStrengthPct <= 0) return;
  const p = VOCAL_PRESETS[presetId] || VOCAL_PRESETS.studio;
  const threshold = p.gateBase * (0.4 + (gateStrengthPct / 100) * 1.8);
  const sr = buffer.sampleRate;
  const attack = 1 - Math.exp(-1 / (sr * 0.007));
  const release = 1 - Math.exp(-1 / (sr * 0.13));

  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    let env = 0;
    for (let i = 0; i < data.length; i++) {
      const abs = Math.abs(data[i]);
      if (abs > env) env += (abs - env) * attack;
      else env += (abs - env) * release;
      if (env < threshold) {
        const g = Math.pow(env / threshold, 2.8);
        data[i] *= g;
      }
    }
  }
}

/**
 * Encode Float32 PCM mono samples into a 16-bit PCM WAV Blob.
 * @param {Float32Array} samples
 * @param {number} sampleRate
 * @return {Blob}
 */
function encodeMonoWav(samples, sampleRate) {
  const numBytes = samples.length * 2;
  const buffer = new ArrayBuffer(44 + numBytes);
  const view = new DataView(buffer);

  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + numBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, numBytes, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++, offset += 2) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

export class VocalDubbingRecorder {
  /**
   * @param {{onLevel?: Function}} callbacks
   */
  constructor(callbacks = {}) {
    this.onLevel = callbacks.onLevel;
    this.isRecording = false;
    this.stream = null;
    this.audioCtx = null;
    this.processorNode = null;
    this.chunks = [];
    this.sampleRate = 48000;
  }

  /**
   * Start capturing microphone with hardware noise suppression + gentle sub-rumble filter
   * (keeping raw vocal intact so Clean Vocal presets can be adjusted non-destructively in properties).
   * @return {Promise<void>}
   */
  async start() {
    if (this.isRecording) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Microphone recording is not supported in this browser.');
    }

    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
      video: false,
    });

    this.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    this.sampleRate = this.audioCtx.sampleRate || 48000;
    this.chunks = [];

    const source = this.audioCtx.createMediaStreamSource(this.stream);
    const subCut = this.audioCtx.createBiquadFilter();
    subCut.type = 'highpass';
    subCut.frequency.value = 60;

    this.processorNode = this.audioCtx.createScriptProcessor(4096, 1, 1);
    const silentGain = this.audioCtx.createGain();
    silentGain.gain.value = 0;

    this.processorNode.onaudioprocess = (ev) => {
      if (!this.isRecording) return;
      const input = ev.inputBuffer.getChannelData(0);
      const copy = new Float32Array(input.length);
      copy.set(input);
      this.chunks.push(copy);

      if (this.onLevel) {
        let sumSq = 0;
        for (let i = 0; i < copy.length; i += 4) sumSq += copy[i] * copy[i];
        const rms = Math.sqrt(sumSq / (copy.length / 4));
        this.onLevel(Math.min(1, rms * 6));
      }
    };

    source.connect(subCut);
    subCut.connect(this.processorNode);
    this.processorNode.connect(silentGain);
    silentGain.connect(this.audioCtx.destination);

    this.isRecording = true;
  }

  /**
   * Stop recording and return normalized 16-bit WAV Blob + duration.
   * @return {Promise<{blob: Blob, durationSec: number}|null>}
   */
  async stop() {
    if (!this.isRecording) return null;
    this.isRecording = false;

    if (this.processorNode) {
      this.processorNode.disconnect();
      this.processorNode = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((tr) => tr.stop());
      this.stream = null;
    }
    if (this.audioCtx) {
      await this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    if (this.onLevel) this.onLevel(0);

    const totalLen = this.chunks.reduce((sum, c) => sum + c.length, 0);
    if (totalLen === 0) return null;

    const merged = new Float32Array(totalLen);
    let offset = 0;
    let peak = 0;
    for (const c of this.chunks) {
      merged.set(c, offset);
      for (let i = 0; i < c.length; i++) {
        const a = Math.abs(c[i]);
        if (a > peak) peak = a;
      }
      offset += c.length;
    }
    this.chunks = [];

    // Gentle normalize so quiet mics have healthy headroom
    if (peak > 0.015 && peak < 0.85) {
      const boost = Math.min(3.0, 0.85 / peak);
      for (let i = 0; i < merged.length; i++) {
        merged[i] = Math.max(-0.98, Math.min(0.98, merged[i] * boost));
      }
    }

    const blob = encodeMonoWav(merged, this.sampleRate);
    const durationSec = Number(Math.max(0.2, merged.length / this.sampleRate).toFixed(2));
    return { blob, durationSec };
  }
}
