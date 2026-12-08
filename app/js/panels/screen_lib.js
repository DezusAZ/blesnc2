// Screen-mirror helpers. The device's OLED "display stream" is framed by
// PIXEL_MAGIC (AA 55 F0) and rides the serial link as non-control bytes. The
// exact per-frame layout past the magic is undocumented, so the demuxer is
// FORMAT-AGNOSTIC: it treats everything between two magics as one frame payload.
// That way we can reverse-engineer the real layout live from the hardware.
import { PIXEL_MAGIC } from '../protocol.js';

const M0 = PIXEL_MAGIC[0], M1 = PIXEL_MAGIC[1], M2 = PIXEL_MAGIC[2];

function findMagic(buf, from) {
  for (let i = from; i + 3 <= buf.length; i++) {
    if (buf[i] === M0 && buf[i + 1] === M1 && buf[i + 2] === M2) return i;
  }
  return -1;
}

export class PixelDemuxer {
  constructor() { this.buf = new Uint8Array(0); }
  reset() { this.buf = new Uint8Array(0); }

  // Feed raw bytes; return an array of frame payloads (bytes strictly between
  // consecutive AA:55:F0 magics).
  feed(bytes) {
    if (bytes && bytes.length) {
      const merged = new Uint8Array(this.buf.length + bytes.length);
      merged.set(this.buf); merged.set(bytes, this.buf.length);
      this.buf = merged;
    }
    const frames = [];
    let start = findMagic(this.buf, 0);
    if (start === -1) {
      // No magic yet — keep only a 2-byte tail (a magic could be split across feeds).
      if (this.buf.length > 2) this.buf = this.buf.subarray(this.buf.length - 2);
      return frames;
    }
    let next;
    while ((next = findMagic(this.buf, start + 3)) !== -1) {
      frames.push(this.buf.subarray(start + 3, next));
      start = next;
    }
    // Retain from the last (incomplete) frame's magic onward. Cap growth so a
    // stream that never re-syncs can't grow unbounded.
    this.buf = this.buf.subarray(start);
    if (this.buf.length > 65536) this.buf = this.buf.subarray(this.buf.length - 4096);
    return frames;
  }
}

// Decode a frame payload into RGBA pixels for a w×h monochrome OLED.
// SSD1306 page layout by default: byte b = fb[(y>>3)*w + x], bit (y&7).
// `offset:'end'` uses the LAST w*h/8 bytes (skips any leading header); 'start'
// uses the first. `rowMode` treats the framebuffer as 1bpp row-major instead.
export function fbToRGBA(payload, opts = {}) {
  const { w = 128, h = 64, invert = false, offset = 'end', rowMode = false,
    on = [96, 224, 255], off = [11, 17, 24] } = opts;
  const need = (w * h) >> 3;
  let fb;
  if (payload.length >= need) fb = offset === 'end' ? payload.subarray(payload.length - need) : payload.subarray(0, need);
  else { fb = new Uint8Array(need); fb.set(payload); }

  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let bit;
      if (rowMode) {
        const i = y * w + x;
        bit = (fb[i >> 3] >> (7 - (i & 7))) & 1;
      } else {
        bit = (fb[(y >> 3) * w + x] >> (y & 7)) & 1;
      }
      if (invert) bit ^= 1;
      const c = bit ? on : off;
      const o = (y * w + x) * 4;
      rgba[o] = c[0]; rgba[o + 1] = c[1]; rgba[o + 2] = c[2]; rgba[o + 3] = 255;
    }
  }
  return rgba;
}

export function hexPreview(bytes, n = 32) {
  const s = [];
  for (let i = 0; i < Math.min(n, bytes.length); i++) s.push(bytes[i].toString(16).padStart(2, '0'));
  return s.join(' ') + (bytes.length > n ? ' …' : '');
}
