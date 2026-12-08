// Mount the Shiver panel under a DOM shim; assert the cards render and a "Fleet"
// button dispatches meshExec with the right opcode.
import assert from 'node:assert';
import { CMD } from '../app/js/protocol.js';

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
  querySelector(s) { return byId[s] || null; } querySelectorAll() { return []; }
  find(pred, out = []) { if (pred(this)) out.push(this); for (const c of this.children) if (c instanceof Node) c.find(pred, out); return out; }
  text() { let s = this._text || ''; for (const c of this.children) if (c instanceof Node) s += c.text(); return s; }
}
const byId = {};
const doc = { createElement: (t) => new Node(t), createTextNode: (t) => { const n = new Node('#text'); n.textContent = String(t); return n; }, body: new Node('body'), querySelector: (s) => byId[s] || null, querySelectorAll: () => [] };
globalThis.document = doc;
globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(), 0);
globalThis.TextEncoder = TextEncoder;

const panel = (await import('../app/js/panels/shiver.js')).default;
const ui = await import('../app/js/ui.js');

const calls = { meshExec: [] };
const device = {
  async meshStatus() { return { enabled: true, name: 'mymesh', channel: 7, role: 'root', rate: '1M', nodes: 2 }; },
  async meshNodes() { return { nodes: [{ id: 'ab12', role: 'leaf', rssi: -40 }] }; },
  async meshPing() { return { ok: true }; },
  async meshExec(op, args) { calls.meshExec.push(op); return { fleet: true, ack: 2 }; },
  async settingsGet() { return { shiver: { enabled: true, name: 'mymesh' } }; },
  async settingsSet() { return {}; },
};
const ctx = { device, ui, log: () => {}, toast: () => {}, modal: ui.modal };

const root = new Node('div');
let err = null;
try {
  await panel.mount(root, ctx);
  await new Promise((r) => setTimeout(r, 20)); // status load
} catch (e) { err = e; }
if (err) { console.log('MOUNT THREW:', err.stack.split('\n').slice(0, 6).join('\n')); panel.unmount?.(); process.exit(2); }

const titles = root.find((n) => n.tagName === 'SPAN').map((n) => n.text());
const want = ['Mesh status', 'Paired nodes', 'Execute across the mesh', 'Shiver config', 'What the host link can reach'];
let ok = true;
for (const t of want) if (!titles.some((x) => x.includes(t))) { console.log('FAIL: missing card', t); ok = false; }

// click "Fleet · Stop all"
const stopBtn = root.find((n) => n.tagName === 'BUTTON' && n.text().includes('Fleet · Stop all'))[0];
assert.ok(stopBtn, 'Fleet Stop button present');
stopBtn.click();
await new Promise((r) => setTimeout(r, 20));

console.log('cards rendered :', want.filter((t) => titles.some((x) => x.includes(t))).length, '/ 5');
console.log('meshExec ops   :', calls.meshExec);
if (!calls.meshExec.includes(CMD.STOP)) { console.log('FAIL: fleet Stop did not call meshExec(STOP)'); ok = false; }

panel.unmount();
console.log(ok ? '\nPASS — Shiver panel renders all cards and fleet-execute dispatches meshExec.' : '\nFAIL');
process.exit(ok ? 0 : 1);
