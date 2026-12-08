// Runtime smoke test for the ui.js component kit using a minimal DOM shim.
// node --check only parses; this actually executes el()/card()/table()/… so a
// broken builder is caught here instead of on first browser load.
// Run: node test/ui_smoke.test.mjs
import assert from 'node:assert';

// ---- tiny DOM shim ----
class Node {
  constructor(tag) {
    this.nodeType = tag === '#text' ? 3 : 1;
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.childNodes = this.children;
    this.style = {};
    this.dataset = {};
    this.attributes = {};
    this._id = '';
    this.className = '';
    this._listeners = {};
    const self = this;
    this.classList = {
      add: (c) => { if (!self.className.split(' ').includes(c)) self.className = (self.className + ' ' + c).trim(); },
      remove: (c) => { self.className = self.className.split(' ').filter((x) => x && x !== c).join(' '); },
      toggle: (c, on) => { on ? self.classList.add(c) : self.classList.remove(c); },
      contains: (c) => self.className.split(' ').includes(c),
    };
  }
  remove() {}
  set id(v) { this._id = v; } get id() { return this._id; }
  get firstChild() { return this.children[0] || null; }
  append(...kids) { for (const k of kids) this.children.push(k); }
  appendChild(k) { this.children.push(k); return k; }
  removeChild(k) { const i = this.children.indexOf(k); if (i >= 0) this.children.splice(i, 1); return k; }
  addEventListener(t, fn) { (this._listeners[t] ||= []).push(fn); }
  setAttribute(k, v) { this.attributes[k] = v; }
  getAttribute(k) { return this.attributes[k]; }
  setPointerCapture() {}
  click() {}
  querySelector() { return null; }
  querySelectorAll() { return []; }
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

const ui = await import('../app/js/ui.js');

let pass = 0, fail = 0;
const test = (n, fn) => { try { fn(); console.log(`  ok   ${n}`); pass++; } catch (e) { console.log(`  FAIL ${n}\n       ${e.stack || e.message}`); fail++; } };

test('el builds tag/class/id and children', () => {
  const n = ui.el('section.card.big#hero', {}, ui.el('span', {}, 'hi'), 'text');
  assert.strictEqual(n.tagName, 'SECTION');
  assert.strictEqual(n.className, 'card big');
  assert.strictEqual(n.id, 'hero');
  assert.strictEqual(n.children.length, 2);
  assert.strictEqual(n.children[1].nodeType, 3);
});
test('el binds events + style object + attrs', () => {
  let clicked = false;
  const n = ui.el('button', { onClick: () => (clicked = true), style: { color: 'red' }, title: 'x' });
  n._listeners.click[0]();
  assert.ok(clicked);
  assert.strictEqual(n.style.color, 'red');
});
test('card / button / badge', () => {
  const c = ui.card('Title', { icon: '<svg/>', actions: ui.button('Go', { variant: 'primary' }) }, ui.el('p', {}, 'body'));
  assert.strictEqual(c.tagName, 'SECTION');
  const b = ui.button('Hi', { icon: '<svg/>', onClick: () => {} });
  assert.strictEqual(b.tagName, 'BUTTON');
  assert.strictEqual(ui.badge('n', 'good').className, 'badge badge-good');
});
test('field / input / select / toggle', () => {
  ui.field('L', ui.input({ value: '1' }), 'hint');
  const s = ui.select([{ value: 'a', label: 'A', selected: true }, 'b']);
  assert.strictEqual(s.children.length, 2);
  ui.toggle('on', true, () => {});
});
test('table renders header + rows + empty', () => {
  const cols = [{ label: 'Name', key: 'n' }, { label: 'V', cell: (r) => ui.el('span', {}, r.v), align: 'right' }];
  const t = ui.table(cols, [{ n: 'a', v: 1 }, { n: 'b', v: 2 }], { onRow: () => {} });
  assert.strictEqual(t.tagName, 'DIV');
  const empty = ui.table(cols, []);
  assert.ok(empty);
});
test('kv / stat / rssiMeter / hexdump / empty / spinner', () => {
  ui.kv([['A', '1'], ['B', ui.el('span', {}, 'x')]]);
  ui.stat('Uptime', '3s', { kind: 'accent', sub: 'live' });
  for (const r of [null, -30, -60, -75, -85, -95]) assert.ok(ui.rssiMeter(r));
  ui.hexdump(Uint8Array.from([0, 65, 66, 255]));
  ui.hexdump(new Uint8Array(0));
  ui.empty('<svg/>', 'None', 'hint');
  ui.spinner('loading');
});
test('fmtBytes / fmtDuration', () => {
  assert.strictEqual(ui.fmtBytes(1536), '1.5 KB');
  assert.strictEqual(ui.fmtBytes(500), '500 B');
  assert.ok(/\d+s/.test(ui.fmtDuration(3661000)));
  assert.strictEqual(ui.fmtBytes(null), '—');
});
test('clear empties a node', () => {
  const n = ui.el('div', {}, ui.el('span'), ui.el('span'));
  ui.clear(n);
  assert.strictEqual(n.children.length, 0);
});
test('toast + download do not throw with shims', () => {
  ui.toast('hello', 'success', 10);
  ui.download('f.bin', Uint8Array.from([1, 2, 3]));
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
