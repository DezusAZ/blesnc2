// IR Remote DB — search the community Flipper-IRDB (8,900+ remotes, CC0) and fire
// any button straight through the connected Nano. The database is mirrored on the
// site (irdb/index.json + irdb/f/<id>.ir, built by irdb/update.sh) so search is
// instant and works without GitHub. Each remote is parsed with the same lenient
// parser + one-frame size check the index builder used: buttons the Nano can't
// transmit (unsupported protocol, raw signal too long for its 512-byte link) stay
// visible but disabled, with the reason, instead of failing silently.
import * as ui from '../ui.js';
import { ICON } from '../icons.js';
import { parseIrText, fitForNano, describeCapture } from '../ir_lib.js';
import { decodeIndex, search, categoryCounts, isPowerName, UPSTREAM } from './irdb_lib.js';

const INDEX_URL = 'irdb/index.json';
const fileUrl = (id) => `irdb/f/${id}.ir`;
const LIB_KEY = 'ishark.ir.remotes'; // the Infrared panel's remote library
const PAGE = 60;
const LIVE_SITE = 'https://dzaz.tech/blesnc2/';

let cache = null; // { rows, meta } — survives remounts so the index loads once per visit
let S = null;

function freshState(ctx) {
  return {
    ctx, device: ctx.device,
    rows: null, meta: null, loadError: null,
    query: '', category: '', source: 'all', limit: PAGE, results: [], hidden: 0, showUnsendable: false,
    sel: null, // { row, text, buttons, error, loading }
    busy: false, status: null,
    root: null, listHost: null, remoteHost: null, countEl: null, catSel: null, searchInput: null, debounce: null,
  };
}

export default {
  id: 'irdb',
  title: 'IR Remote DB',
  icon: ICON.remote,
  subtitle: 'Search 8,900+ community remotes (Flipper-IRDB) and fire any button through your Nano.',
  async mount(root, ctx) {
    S = freshState(ctx); S.root = root;
    root.append(ui.el('div', {}, ui.spinner('Loading the IR database…')));
    await loadIndex();
    if (!S) return; // unmounted while loading
    ui.clear(root);
    if (S.loadError) { root.append(unavailableCard()); return; }
    root.append(layout());
    runSearch();
  },
  unmount() { if (S) clearTimeout(S.debounce); S = null; },
};

