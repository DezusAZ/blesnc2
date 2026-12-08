// Mount the REAL poison.js panel under a faithful DOM shim, run the engine
// briefly against a fake device, and assert: it renders, grows the pool from
// discovery, and emits phantom BLE adverts + Wi-Fi frames — then tears down
// cleanly (no null-deref after unmount stops the loop).
import assert from 'node:assert';

class Node {
  constructor(tag) {
    this.nodeType = tag === '#text' ? 3 : 1;
    this.tagName = String(tag).toUpperCase();
    this.children = []; this.childNodes = this.children; this.parentNode = null;
    this.style = {}; this.dataset = {}; this.attributes = {};
    this._id = ''; this.className = ''; this._html = ''; this._value = ''; this._listeners = {};
    const self = this;
    this.classList = {
      add: (...cs) => cs.forEach((c) => { if (!self.className.split(' ').includes(c)) self.className = (self.className + ' ' + c).trim(); }),
      remove: (...cs) => cs.forEach((c) => { self.className = self.className.split(' ').filter((x) => x && x !== c).join(' '); }),
      toggle: (c, on) => { on ? self.classList.add(c) : self.classList.remove(c); },
      contains: (c) => self.className.split(' ').includes(c),
    };
  }
  set id(v) { this._id = v; } get id() { return this._id; }
  set innerHTML(v) { this._html = v; } get innerHTML() { return this._html; }
  set value(v) { this._value = v; } get value() { return this._value; }
  set textContent(v) { this._text = v; } get textContent() { return this._text; }
  _adopt(k) {
    if (Array.isArray(k)) throw new TypeError("append: Array is not a Node");
    if (k == null) throw new TypeError('append: null');
    if (typeof k === 'string') return;
    if (!(k instanceof Node)) throw new TypeError('append: not a Node');
    k.parentNode = this; this.children.push(k);
  }
  append(...kids) { for (const k of kids) this._adopt(k); }
  appendChild(k) { this._adopt(k); return k; }
  removeChild(k) { const i = this.children.indexOf(k); if (i >= 0) this.children.splice(i, 1); return k; }
  remove() { const p = this.parentNode; if (p) p.removeChild(this); }
  addEventListener(t, fn) { (this._listeners[t] ||= []).push(fn); }
  dispatch(t, ev = {}) { (this._listeners[t] || []).forEach((fn) => fn(ev)); }
  setAttribute(k, v) { this.attributes[k] = v; }
  getAttribute(k) { return this.attributes[k]; }
  click() { this.dispatch('click', {}); }
  closest() { return null; }
  find(pred, out = []) { if (pred(this)) out.push(this); for (const c of this.children) if (c instanceof Node) c.find(pred, out); return out; }
}
const byId = {};
const doc = {
  createElement: (t) => new Node(t),
  createTextNode: (t) => { const n = new Node('#text'); n.textContent = String(t); return n; },
  body: new Node('body'),
  querySelector: (sel) => byId[sel] || null,
  querySelectorAll: () => [],
};
globalThis.document = doc;
globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(), 0);
globalThis.URL = { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} };
globalThis.Blob = class { constructor(p, o) { this.parts = p; this.type = o?.type; } };
globalThis.TextEncoder = TextEncoder;
const store = {};
globalThis.localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };

// Deterministic RNG so the test is reproducible. Values in [0, 0.5) keep the
// panel on its PRIMARY path — nextBlePhantom() takes the "clone a real observed
// identity" branch (gated by Math.random() < 0.85) rather than the ~15% seed
// fallback — so a phantom always clones one of the injected real OUIs. (The
// seed-device fallback is legitimate behavior; it's just not what this test
// pins down, and mixing it in was the sole cause of the old flakiness.)
let _seed = 0x2f6e2b1;
Math.random = () => { _seed = (_seed * 1103515245 + 12345) & 0x7fffffff; return (_seed % 1000) / 2000; };

// track elements by #id so panel's document.querySelector('#poison-...') works
const _create = doc.createElement;
doc.createElement = (t) => { const n = _create(t); const setId = Object.getOwnPropertyDescriptor(Node.prototype, 'id').set; Object.defineProperty(n, 'id', { get() { return this._id; }, set(v) { this._id = v; if (v) byId['#' + v] = this; } }); return n; };

const panel = (await import('../app/js/panels/poison.js')).default;

