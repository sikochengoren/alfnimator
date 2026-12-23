// Zero-dependency GIF89a encoder with 5-bit median-cut 256-color quantization and LZW compression

/**
 * Dynamic growable byte writer for GIF binary assembly.
 */
class ByteWriter {
  constructor(initialCapacity = 65536) {
    this.buf = new Uint8Array(initialCapacity);
    this.pos = 0;
  }

  ensure(extra) {
    if (this.pos + extra <= this.buf.length) return;
    let nextCap = this.buf.length * 2;
    while (nextCap < this.pos + extra) nextCap *= 2;
    const next = new Uint8Array(nextCap);
    next.set(this.buf.subarray(0, this.pos));
    this.buf = next;
  }

  writeByte(b) {
    this.ensure(1);
    this.buf[this.pos++] = b & 0xff;
  }

  writeU16(v) {
    this.ensure(2);
    this.buf[this.pos++] = v & 0xff;
    this.buf[this.pos++] = (v >> 8) & 0xff;
  }

  writeAscii(str) {
    this.ensure(str.length);
    for (let i = 0; i < str.length; i++) {
      this.buf[this.pos++] = str.charCodeAt(i) & 0xff;
    }
  }

  writeBytes(arr) {
    this.ensure(arr.length);
    this.buf.set(arr, this.pos);
    this.pos += arr.length;
  }

  toUint8Array() {
    return this.buf.subarray(0, this.pos);
  }
}

/**
 * Build a 256-color RGB palette (Uint8Array of length 768) via 5-bit median-cut
 * across one or more RGBA frame buffers, plus a 32768-entry O(1) lookup table.
 * @param {Array<Uint8ClampedArray>} rgbaFrames
 * @return {{palette: Uint8Array, lut: Uint8Array}}
 */