// ------------------------------------------------------------------ data ----
async function loadIndex() {
  if (cache) { S.rows = cache.rows; S.meta = cache.meta; return; }
  try {
    const res = await fetch(INDEX_URL, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    const rows = decodeIndex(json);
    cache = { rows, meta: { source: json.source, stats: json.stats, built: json.built } };
    if (S) { S.rows = rows; S.meta = cache.meta; }
  } catch (e) {
    if (S) S.loadError = e.message;
    S?.ctx.log('err', `irdb index: ${e.message}`);
  }
}

async function openRemote(row) {
  const my = { row, loading: true };
  S.sel = my; S.status = null; drawRemote(); drawResults();
  try {
    const res = await fetch(fileUrl(row.id));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    const parsed = parseIrText(text, { lenient: true });
    my.text = text;
    my.filetype = parsed.filetype; my.version = parsed.version;
    my.buttons = parsed.buttons.map((b) => ({ ...b, fit: b.capture ? fitForNano(b.capture) : { ok: false, reason: b.error } }));
  } catch (e) { my.error = e.message; }
  my.loading = false;
  if (S && S.sel === my) {
    drawRemote();
    if (typeof window !== 'undefined' && window.innerWidth < 760) S.remoteHost?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  }
}

// ------------------------------------------------------------------ send ----
async function sendButton(b, el) {
  if (!S || S.busy || !b.fit.ok) return;
  S.busy = true; if (el) el.disabled = true;
  const cap = b.fit.cap; // may be the lossless first-frame trim of a long raw
  try {
    const note = cap.kind === 'code'
      ? await S.device.irTx({ protocol: cap.protocol, data: cap.data, bits: cap.bits }, 0)
      : await S.device.irRawTx({ khz: cap.khz, timings: cap.timings });
    S.ctx.log('tx', `IRDB ${S.sel?.row.title} · ${b.name}: ${describeCapture(cap)}`);
    setStatus('ok', `Sent “${b.name}” — ${describeCapture(cap)}${note ? ` · ${note}` : ''}`);
  } catch (e) {
    S?.ctx.log('err', `IRDB tx ${b.name}: ${e.message}`);
    setStatus('err', `“${b.name}” failed: ${e.message}`);
    ui.toast(`IR send failed: ${e.message}`, 'error');
  } finally {
    if (S) S.busy = false;
    if (el) el.disabled = false;
  }
}

function setStatus(kind, text) {
  if (!S) return;
  S.status = { kind, text };
  const el = document.querySelector('#irdb-status');
  if (el) { ui.clear(el).append(statusLine()); }
}

// -------------------------------------------------------------- library ----
function saveToLibrary() {
  const sel = S.sel; if (!sel || !sel.buttons) return;
  let lib = [];
  try { const v = JSON.parse(localStorage.getItem(LIB_KEY)); if (Array.isArray(v)) lib = v; } catch {}
  const tag = `irdb:${sel.row.id}`;
  if (lib.some((r) => r.source === tag)) return ui.toast('Already in your remote library', 'info');
  const buttons = sel.buttons.filter((b) => b.capture).map((b) => ({ name: b.name, capture: b.capture }));
  lib.push({
    id: (globalThis.crypto?.randomUUID?.()) || `r${Date.now()}${Math.random().toString(16).slice(2, 8)}`,
    name: sel.row.title, filetype: sel.filetype || 'IR signals file', version: sel.version || 1, buttons, source: tag,
  });
  try { localStorage.setItem(LIB_KEY, JSON.stringify(lib)); ui.toast('Saved to Infrared → Remote library', 'success'); drawRemote(); }
  catch { ui.toast('Could not save (browser storage full or blocked)', 'error'); }
}
function inLibrary(id) {
  try { const v = JSON.parse(localStorage.getItem(LIB_KEY)); return Array.isArray(v) && v.some((r) => r.source === `irdb:${id}`); } catch { return false; }
}
function downloadIr() {
  const sel = S.sel; if (!sel?.text) return;
  const name = sel.row.path.split('/').pop() || `${sel.row.id}.ir`;
  ui.download(name, sel.text, 'text/plain');
}
const sourceUrl = (row) => `${UPSTREAM.url}/blob/${S.meta?.source?.commit || 'main'}/${row.path.split('/').map(encodeURIComponent).join('/')}`;

// --------------------------------------------------------------- search ----
function runSearch() {
  const opts = { category: S.category, source: S.source };
  const all = search(S.rows, S.query, opts);
  // remotes with zero sendable buttons are noise for a Nano user — tucked away by default
  S.results = S.showUnsendable ? all : all.filter((r) => r.sendable > 0);
  S.hidden = all.length - S.results.length;
  drawResults();
}
function setCategory(name) {
  S.category = name; S.limit = PAGE;
  if (S.catSel) S.catSel.value = name;
  runSearch();
}

// --------------------------------------------------------------- render ----
function layout() {
  const n = S.rows.length.toLocaleString();
  S.searchInput = ui.input({ type: 'search', placeholder: `Search ${n} remotes — brand, model or device (e.g. “samsung tv”, “dyson fan”)`, autocomplete: 'off', spellcheck: false });
  S.searchInput.addEventListener('input', () => {
    clearTimeout(S.debounce);
    S.debounce = setTimeout(() => { if (!S) return; S.query = S.searchInput.value; S.limit = PAGE; runSearch(); }, 120);
  });
  S.searchInput.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    clearTimeout(S.debounce); S.query = S.searchInput.value; S.limit = PAGE; runSearch();
    if (S.results[0]) openRemote(S.results[0]);
  });

  const cats = categoryCounts(S.rows);
  S.catSel = ui.select([{ value: '', label: 'All categories' }, ...cats.map((c) => ({ value: c.name, label: `${c.name} (${c.count.toLocaleString()})` }))]);
  S.catSel.addEventListener('change', () => setCategory(S.catSel.value));
  const srcSel = ui.select([
    { value: 'all', label: 'All sources' },
    { value: 'curated', label: 'Hand-curated only' },
    { value: 'converted', label: 'Converted only' },
  ]);
  srcSel.addEventListener('change', () => { S.source = srcSel.value; S.limit = PAGE; runSearch(); });

  S.countEl = ui.el('span.card-sub', {}, '');
  S.listHost = ui.el('div#irdb-results');
  const searchCard = ui.card('Find a remote', { icon: ICON.search },
    S.searchInput,
    ui.el('div.row', { style: { gap: '10px', flexWrap: 'wrap', marginTop: '10px' } },
      ui.el('div', { style: { flex: '1', minWidth: '170px' } }, S.catSel),
      ui.el('div', { style: { minWidth: '150px' } }, srcSel)),
    ui.el('div.muted', { style: { fontSize: '12px', margin: '10px 0 6px' } }, S.countEl),
    S.listHost);

  S.remoteHost = ui.el('div#irdb-remote.irdb-remote');
  drawRemote();
  return ui.el('div', {},
    ui.el('div.grid.cols-2', { style: { alignItems: 'start' } }, searchCard, S.remoteHost),
    creditLine());
}

