// Mount the Flock panel, feed a Flock AP (via scan) and a crafted wildcard-probe
// frame from a Flock OUI (via monitor), and assert both are detected + rendered.
import assert from 'node:assert';
import { buildProbeReq, parseMac } from '../app/js/panels/wifi_lib.js';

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
const doc = { createElement: (t) => new Node(t), createTextNode: (t) => { const n = new Node('#text'); n.textContent = String(t); return n; }, body: new Node('body'), querySelector: (s) => byId[s] || null, querySelectorAll: () => [] };
globalThis.document = doc;
globalThis.window = {};
globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(), 0);
globalThis.URL = { createObjectURL: () => 'x', revokeObjectURL: () => {} };
globalThis.Blob = class {}; globalThis.TextEncoder = TextEncoder;

const panel = (await import('../app/js/panels/flock.js')).default;

let frameHandler = null;
const device = {
  async wifiScan(opts, onNet) { onNet?.({ bssid: '9a:11:22:33:44:55', ssid: 'Flock-Z9X2', rssi: -55, channel: 6 }); return []; },
  async bleScan() { return []; },
  onWifiFrame(h) { frameHandler = h; return () => { frameHandler = null; }; },
  async wifiMonitorStart() {},
  async stopTask() {},
};
const ui = await import('../app/js/ui.js');
const ctx = { device, ui, log: () => {}, toast: () => {}, modal: ui.modal, download: () => {} };

const root = new Node('div');
let err = null;
try {
  await panel.mount(root, ctx);
  const startBtn = root.find((n) => n.tagName === 'BUTTON' && n.text().includes('Start detection'))[0];
  assert.ok(startBtn, 'Start button present');
  startBtn.click();
  await new Promise((r) => setTimeout(r, 60)); // scanPass fires the AP; monitorHop ch1 registers the frame handler
  assert.ok(frameHandler, 'monitor registered a frame handler');

  // craft a wildcard probe request from a Flock-observed OUI (d0:39:57)
  const frame = buildProbeReq(parseMac('d0:39:57:ab:cd:ef'), ''); // '' = wildcard SSID IE (len 0)
  const phy = [0xce, 1, 0, 0, 0, 0]; // rssi -50, channel 1
  frameHandler(Uint8Array.from([...phy, ...frame]));
  await new Promise((r) => setTimeout(r, 30));
} catch (e) { err = e; }
if (err) { console.log('THREW:', err.stack.split('\n').slice(0, 6).join('\n')); process.exit(2); }

const list = byId['#flock-list'];
const txt = list ? list.text() : '';
console.log('list has Flock AP :', /9a:11:22:33:44:55/.test(txt));
console.log('list has probe   :', /d0:39:57:ab:cd:ef/.test(txt));
console.log('has confirmed    :', /confirmed/.test(txt));
console.log('has likely       :', /likely/.test(txt));

let ok = true;
if (!/9a:11:22:33:44:55/.test(txt)) { console.log('FAIL: Flock AP (SSID match) not detected'); ok = false; }
if (!/d0:39:57:ab:cd:ef/.test(txt)) { console.log('FAIL: wildcard-probe Flock OUI not detected'); ok = false; }
if (!/confirmed/.test(txt)) { console.log('FAIL: no confirmed classification'); ok = false; }
if (!/likely/.test(txt)) { console.log('FAIL: no likely classification'); ok = false; }
console.log(ok ? '\nPASS — Flock panel detects an SSID-match AP (confirmed) and an OUI+wildcard-probe (likely).' : '\nFAIL');
process.exit(ok ? 0 : 1);