function buildAdaptivePalette(rgbaFrames) {
  const hist = new Uint32Array(32768);
  const sampleStride = rgbaFrames.length > 24 ? 2 : 1;

  for (let f = 0; f < rgbaFrames.length; f += sampleStride) {
    const d = rgbaFrames[f];
    for (let i = 0; i < d.length; i += 4) {
      const idx = ((d[i] >> 3) << 10) | ((d[i + 1] >> 3) << 5) | (d[i + 2] >> 3);
      hist[idx]++;
    }
  }

  // Always seed pure white and pure black so 2D line art stays crisp
  hist[32767] = Math.max(hist[32767], 1);
  hist[0] = Math.max(hist[0], 1);

  const colors = [];
  for (let idx = 0; idx < 32768; idx++) {
    const count = hist[idx];
    if (count > 0) {
      colors.push({
        idx,
        r: (idx >> 10) & 31,
        g: (idx >> 5) & 31,
        b: idx & 31,
        count,
      });
    }
  }

  const makeBox = (list) => {
    let rMin = 31, rMax = 0, gMin = 31, gMax = 0, bMin = 31, bMax = 0;
    let total = 0;
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      if (c.r < rMin) rMin = c.r;
      if (c.r > rMax) rMax = c.r;
      if (c.g < gMin) gMin = c.g;
      if (c.g > gMax) gMax = c.g;
      if (c.b < bMin) bMin = c.b;
      if (c.b > bMax) bMax = c.b;
      total += c.count;
    }
    return { list, rMin, rMax, gMin, gMax, bMin, bMax, total };
  };

  const boxes = [makeBox(colors)];
  while (boxes.length < 256) {
    let bestIdx = -1;
    let bestScore = 0;
    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i];
      if (box.list.length <= 1) continue;
      const range = Math.max(box.rMax - box.rMin, box.gMax - box.gMin, box.bMax - box.bMin);
      if (range === 0) continue;
      const score = range * Math.log2(box.total + 1);
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    if (bestIdx < 0) break;

    const box = boxes.splice(bestIdx, 1)[0];
    const rSpan = box.rMax - box.rMin;
    const gSpan = box.gMax - box.gMin;
    const bSpan = box.bMax - box.bMin;
    const ch = rSpan >= gSpan && rSpan >= bSpan ? 'r' : (gSpan >= bSpan ? 'g' : 'b');
    box.list.sort((a, b) => a[ch] - b[ch]);

    const half = box.total / 2;
    let acc = 0;
    let split = 1;
    for (let i = 0; i < box.list.length - 1; i++) {
      acc += box.list[i].count;
      if (acc >= half) {
        split = i + 1;
        break;
      }
    }
    boxes.push(makeBox(box.list.slice(0, split)));
    boxes.push(makeBox(box.list.slice(split)));
  }

  const palette = new Uint8Array(768);
  const palLen = boxes.length;
  for (let i = 0; i < palLen; i++) {
    const list = boxes[i].list;
    let rSum = 0, gSum = 0, bSum = 0, wSum = 0;
    for (let j = 0; j < list.length; j++) {
      const c = list[j];
      const r8 = (c.r << 3) | (c.r >> 2);
      const g8 = (c.g << 3) | (c.g >> 2);
      const b8 = (c.b << 3) | (c.b >> 2);
      rSum += r8 * c.count;
      gSum += g8 * c.count;
      bSum += b8 * c.count;
      wSum += c.count;
    }
    palette[i * 3] = Math.round(rSum / wSum);
    palette[i * 3 + 1] = Math.round(gSum / wSum);
    palette[i * 3 + 2] = Math.round(bSum / wSum);
  }

  // Build O(1) 5-bit RGB -> palette index LUT for every observed color
  const lut = new Uint8Array(32768);
  const mapped = new Uint8Array(32768);
  for (let i = 0; i < palLen; i++) {
    const list = boxes[i].list;
    for (let j = 0; j < list.length; j++) {
      lut[list[j].idx] = i;
      mapped[list[j].idx] = 1;
    }
  }

  // Map any unsampled colors encountered in skipped frames lazily
  const mapColor = (idx5) => {
    if (mapped[idx5]) return lut[idx5];
    const r = ((idx5 >> 10) & 31) << 3;
    const g = ((idx5 >> 5) & 31) << 3;
    const b = (idx5 & 31) << 3;
    let bestI = 0;
    let bestD = Infinity;
    for (let i = 0; i < palLen; i++) {
      const dr = r - palette[i * 3];
      const dg = g - palette[i * 3 + 1];
      const db = b - palette[i * 3 + 2];
      const d = dr * dr + dg * dg + db * db;
      if (d < bestD) {
        bestD = d;
        bestI = i;
      }
    }
    lut[idx5] = bestI;
    mapped[idx5] = 1;
    return bestI;
  };

  return { palette, lut, mapColor };
}

/**
 * Compress palette indices into GIF LZW sub-blocks (minCodeSize = 8).
 * @param {Uint8Array} indices
 * @param {ByteWriter} writer
 */
function writeLzwData(indices, writer) {
  const minCodeSize = 8;
  const clearCode = 1 << minCodeSize; // 256
  const eoiCode = clearCode + 1; // 257
  writer.writeByte(minCodeSize);

  // Hash table for (prefix << 8 | suffix) -> code
  const TABLE_SIZE = 8192;
  const keys = new Int32Array(TABLE_SIZE);
  const vals = new Int16Array(TABLE_SIZE);
  keys.fill(-1);

  let codeSize = minCodeSize + 1;
  let nextCode = eoiCode + 1;
  let bitBuf = 0;
  let bitCount = 0;

  const subBlock = new Uint8Array(256);
  let subLen = 0;

  const flushSubBlock = () => {
    if (subLen === 0) return;
    writer.writeByte(subLen);
    writer.writeBytes(subBlock.subarray(0, subLen));
    subLen = 0;
  };

  const emitCode = (code) => {
    bitBuf |= code << bitCount;
    bitCount += codeSize;
    while (bitCount >= 8) {
      subBlock[subLen++] = bitBuf & 0xff;
      bitBuf >>= 8;
      bitCount -= 8;
      if (subLen === 255) flushSubBlock();
    }
  };

  const resetTable = () => {
    keys.fill(-1);
    codeSize = minCodeSize + 1;
    nextCode = eoiCode + 1;
  };

  emitCode(clearCode);
  if (indices.length === 0) {
    emitCode(eoiCode);
    if (bitCount > 0) subBlock[subLen++] = bitBuf & 0xff;
    flushSubBlock();
    writer.writeByte(0);
    return;
  }

  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const suffix = indices[i];
    const key = (prefix << 8) | suffix;
    let slot = ((key * 2654435761) >>> 19) & (TABLE_SIZE - 1);
    let found = -1;
    while (keys[slot] !== -1) {
      if (keys[slot] === key) {
        found = vals[slot];
        break;
      }
      slot = (slot + 1) & (TABLE_SIZE - 1);
    }

    if (found !== -1) {
      prefix = found;
    } else {
      emitCode(prefix);
      if (nextCode < 4096) {
        keys[slot] = key;
        vals[slot] = nextCode;
        if (nextCode === (1 << codeSize) && codeSize < 12) {
          codeSize++;
        }
        nextCode++;
      } else {
        emitCode(clearCode);
        resetTable();
      }
      prefix = suffix;
    }
  }

  emitCode(prefix);
  emitCode(eoiCode);
  if (bitCount > 0) {
    subBlock[subLen++] = bitBuf & 0xff;
  }
  flushSubBlock();
  writer.writeByte(0); // Block terminator
}