function drawResults() {
  if (!S?.listHost) return;
  const total = S.results.length;
  const browsing = !S.query.trim() && !S.category;
  S.countEl.textContent = browsing
    ? `${S.rows.length.toLocaleString()} remotes · pick a category or search`
    : `${total.toLocaleString()} match${total === 1 ? '' : 'es'}`;
  const host = ui.clear(S.listHost);
  if (browsing) { host.append(categoryBrowser()); return; }
  const shown = S.results.slice(0, S.limit);
  host.append(ui.table([
    { label: 'Remote', cell: (r) => ui.el('div', {},
      ui.el('div', { style: { fontSize: '13px', fontWeight: S.sel?.row.id === r.id ? '750' : '600', color: S.sel?.row.id === r.id ? 'var(--accent)' : null } }, r.title),
      ui.el('div.muted', { style: { fontSize: '11px', marginTop: '2px' } }, r.category, r.converted ? ' · converted' : '')) },
    { label: 'Buttons', width: '78px', align: 'right', cell: (r) => sendableBadge(r.sendable, r.buttons) },
  ], shown, { onRow: (r) => openRemote(r), rowKey: (r) => r.id, empty: S.hidden ? 'Matches found, but none have buttons the Nano can send — see below.' : 'No remotes match — try fewer words, or “All categories / All sources”.' }));
  if (total > shown.length) {
    host.append(ui.el('div', { style: { textAlign: 'center', marginTop: '10px' } },
      ui.button(`Show more (${(total - shown.length).toLocaleString()} left)`, { variant: 'ghost', size: 'sm', onClick: () => { S.limit += PAGE; drawResults(); } })));
  }
  if (S.hidden || S.showUnsendable) {
    const n = S.hidden;
    host.append(ui.el('div.muted', { style: { fontSize: '12px', textAlign: 'center', marginTop: '10px' } },
      S.showUnsendable ? 'Showing remotes the Nano can’t send. ' : `${n.toLocaleString()} more remote${n === 1 ? '' : 's'} with no buttons the Nano can send (long A/C-style signals). `,
      ui.el('a', { href: '#irdb', onClick: (e) => { e.preventDefault(); S.showUnsendable = !S.showUnsendable; S.limit = PAGE; runSearch(); } }, S.showUnsendable ? 'Hide them' : 'Show them')));
  }
}

function sendableBadge(ok, total) {
  const kind = !total ? 'neutral' : ok === total ? 'good' : ok === 0 ? 'bad' : 'warn';
  return ui.el(`span.badge.badge-${kind}`, { title: `${ok} of ${total} buttons can be sent by the Nano` }, `${ok}/${total}`);
}

function categoryBrowser() {
  const cats = categoryCounts(S.rows);
  const curated = cats.filter((c) => !c.converted);
  const convertedTotal = cats.filter((c) => c.converted).reduce((a, c) => a + c.count, 0);
  return ui.el('div', {},
    ui.el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px' } },
      ...curated.map((c) => ui.button(`${c.name} · ${c.count}`, { variant: 'ghost', size: 'sm', onClick: () => setCategory(c.name) }))),
    convertedTotal ? ui.el('div.muted', { style: { fontSize: '12px', marginTop: '12px' } },
      `Plus ${convertedTotal.toLocaleString()} remotes machine-converted from older libraries (CSV / Pronto / IR Plus) — searches include them, ranked after hand-curated files.`) : null);
}

