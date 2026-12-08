// Tiny dependency-free DOM + component kit shared by every panel, so the whole
// app reads as one system. No framework, no build step.

/** Hyperscript-ish element builder. el('div.card#id', {attr}, ...children) */
export function el(spec, attrs, ...children) {
  let tag = 'div', id = null;
  const classes = [];
  spec.replace(/([.#]?[^.#]+)/g, (m) => {
    if (m[0] === '.') classes.push(m.slice(1));
    else if (m[0] === '#') id = m.slice(1);
    else tag = m;
    return '';
  });
  const node = document.createElement(tag);
  if (id) node.id = id;
  if (classes.length) node.className = classes.join(' ');
  if (attrs && (attrs.nodeType || typeof attrs === 'string' || Array.isArray(attrs))) {
    children.unshift(attrs); attrs = null;
  }
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'html') node.innerHTML = v;
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k in node && k !== 'list') { try { node[k] = v; } catch { node.setAttribute(k, v); } }
    else node.setAttribute(k, v);
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    node.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return node;
}

export const clear = (node) => { while (node.firstChild) node.removeChild(node.firstChild); return node; };

export function card(title, { icon, actions, sub } = {}, ...body) {
  const head = (title || actions) ? el('div.card-head', {},
    el('div.card-title', {}, icon ? el('span.card-ico', { html: icon }) : null, title ? el('span', {}, title) : null,
      sub ? el('span.card-sub', {}, sub) : null),
    actions ? el('div.card-actions', {}, ...[].concat(actions)) : null,
  ) : null;
  return el('section.card', {}, head, el('div.card-body', {}, ...body));
}

export function button(label, opts = {}) {
  const { variant = 'default', icon, onClick, title, disabled, size } = opts;
  return el('button.btn', {
    class: `btn btn-${variant}${size ? ' btn-' + size : ''}`, title, disabled: !!disabled,
    onClick: onClick,
  }, icon ? el('span.btn-ico', { html: icon }) : null, label ? el('span', {}, label) : null);
}

export function badge(text, kind = 'neutral') { return el(`span.badge.badge-${kind}`, {}, text); }

export function field(label, control, hint) {
  return el('label.field', {}, el('span.field-label', {}, label), control, hint ? el('span.field-hint', {}, hint) : null);
}
export function input(attrs = {}) { return el('input.input', attrs); }
export function select(options, attrs = {}) {
  const s = el('select.input', attrs);
  for (const o of options) {
    const opt = typeof o === 'object' ? o : { value: o, label: o };
    s.append(el('option', { value: opt.value, selected: !!opt.selected }, opt.label));
  }
  return s;
}
export function toggle(label, checked, onChange) {
  const cb = el('input', { type: 'checkbox', checked: !!checked, onChange: (e) => onChange?.(e.target.checked) });
  return el('label.switch', {}, cb, el('span.switch-track', {}, el('span.switch-thumb')), el('span.switch-label', {}, label));
}

export function table(columns, rows, { onRow, empty = 'Nothing here yet.', rowKey } = {}) {
  const t = el('table.tbl', {});
  t.append(el('thead', {}, el('tr', {}, ...columns.map((c) => el('th', { style: c.width ? { width: c.width } : null, class: c.align ? `al-${c.align}` : '' }, c.label)))));
  const tb = el('tbody');
  if (!rows.length) tb.append(el('tr', {}, el('td.tbl-empty', { colspan: columns.length }, empty)));
  for (const r of rows) {
    const tr = el('tr', onRow ? { onClick: () => onRow(r), class: 'clickable' } : {});
    if (rowKey) tr.dataset.key = rowKey(r);
    for (const c of columns) {
      const v = typeof c.cell === 'function' ? c.cell(r) : r[c.key];
      tr.append(el('td', { class: c.align ? `al-${c.align}` : '' }, v?.nodeType ? v : (v == null ? '' : String(v))));
    }
    tb.append(tr);
  }
  t.append(tb);
  return el('div.tbl-wrap', {}, t);
}

export function kv(pairs) {
  return el('dl.kv', {}, ...pairs.flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, v?.nodeType ? v : String(v ?? '—'))]));
}

