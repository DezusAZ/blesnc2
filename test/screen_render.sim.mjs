// Mount the Screen panel under a DOM shim, click Start, pump synthetic AA:55:F0
// pixel frames through the raw-byte path, and assert it parses frames + updates
// diagnostics without throwing (canvas is a no-op in the shim).
import assert from 'node:assert';

class Node {
  constructor(tag) {
    this.nodeType = tag === '#text' ? 3 : 1; this.tagName = String(tag).toUpperCase();
    this.children = []; this.childNodes = this.children; this.parentNode = null;
    this.style = {}; this.dataset = {}; this.attributes = {}; this._id = ''; this.className = ''; this._value = ''; this._listeners = {};
    const self = this;
    this.classList = { add: (...c) => c.forEach((x) => { if (!self.className.split(' ').includes(x)) self.className = (self.className + ' ' + x).trim(); }), remove: () => {}, toggle: () => {}, contains: () => false };
  }
  set id(v) { this._id = v; if (v) byId['#' + v] = this; } get id() { return this._id; }
  set innerHTML(v) { this._html = v; } get innerHTML() { return this._html || ''; }
  set value(v) { this._value = v; } get value() { return this._value; }
  set textContent(v) { this._text = v; } get textContent() { return this._text; }
  _adopt(k) { if (Array.isArray(k)) throw new TypeError('append Array'); if (k == null) throw new TypeError('append null'); if (typeof k === 'string') return; if (!(k instanceof Node)) throw new TypeError('append non-node'); k.parentNode = this; this.children.push(k); }
  append(...k) { for (const x of k) this._adopt(x); }
  appendChild(k) { this._adopt(k); return k; }
  removeChild(k) { const i = this.children.indexOf(k); if (i >= 0) this.children.splice(i, 1); return k; }
  remove() { const p = this.parentNode; if (p) p.removeChild(this); }
  addEventListener(t, fn) { (this._listeners[t] ||= []).push(fn); }
  dispatch(t, ev = {}) { (this._listeners[t] || []).forEach((fn) => fn(ev)); }
  setAttribute(k, v) { this.attributes[k] = v; } getAttribute(k) { return this.attributes[k]; }
  click() { this.dispatch('click', {}); }
  find(pred, out = []) { if (pred(this)) out.push(this); for (const c of this.children) if (c instanceof Node) c.find(pred, out); return out; }
  text() { let s = this._text || ''; for (const c of this.children) if (c instanceof Node) s += c.text(); return s; }
}
const byId = {};
const doc = {
  createElement: (t) => new Node(t), // canvas has no getContext → cctx stays null
  createTextNode: (t) => { const n = new Node('#text'); n.textContent = String(t); return n; },
  body: new Node('body'),
  querySelector: (s) => byId[s] || null, querySelectorAll: () => [],
};
globalThis.document = doc;
globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(), 0);
globalThis.URL = { createObjectURL: () => 'x', revokeObjectURL: () => {} };
globalThis.Blob = class {}; globalThis.TextEncoder = TextEncoder;

const panel = (await import('../app/js/panels/screen.js')).default;

let rawHandler = null;
const calls = { streamSet: [] };
const device = {
  onRawBytes(h) { rawHandler = h; return () => { rawHandler = null; }; },
  async oledStreamSet(on) { calls.streamSet.push(on); return true; },
};
const ctx = { device, log: () => {}, toast: () => {} };

const root = new Node('div');
let err = null;
try {
  await panel.mount(root, ctx);
  const startBtn = root.find((n) => n.tagName === 'BUTTON' && n.text().includes('Start mirror'))[0];
  assert.ok(startBtn, 'Start button present');
  startBtn.click();
  await new Promise((r) => setTimeout(r, 5));
  assert.ok(rawHandler, 'panel subscribed to raw bytes');
  assert.deepStrictEqual(calls.streamSet, [true], 'oledStreamSet(true) called');

  // pump a full 128x64 frame (1024 bytes) framed by magic, then a trailing magic
  const MAGIC = [0xaa, 0x55, 0xf0];
  const fb = new Uint8Array(1024); fb[0] = 0xff;
  rawHandler(Uint8Array.from([...MAGIC, ...fb, ...MAGIC]));
  await new Promise((r) => setTimeout(r, 600)); // let the rate window tick + diag redraw

  const diag = byId['#screen-diag'];
  assert.ok(diag, 'diag host exists');
  const txt = diag.text();
  assert.ok(/1024 bytes/.test(txt), `diag should report a 1024-byte payload; got: ${txt.slice(0, 120)}`);
} catch (e) { err = e; }

if (err) { console.log('THREW:', err.stack.split('\n').slice(0, 6).join('\n')); process.exit(2); }
console.log('stream cmds     :', calls.streamSet);
console.log('PASS — Screen panel mounts, starts the stream, parses a 1024-byte frame, updates diagnostics.');
process.exit(0);
