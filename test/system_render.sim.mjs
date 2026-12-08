// Mount the System panel under a DOM shim with a fake device; assert the four
// control cards render and the Wi-Fi adapter "Associate" path calls through.
import assert from 'node:assert';

class Node {
  constructor(tag) {
    this.nodeType = tag === '#text' ? 3 : 1; this.tagName = String(tag).toUpperCase();
    this.children = []; this.childNodes = this.children; this.parentNode = null;
    this.style = {}; this.dataset = {}; this.attributes = {}; this._id = ''; this.className = ''; this._html = ''; this._value = ''; this._listeners = {};
    const self = this;
    this.classList = { add: (...c) => c.forEach((x) => { if (!self.className.split(' ').includes(x)) self.className = (self.className + ' ' + x).trim(); }), remove: (...c) => c.forEach((x) => { self.className = self.className.split(' ').filter((y) => y && y !== x).join(' '); }), toggle: () => {}, contains: (x) => self.className.split(' ').includes(x) };
  }
  set id(v) { this._id = v; } get id() { return this._id; }
  set innerHTML(v) { this._html = v; } get innerHTML() { return this._html; }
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
  querySelector() { return null; } querySelectorAll() { return []; }
  find(pred, out = []) { if (pred(this)) out.push(this); for (const c of this.children) if (c instanceof Node) c.find(pred, out); return out; }
  text() { let s = this._text || ''; for (const c of this.children) if (c instanceof Node) s += c.text(); return s; }
}
const doc = { createElement: (t) => new Node(t), createTextNode: (t) => { const n = new Node('#text'); n.textContent = String(t); return n; }, body: new Node('body') };
globalThis.document = doc;
globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(), 0);
globalThis.queueMicrotask = (fn) => Promise.resolve().then(fn);
globalThis.URL = { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} };
globalThis.Blob = class {};
globalThis.TextEncoder = TextEncoder;

const panel = (await import('../app/js/panels/system.js')).default;

const calls = { adapter: 0 };
const device = {
  async meshStatus() { return { enabled: true, nodes: 3, channel: 7 }; },
  async deviceInfo() { return { serial: 'ABC123', version: '1.1.0', mode: 'host' }; },
  async systemStatus() { return { uptime_s: 42, heap_free: 120000, battery_pct: 88 }; },
  async wifiAdapterStart(target) { calls.adapter++; return { up: true, ip: '10.0.0.9', ssid: target.ssid }; },
  async wifiAdapterStop() {},
  async stopTask() {}, async bleReset() {}, async reboot() {}, async settingsGet() { return {}; },
  async meshNodes() { return { nodes: [] }; }, async meshPing() { return { ok: true }; },
};
const ui = await import('../app/js/ui.js');
const ctx = { device, ui, log: () => {}, toast: () => {}, modal: ui.modal, download: () => {}, copy: () => {} };

const root = new Node('div');
let err = null;
try {
  await panel.mount(root, ctx);
  await new Promise((r) => setTimeout(r, 30)); // let card loads resolve
} catch (e) { err = e; }
if (err) { console.log('MOUNT THREW:', err.stack.split('\n').slice(0, 6).join('\n')); process.exit(2); }

const titles = root.find((n) => n.tagName === 'SPAN').map((n) => n.text()).filter(Boolean);
const want = ['Wi-Fi adapter', 'Shiver mesh', 'Identity & status', 'Maintenance'];
let ok = true;
for (const t of want) if (!titles.some((x) => x.includes(t))) { console.log('FAIL: missing card', t); ok = false; }

// drive the adapter Associate button
try {
  const ssidInput = root.find((n) => n.tagName === 'INPUT' && n.attributes.placeholder === 'network name')[0];
  if (ssidInput) ssidInput.value = 'HomeNet';
  const assoc = root.find((n) => n.tagName === 'BUTTON' && n.find((x) => x.text?.() === 'Associate' || x.textContent === 'Associate').length)[0];
  if (assoc) { assoc.click(); await new Promise((r) => setTimeout(r, 20)); }
} catch (e) { console.log('associate path threw:', e.message); ok = false; }

console.log('cards rendered  :', want.filter((t) => titles.some((x) => x.includes(t))).length, '/ 4');
console.log('adapter called  :', calls.adapter);
if (!calls.adapter) { console.log('FAIL: Associate did not call wifiAdapterStart'); ok = false; }
console.log(ok ? '\nPASS — System panel renders all cards and the adapter path works.' : '\nFAIL');
process.exit(ok ? 0 : 1);