function drawRemote() {
  if (!S?.remoteHost) return;
  const host = ui.clear(S.remoteHost);
  const sel = S.sel;
  if (!sel) {
    host.append(ui.card('Remote', { icon: ICON.remote }, ui.empty(ICON.ir, 'Pick a remote', 'Search on the left, then tap any button to fire it through your Nano. Point the Nano’s IR LED at the device.')));
    return;
  }
  const row = sel.row;
  if (sel.loading) { host.append(ui.card(row.title, { icon: ICON.ir, sub: row.category }, ui.spinner('Loading remote…'))); return; }
  if (sel.error) { host.append(ui.card(row.title, { icon: ICON.ir, sub: row.category }, ui.el('div.warn-note', { style: { marginTop: 0 } }, `Couldn’t load this remote: ${sel.error}`))); return; }

  const ok = sel.buttons.filter((b) => b.fit.ok).length;
  const saved = inLibrary(row.id);
  const grid = ui.el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '8px' } });
  sel.buttons.forEach((b) => {
    const el = ui.button(b.name, {
      variant: b.fit.ok && isPowerName(b.name) ? 'primary' : 'default',
      icon: ICON.broadcast,
      disabled: !b.fit.ok,
      title: b.fit.ok ? describeCapture(b.fit.cap) + (b.fit.trimmed ? ` · sends 1 frame (${b.fit.trimmed} repeat${b.fit.trimmed === 1 ? '' : 's'} dropped)` : '') : `Can’t send: ${b.fit.reason}`,
      onClick: () => sendButton(b, el),
    });
    grid.append(el);
  });

  const reasons = summarizeReasons(sel.buttons);
  host.append(ui.card(row.title, {
    icon: ICON.ir,
    sub: `${row.category}${row.converted ? ' · converted' : ''}`,
    actions: [
      ui.button(saved ? 'Saved' : 'Save', { variant: 'ghost', size: 'sm', icon: saved ? ICON.check : ICON.files, disabled: saved, title: 'Save to the Infrared panel’s remote library', onClick: () => saveToLibrary() }),
      ui.button('', { variant: 'ghost', size: 'sm', icon: ICON.download, title: 'Download .ir', onClick: () => downloadIr() }),
      ui.el('a.btn.btn-ghost.btn-sm', { href: sourceUrl(row), target: '_blank', rel: 'noopener', title: 'View on GitHub (Flipper-IRDB)' }, ui.el('span.btn-ico', { html: ICON.link })),
    ],
  },
  ui.el('div.row', { style: { gap: '8px', alignItems: 'center', marginBottom: '12px', flexWrap: 'wrap' } },
    sendableBadge(ok, sel.buttons.length),
    ui.el('span.muted', { style: { fontSize: '12px' } }, `${ok} of ${sel.buttons.length} button${sel.buttons.length === 1 ? '' : 's'} sendable · tap to fire`)),
  sel.buttons.length ? grid : ui.el('div.muted', {}, 'This file has no buttons.'),
  reasons ? ui.el('div.muted', { style: { fontSize: '11.5px', marginTop: '12px' } }, reasons) : null,
  ui.el('div#irdb-status', { style: { marginTop: '12px', minHeight: '18px' } }, statusLine()),
  ui.el('div.mono.muted', { style: { fontSize: '10.5px', marginTop: '8px', wordBreak: 'break-all' } }, row.path)));
}

function summarizeReasons(buttons) {
  const bad = buttons.filter((b) => !b.fit.ok);
  if (!bad.length) return '';
  const tooLong = bad.filter((b) => /too long/.test(b.fit.reason)).length;
  const proto = bad.filter((b) => /unsupported IR protocol/.test(b.fit.reason || ''));
  const other = bad.length - tooLong - proto.length;
  const parts = [];
  if (tooLong) parts.push(`${tooLong} raw signal${tooLong === 1 ? ' is' : 's are'} too long for the Nano’s 512-byte link (common for A/C remotes)`);
  if (proto.length) parts.push(`${proto.length} use${proto.length === 1 ? 's' : ''} ${[...new Set(proto.map((b) => b.fit.reason.match(/'([^']+)'/)?.[1]).filter(Boolean))].join('/')}, which the Nano can’t send`);
  if (other) parts.push(`${other} ${other === 1 ? 'is' : 'are'} malformed in the source file`);
  return `Greyed out: ${parts.join('; ')}.`;
}

function statusLine() {
  if (!S?.status) return ui.el('span');
  return ui.el('span', { style: { fontSize: '12.5px', color: S.status.kind === 'ok' ? 'var(--good, #34d399)' : 'var(--bad, #f87171)' } }, S.status.text);
}

function creditLine() {
  const src = S.meta?.source || {};
  return ui.el('div.muted', { style: { fontSize: '11.5px', marginTop: '14px' } },
    'Remotes from ', ui.el('a', { href: UPSTREAM.url, target: '_blank', rel: 'noopener' }, 'Flipper-IRDB'),
    ` (Lucaslhm and contributors, ${UPSTREAM.license} public domain)`,
    src.commit ? ` · snapshot ${src.commit}${src.date ? ` from ${src.date}` : ''}` : '',
    ' · Only aim IR at devices you own or are allowed to control.');
}

function unavailableCard() {
  const onLive = typeof location !== 'undefined' && /(^|\.)dzaz\.tech$/i.test(location.hostname);
  return ui.card('IR Remote DB', { icon: ICON.remote },
    ui.empty(ICON.search, 'The IR database isn’t available here',
      onLive ? `Couldn’t load the remote index (${S.loadError}). Try reloading the page.`
        : 'This copy of BLESNc2 doesn’t host the 80 MB remote database.'),
    onLive ? null : ui.el('div', { style: { textAlign: 'center', marginTop: '6px' } },
      ui.el('a.btn.btn-primary', { href: LIVE_SITE + '#irdb', target: '_blank', rel: 'noopener' }, 'Open it on dzaz.tech')));
}