/**
 * Encode an array of RGBA frames into a standard GIF89a Uint8Array.
 * @param {number} width
 * @param {number} height
 * @param {Array<{rgba: Uint8ClampedArray, delayCs: number}>} frames
 * @param {{loopCount?: number, onProgress?: Function}} [options]
 * @return {Promise<Uint8Array>}
 */
export async function encodeGif89a(width, height, frames, options = {}) {
  const loopCount = Math.max(0, Math.min(65535, Math.round(Number(options.loopCount ?? 0))));
  const { palette, mapColor } = buildAdaptivePalette(frames.map((f) => f.rgba));

  const writer = new ByteWriter(Math.max(65536, width * height));

  // Header + Logical Screen Descriptor (Global Color Table = 256 colors)
  writer.writeAscii('GIF89a');
  writer.writeU16(width);
  writer.writeU16(height);
  writer.writeByte(0xf7); // GCT flag=1, colorRes=7, sort=0, size=7 (2^(7+1)=256)
  writer.writeByte(0); // background color index
  writer.writeByte(0); // pixel aspect ratio
  writer.writeBytes(palette);

  // NETSCAPE2.0 Application Extension (0 = loop forever, N = repeat N times)
  writer.writeByte(0x21);
  writer.writeByte(0xff);
  writer.writeByte(11);
  writer.writeAscii('NETSCAPE2.0');
  writer.writeByte(3);
  writer.writeByte(1);
  writer.writeU16(loopCount);
  writer.writeByte(0);

  const pixelCount = width * height;
  const indices = new Uint8Array(pixelCount);

  for (let fi = 0; fi < frames.length; fi++) {
    const { rgba, delayCs } = frames[fi];
    for (let p = 0; p < pixelCount; p++) {
      const o = p * 4;
      const idx5 = ((rgba[o] >> 3) << 10) | ((rgba[o + 1] >> 3) << 5) | (rgba[o + 2] >> 3);
      indices[p] = mapColor(idx5);
    }

    // Graphic Control Extension
    writer.writeByte(0x21);
    writer.writeByte(0xf9);
    writer.writeByte(4);
    writer.writeByte(0x04); // disposal = 1 (do not dispose), no transparency
    writer.writeU16(Math.max(2, Math.round(delayCs)));
    writer.writeByte(0);
    writer.writeByte(0);

    // Image Descriptor
    writer.writeByte(0x2c);
    writer.writeU16(0);
    writer.writeU16(0);
    writer.writeU16(width);
    writer.writeU16(height);
    writer.writeByte(0); // use Global Color Table, non-interlaced

    // LZW Image Data
    writeLzwData(indices, writer);

    if (options.onProgress) {
      options.onProgress(Math.round(((fi + 1) / frames.length) * 100));
    }
    await new Promise((r) => setTimeout(r, 0));
  }

  // GIF Trailer
  writer.writeByte(0x3b);
  return writer.toUint8Array();
}