export function stat(label, value, { sub, kind } = {}) {
  return el(`div.stat${kind ? '.stat-' + kind : ''}`, {}, el('div.stat-val', {}, value), el('div.stat-label', {}, label), sub ? el('div.stat-sub', {}, sub) : null);
}

/** Signal-strength bars from an RSSI dBm value. */
export function rssiMeter(rssi) {
  const level = rssi == null ? 0 : rssi >= -55 ? 4 : rssi >= -67 ? 3 : rssi >= -78 ? 2 : rssi >= -88 ? 1 : 0;
  const bars = [1, 2, 3, 4].map((n) => el(`i.rssi-bar${n <= level ? '.on' : ''}`, { style: { height: `${n * 3 + 2}px` } }));
  return el(`span.rssi.rssi-l${level}`, { title: rssi == null ? 'unknown' : `${rssi} dBm` }, ...bars);
}

export function hexdump(bytes) {
  if (!bytes || !bytes.length) return el('pre.hexdump', {}, '(empty)');
  const lines = [];
  for (let i = 0; i < bytes.length; i += 16) {
    const slice = bytes.subarray(i, i + 16);
    const hex = [...slice].map((b) => b.toString(16).padStart(2, '0')).join(' ');
    const asc = [...slice].map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join('');
    lines.push(`${i.toString(16).padStart(4, '0')}  ${hex.padEnd(47)}  ${asc}`);
  }
  return el('pre.hexdump', {}, lines.join('\n'));
}

let toastHost;
export function toast(msg, kind = 'info', ms = 3200) {
  if (!toastHost) { toastHost = el('div.toast-host'); document.body.append(toastHost); }
  const t = el(`div.toast.toast-${kind}`, {}, msg);
  toastHost.append(t);
  requestAnimationFrame(() => t.classList.add('in'));
  setTimeout(() => { t.classList.remove('in'); setTimeout(() => t.remove(), 250); }, ms);
  return t;
}

export function modal({ title, body, actions, onClose, width } = {}) {
  const back = el('div.modal-back', { onClick: (e) => { if (e.target === back) close(); } });
  const box = el('div.modal', { style: width ? { maxWidth: width } : null });
  box.append(el('div.modal-head', {}, el('span', {}, title || ''), el('button.modal-x', { onClick: () => close(), html: '&times;' })));
  const bodyEl = el('div.modal-body', {}, body);
  box.append(bodyEl);
  if (actions) box.append(el('div.modal-foot', {}, ...[].concat(actions)));
  back.append(box);
  document.body.append(back);
  requestAnimationFrame(() => back.classList.add('in'));
  function close() { back.classList.remove('in'); setTimeout(() => back.remove(), 200); onClose?.(); }
  return { close, body: bodyEl, box };
}

export function copy(text) {
  navigator.clipboard?.writeText(text).then(() => toast('Copied', 'success', 1200)).catch(() => toast('Copy failed', 'error'));
}

export function download(filename, data, mime = 'application/octet-stream') {
  const blob = data instanceof Blob ? data : new Blob([data], { type: mime });
  const a = el('a', { href: URL.createObjectURL(blob), download: filename });
  document.body.append(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

export function spinner(label) { return el('div.spin-wrap', {}, el('div.spinner'), label ? el('span', {}, label) : null); }

export function empty(icon, title, hint) {
  return el('div.empty', {}, el('div.empty-ico', { html: icon }), el('div.empty-title', {}, title), hint ? el('div.empty-hint', {}, hint) : null);
}

export const fmtBytes = (n) => {
  if (n == null) return '—';
  const u = ['B', 'KB', 'MB', 'GB']; let i = 0; let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i ? 1 : 0)} ${u[i]}`;
};
export const fmtDuration = (ms) => {
  if (ms == null) return '—';
  let s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400); s %= 86400;
  const h = Math.floor(s / 3600); s %= 3600;
  const m = Math.floor(s / 60); s %= 60;
  return [d ? d + 'd' : null, h ? h + 'h' : null, m ? m + 'm' : null, `${s}s`].filter(Boolean).join(' ');
};