const calls = { bleAdv: [], wifiRawTx: 0, bleScan: 0, wifiScan: 0, stopTask: 0, monitor: 0 };
const device = {
  async bleScan(opts, onDevice) {
    calls.bleScan++;
    onDevice?.({ address: '3c:15:c2:11:22:33', rssi: -40, name: 'AirPods', company_id: 0x004c });
    onDevice?.({ address: 'a4:83:e7:aa:bb:cc', rssi: -55, name: 'Galaxy Watch', company_id: 0x0075 });
    return [];
  },
  async wifiScan(opts, onNet) { calls.wifiScan++; onNet?.({ bssid: '5c:0a:5b:de:ad:01', ssid: 'CoffeeShop', rssi: -60 }); return []; },
  async wifiMonitorStart() { calls.monitor++; },
  onWifiFrame() { return () => {}; },
  async bleAdv(spec) { calls.bleAdv.push(spec); },
  async wifiRawTx() { calls.wifiRawTx++; return true; },
  async stopTask() { calls.stopTask++; },
};
const ctx = { device, log: () => {}, toast: () => {}, download: () => {} };

// toggle a labelled switch off/on
function setToggle(root, label, on) {
  const sw = root.find((n) => n.tagName === 'LABEL' && n.find((x) => x.textContent === label).length)[0];
  assert.ok(sw, `toggle '${label}' not found`);
  const cb = sw.find((n) => n.tagName === 'INPUT')[0];
  cb.dispatch('change', { target: { checked: on } });
}

const root = new Node('div');
await panel.mount(root, ctx);

// Skip the 3s probe-harvest so the test reaches chaff quickly.
setToggle(root, 'Harvest probes', false);

const startBtn = root.find((n) => n.tagName === 'BUTTON' && n.find((x) => x.textContent === 'Start poisoning').length)[0];
assert.ok(startBtn, 'Start button present');

let err = null;
try {
  startBtn.click();
  await new Promise((r) => setTimeout(r, 500)); // discover (instant) + a chaff tick
  panel.unmount();
  await new Promise((r) => setTimeout(r, 300)); // let the loop unwind (no null-deref)
} catch (e) { err = e; }

if (err) { console.log('THREW:', err.stack.split('\n').slice(0, 6).join('\n')); process.exit(2); }

const macs = calls.bleAdv.map((s) => s.mac);
console.log('bleScan calls   :', calls.bleScan);
console.log('wifiScan calls  :', calls.wifiScan);
console.log('phantom BLE adv :', calls.bleAdv.length, calls.bleAdv.slice(0, 2).map((s) => `${s.name}/${s.mac}/mfg:${s.mfg}`));
console.log('phantom Wi-Fi tx:', calls.wifiRawTx);
console.log('pool saved      :', store['bleshark_poison_pool_v1'] ? 'yes' : 'no');

let ok = true;
if (!(calls.bleScan > 0 && calls.wifiScan > 0)) { console.log('FAIL: discovery did not run both bands'); ok = false; }
if (!(calls.bleAdv.length > 0 && calls.wifiRawTx > 0)) { console.log('FAIL: chaff not emitted on both bands'); ok = false; }
if (calls.bleAdv.length) {
  const s = calls.bleAdv[0];
  // realistic: carries a name + manufacturer data + connectable, keeps a real OUI, new tail
  if (!s.name) { console.log('FAIL: phantom advert has no name'); ok = false; }
  if (!s.mfg) { console.log('FAIL: phantom advert has no manufacturer data'); ok = false; }
  if (s.connectable !== true) { console.log('FAIL: phantom advert not connectable'); ok = false; }
  const real = new Set(['3c:15:c2:11:22:33', 'a4:83:e7:aa:bb:cc']);
  if (macs.some((m) => real.has(m))) { console.log('FAIL: scramble emitted an exact real MAC'); ok = false; }
  if (!macs.every((m) => /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(m))) { console.log('FAIL: malformed phantom MAC'); ok = false; }
  // cloned identity: phantom OUI must match a real observed OUI
  const realOuis = new Set(['3c:15:c2', 'a4:83:e7']);
  if (!macs.every((m) => realOuis.has(m.slice(0, 8)))) { console.log('FAIL: phantom OUI is not a cloned real OUI'); ok = false; }
}
if (!store['bleshark_poison_pool_v1']) { console.log('FAIL: pool not persisted'); ok = false; }

console.log(ok ? '\nPASS — poisoner discovers, emits REALISTIC (named + mfg) phantoms, persists, tears down clean.' : '\nFAIL');
process.exit(ok ? 0 : 1);
