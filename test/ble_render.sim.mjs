// Mount the REAL ble.js panel under a faithful DOM shim and drive a scan, to
// catch a render exception that only fires in a browser (arrays to append,
// previousSibling/closest, innerHTML, etc.). If the panel throws while drawing
// real device rows, that's the "detected but not displayed" bug.
import assert from 'node:assert';

class Node {
  constructor(tag) {
    this.nodeType = tag === '#text' ? 3 : 1;
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.childNodes = this.children;
    this.parentNode = null;
    this.style = {};
    this.dataset = {};
    this.attributes = {};
    this._id = '';
    this.className = '';
    this._html = '';
    this._listeners = {};
    const self = this;
    this.classList = {
      add: (...cs) => cs.forEach((c) => { if (!self.className.split(' ').includes(c)) self.className = (self.className + ' ' + c).trim(); }),
      remove: (...cs) => cs.forEach((c) => { self.className = self.className.split(' ').filter((x) => x && x !== c).join(' '); }),
      toggle: (c, on) => { on ? self.classList.add(c) : self.classList.remove(c); },
      contains: (c) => self.className.split(' ').includes(c),
    };
  }
  set id(v) { this._id = v; } get id() { return this._id; }
  set innerHTML(v) { this._html = v; this.children.length = 0; } get innerHTML() { return this._html; }
  set textContent(v) { this._text = v; } get textContent() { return this._text; }
  get firstChild() { return this.children[0] || null; }
  get previousSibling() {
    const p = this.parentNode; if (!p) return null;
    const i = p.children.indexOf(this); return i > 0 ? p.children[i - 1] : null;
  }
  _adopt(k) {
    // Faithful to real DOM: append/appendChild accept only Node or string.
    if (Array.isArray(k)) throw new TypeError("Failed to execute 'append': argument is an Array, not a Node");
    if (k == null) throw new TypeError('append: null is not a Node');
    if (typeof k === 'string') return; // text node, fine
    if (!(k instanceof Node)) throw new TypeError('append: not a Node: ' + typeof k);
    k.parentNode = this; this.children.push(k);
  }
  append(...kids) { for (const k of kids) this._adopt(k); }
  appendChild(k) { this._adopt(k); return k; }
  removeChild(k) { const i = this.children.indexOf(k); if (i >= 0) this.children.splice(i, 1); return k; }
  remove() { const p = this.parentNode; if (p) p.removeChild(this); }
  addEventListener(t, fn) { (this._listeners[t] ||= []).push(fn); }
  setAttribute(k, v) { this.attributes[k] = v; }
  getAttribute(k) { return this.attributes[k]; }
  setPointerCapture() {}
  click() { (this._listeners.click || []).forEach((fn) => fn({})); }
  closest() { return null; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  // recursively collect text/rows for assertions
  find(pred, out = []) { if (pred(this)) out.push(this); for (const c of this.children) if (c instanceof Node) c.find(pred, out); return out; }
}
const doc = {
  createElement: (t) => new Node(t),
  createTextNode: (t) => { const n = new Node('#text'); n.textContent = String(t); return n; },
  body: new Node('body'),
};
globalThis.document = doc;
globalThis.requestAnimationFrame = (fn) => fn();
globalThis.URL = { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} };
globalThis.Blob = class { constructor(p, o) { this.parts = p; this.type = o?.type; } };
globalThis.TextEncoder = TextEncoder;

const panel = (await import('../app/js/panels/ble.js')).default;

// Fake device: bleScan resolves to two devices (as the proven protocol path would).
const device = {
  // Mimic the live path: fire onDevice per advertisement, THEN resolve. Also
  // reject the "ack" scenario is covered by the protocol sim; here we ensure the
  // panel renders live callbacks even if the promise later rejected.
  async bleScan(opts, onDevice) {
    const devs = [
      { address: '00:1B:63:11:22:33', addr_type: 0, rssi: -52, name: 'Test-Watch', company_id: 76 },
      { address: 'AA:BB:CC:DD:EE:FF', addr_type: 1, rssi: -80 },
    ];
    for (const d of devs) onDevice?.(d);
    return devs;
  },
  async bleReset() {},
};
const ctx = { device, log: () => {}, toast: () => {}, go: () => {} };

const root = new Node('div');
await panel.mount(root, ctx);

// Find and click the Scan button.
const scanBtn = root.find((n) => n.tagName === 'BUTTON' && n.find((x) => x.textContent === 'Scan').length)[0];
assert.ok(scanBtn, 'scan button not found');

let renderError = null;
try {
  scanBtn.click();
  // let the async runScan settle
  await new Promise((r) => setTimeout(r, 30));
} catch (e) { renderError = e; }

// Count device-address cells in the rendered tree.
const addrCells = root.find((n) => n.find((x) => x.textContent === '00:1B:63:11:22:33').length && n.tagName === 'TD');
const shownAddr = root.find((n) => n.textContent === '00:1B:63:11:22:33').length;

if (renderError) {
  console.log('RENDER THREW:', renderError.message);
  console.log(renderError.stack.split('\n').slice(0, 6).join('\n'));
  process.exit(2);
}
console.log('device rows shown:', shownAddr);
if (shownAddr > 0) { console.log('PASS — panel renders device rows.'); process.exit(0); }
console.log('FAIL — no device rows rendered (silent).'); process.exit(1);
