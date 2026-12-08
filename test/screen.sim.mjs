// Verify the pixel demuxer extracts AA:55:F0-delimited frames (even split across
// feeds) and that the SSD1306 framebuffer decoder lights the right pixels.
import assert from 'node:assert';
import { PixelDemuxer, fbToRGBA } from '../app/js/panels/screen_lib.js';

let pass = 0, fail = 0;
const test = (n, fn) => { try { fn(); console.log(`  ok   ${n}`); pass++; } catch (e) { console.log(`  FAIL ${n}\n       ${e.message}`); fail++; } };
const MAGIC = [0xaa, 0x55, 0xf0];
const frame = (payload) => Uint8Array.from([...MAGIC, ...payload]);

test('extracts two frames delimited by magic', () => {
  const d = new PixelDemuxer();
  const stream = Uint8Array.from([...frame([1, 2, 3]), ...frame([4, 5, 6, 7])]);
  // trailing magic so the 2nd frame is delimited
  const frames = d.feed(Uint8Array.from([...stream, ...MAGIC]));
  assert.strictEqual(frames.length, 2);
  assert.deepStrictEqual([...frames[0]], [1, 2, 3]);
  assert.deepStrictEqual([...frames[1]], [4, 5, 6, 7]);
});

test('reassembles a frame + magic split across feeds', () => {
  const d = new PixelDemuxer();
  let out = [];
  out = out.concat(d.feed(Uint8Array.from([0xaa, 0x55]))); // partial magic
  out = out.concat(d.feed(Uint8Array.from([0xf0, 9, 9, 9]))); // completes magic + payload start
  out = out.concat(d.feed(Uint8Array.from([9, 0xaa, 0x55, 0xf0]))); // more payload + next magic
  assert.strictEqual(out.length, 1);
  assert.deepStrictEqual([...out[0]], [9, 9, 9, 9]);
});

test('ignores noise before the first magic', () => {
  const d = new PixelDemuxer();
  const frames = d.feed(Uint8Array.from([1, 2, 3, 4, ...frame([42]), ...MAGIC]));
  assert.strictEqual(frames.length, 1);
  assert.deepStrictEqual([...frames[0]], [42]);
});

test('fbToRGBA lights SSD1306 pixels: byte0 bit0 = (0,0)', () => {
  const fb = new Uint8Array((128 * 64) >> 3);
  fb[0] = 0x01;                 // page0 col0, bit0 → pixel (0,0)
  fb[1] = 0x80;                 // page0 col1, bit7 → pixel (1,7)
  const rgba = fbToRGBA(fb, { w: 128, h: 64, offset: 'start' });
  const on = (x, y) => rgba[(y * 128 + x) * 4] > 40; // R channel of "on" color
  assert.ok(on(0, 0), 'pixel (0,0) should be on');
  assert.ok(on(1, 7), 'pixel (1,7) should be on');
  assert.ok(!on(5, 5), 'pixel (5,5) should be off');
});

test('fbToRGBA offset:end skips a leading header', () => {
  const need = (128 * 64) >> 3;
  const payload = new Uint8Array(4 + need); // 4-byte header + framebuffer
  payload[4] = 0x01;            // first fb byte → pixel (0,0)
  const rgba = fbToRGBA(payload, { w: 128, h: 64, offset: 'end' });
  assert.ok(rgba[0] > 40, 'pixel (0,0) on after skipping 4-byte header');
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
