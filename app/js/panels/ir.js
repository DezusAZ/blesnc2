// Infrared — TV-B-Gone blaster, IR receiver/learn, protocol/raw transmit, and a
// Flipper-.ir remote library. Talks to the Nano via ctx.device (IR methods).
//
// The capture-event shape, the protocol identifiers, and the .ir file format are
// ported straight from the Rust core: core/src/ir.rs (Protocol/IrCapture) and
// core/src/ir_file.rs (IrRemote parse/serialize + pack/unpack).
import * as ui from '../ui.js';
import { ICON } from '../icons.js';
import { PROTO_NAMES, ID_TO_NAME, parseIrText, writeIr, describeCapture, fitForNano } from '../ir_lib.js';

const LS_KEY = 'ishark.ir.remotes';


// module-level state so unmount() can tear everything down
const S = {
  device: null, ctx: null,
  offIr: null, rxRunning: false,
  captures: [], library: [],
  capHost: null, capBadge: null, rxStatus: null, startBtn: null, stopBtn: null,
  libHost: null,
};

export default {
  id: 'ir',
  title: 'Infrared',
  icon: ICON.ir,
  subtitle: 'Blast, learn, and replay IR — plus a Flipper .ir remote library.',

  async mount(root, ctx) {
    S.device = ctx.device; S.ctx = ctx;
    S.offIr = null; S.rxRunning = false; S.captures = [];
    S.library = loadLibrary();

    root.append(
      blastCard(ctx),
      ui.el('div.grid.cols-2', { style: { alignItems: 'start', marginTop: '16px' } },
        rxCard(ctx),
        txCard(ctx),
      ),
      ui.el('div', { style: { marginTop: '16px' } }, libraryCard(ctx)),
    );

    renderCaptures();
    renderLibrary();
    updateRxUi();
  },

  unmount() {
    if (S.rxRunning && S.device) { try { S.device.stopTask(); } catch {} }
    if (S.offIr) { try { S.offIr(); } catch {} S.offIr = null; }
    S.rxRunning = false;
    S.captures = [];
    S.capHost = S.capBadge = S.rxStatus = S.startBtn = S.stopBtn = S.libHost = null;
  },
};

// =============================== 1. BLAST ===============================
function blastCard(ctx) {
  const btn = ui.el('button.btn.btn-danger', {
    style: {
      width: '100%', padding: '22px', fontSize: '17px', fontWeight: '700',
      display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '12px',
      background: 'linear-gradient(90deg,#f43f5e,#f97316)', border: 'none', color: '#fff',
    },
    onClick: () => confirmBlast(ctx),
  }, ui.el('span.btn-ico', { html: ICON.power, style: { width: '22px', height: '22px' } }),
    ui.el('span', {}, 'BLAST — TV-B-Gone power-off sweep'));

  return ui.card('TV-B-Gone', { icon: ICON.bolt, sub: 'universal power-off' },
    ui.el('p.muted', { style: { marginTop: 0, fontSize: '13px' } },
      'Fires the full library of power codes to switch off nearly any TV in range.'),
    btn,
    ui.el('div.warn-note', { style: { marginTop: '12px', fontSize: '12px' } },
      'Authorized use only — blast IR only at displays you own or have permission to control.'));
}

function confirmBlast(ctx) {
  const m = ui.modal({
    title: 'Blast TV-B-Gone?',
    body: ui.el('div', {},
      ui.el('p', { style: { marginTop: 0 } }, 'This transmits the full power-off code sweep at every TV in line of sight. Only do this where you are authorized to.'),
    ),
    actions: [
      ui.button('Cancel', { variant: 'ghost', onClick: () => m.close() }),
      ui.button('Blast now', { variant: 'danger', icon: ICON.bolt, onClick: async () => {
        m.close();
        const t = ui.toast('Blasting…', 'info', 8000);
        try {
          const note = await S.device.irTvbgone();
          t.remove();
          ui.toast(note || 'TV-B-Gone sweep sent 📺💥', 'success', 4000);
          ctx.log('tx', `IR TV-B-Gone blast${note ? ` — ${note}` : ''}`);
        } catch (e) { t.remove(); ui.toast(`Blast failed: ${e.message}`, 'error'); ctx.log('err', `IR blast: ${e.message}`); }
      } }),
    ],
  });
}

// =========================== 2. RECEIVE / LEARN ===========================
function rxCard(ctx) {
  S.startBtn = ui.button('Start listening', { variant: 'primary', icon: ICON.play, onClick: () => startRx(ctx) });
  S.stopBtn = ui.button('Stop', { variant: 'ghost', icon: ICON.stop, onClick: () => stopRx(ctx) });
  S.rxStatus = ui.el('span.badge.badge-neutral', {}, 'Idle');
  S.capBadge = ui.el('span.badge.badge-info', {}, '0');
  S.capHost = ui.el('div', { style: { marginTop: '12px', display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '360px', overflowY: 'auto' } });

  const clearBtn = ui.button('', { variant: 'ghost', size: 'sm', icon: ICON.trash, title: 'Clear captures', onClick: () => { S.captures = []; renderCaptures(); } });

  return ui.card('Receiver / Learn', {
    icon: ICON.target,
    actions: [S.startBtn, S.stopBtn, clearBtn],
  },
    ui.el('div.row', { style: { gap: '8px', alignItems: 'center' } },
      S.rxStatus, ui.el('span.muted', { style: { fontSize: '12px' } }, 'Captures:'), S.capBadge,
      ui.el('span.muted', { style: { fontSize: '12px', marginLeft: 'auto' } }, 'Point a remote at the Nano and press a key.')),
    S.capHost);
}

async function startRx(ctx) {
  if (S.rxRunning) return;
  try {
    const note = await S.device.irRxStart();
    S.rxRunning = true;
    S.offIr = S.device.onIr((json) => onCapture(json, ctx));
    updateRxUi();
    ctx.log('info', `IR receiver started${note ? ` — ${note}` : ''}`);
    if (note) ui.toast(note, 'info');
  } catch (e) { ui.toast(`Start failed: ${e.message}`, 'error'); ctx.log('err', `IR rx: ${e.message}`); }
}

async function stopRx(ctx) {
  if (!S.rxRunning) return;
  try { await S.device.stopTask(); } catch {}
  if (S.offIr) { try { S.offIr(); } catch {} S.offIr = null; }
  S.rxRunning = false;
  updateRxUi();
  ctx.log('info', 'IR receiver stopped');
}

function onCapture(json, ctx) {
  const cap = parseCaptureEvent(json);
  if (!cap) return; // decoder noise / unmapped-without-timings → skip (per ir.rs)
  cap.ts = Date.now();
  S.captures.unshift(cap);
  if (S.captures.length > 200) S.captures.pop();
  ctx.log('evt', `IR RX ${describeCapture(cap)}`);
  renderCaptures();
}

function updateRxUi() {
  if (!S.rxStatus) return;
  S.rxStatus.className = `badge badge-${S.rxRunning ? 'good' : 'neutral'}`;
  S.rxStatus.textContent = S.rxRunning ? 'Listening…' : 'Idle';
  if (S.startBtn) S.startBtn.disabled = S.rxRunning;
  if (S.stopBtn) S.stopBtn.disabled = !S.rxRunning;
}

function renderCaptures() {
  if (!S.capHost) return;
  if (S.capBadge) S.capBadge.textContent = String(S.captures.length);
  ui.clear(S.capHost);
  if (!S.captures.length) {
    S.capHost.append(ui.el('div.muted', { style: { padding: '18px', textAlign: 'center', fontSize: '13px' } },
      S.rxRunning ? 'Waiting for IR…' : 'No captures yet — start listening.'));
    return;
  }
  for (const cap of S.captures) S.capHost.append(captureRow(cap));
}

function captureRow(cap) {
  const meta = cap.kind === 'code'
    ? ui.el('div', {},
        ui.el('span.badge.badge-info', {}, cap.protocol),
        ui.el('span.mono', { style: { marginLeft: '8px' } }, `0x${cap.data}`),
        ui.el('span.muted', { style: { marginLeft: '8px', fontSize: '12px' } }, `${cap.bits} bits`))
    : ui.el('div', {},
        ui.el('span.badge.badge-neutral', {}, 'RAW'),
        ui.el('span.mono', { style: { marginLeft: '8px' } }, `${cap.khz} kHz`),
        ui.el('span.muted', { style: { marginLeft: '8px', fontSize: '12px' } }, `${cap.timings.length} edges`));

  const right = ui.el('div.row.gap-sm', { style: { marginLeft: 'auto' } },
    ui.button('', { variant: 'ghost', size: 'sm', icon: ICON.send, title: 'Transmit', onClick: () => txCapture(cap) }),
    ui.button('', { variant: 'ghost', size: 'sm', icon: ICON.download, title: 'Save to library', onClick: () => saveCaptureDialog(cap) }));

  const body = ui.el('div', { style: { flex: '1', minWidth: '0' } }, meta,
    cap.kind === 'raw' ? ui.el('div', { style: { marginTop: '6px' } }, timingsWave(cap.timings)) : null);

  return ui.el('div.row', {
    style: { alignItems: 'center', gap: '10px', padding: '10px 12px', background: 'var(--bg)', border: '1px solid var(--edge)', borderRadius: '10px' },
  }, body, right);
}

// compact IR waveform sparkline (marks high, spaces low)
function timingsWave(timings, w = 240, h = 26) {
  const cap = timings.slice(0, 90);
  const total = cap.reduce((a, b) => a + b, 0) || 1;
  const pad = 3, top = pad, bot = h - pad, usable = w - pad * 2;
  let x = pad, high = true;
  let d = `M ${x.toFixed(1)} ${bot}`;
  d += ` L ${x.toFixed(1)} ${top}`; // first mark rises
  for (const t of cap) {
    x += (t / total) * usable;
    d += ` L ${x.toFixed(1)} ${high ? top : bot}`;
    high = !high;
    d += ` L ${x.toFixed(1)} ${high ? top : bot}`;
  }
  const svg = `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" preserveAspectRatio="none" style="display:block">`
    + `<path d="${d}" fill="none" stroke="var(--accent)" stroke-width="1.4" stroke-linejoin="miter"/></svg>`;
  return ui.el('div', { html: svg, style: { border: '1px solid var(--edge)', borderRadius: '6px', padding: '2px 4px', background: 'var(--panel,transparent)' } });
}

// =============================== 3. TRANSMIT ===============================
function txCard(ctx) {
  const mode = ui.select([{ value: 'proto', label: 'Protocol code' }, { value: 'raw', label: 'Raw carrier' }]);

  const proto = ui.select(PROTO_NAMES.map((n) => ({ value: n, label: n })));
  const data = ui.input({ placeholder: '20DF10EF', value: '' });
  const bits = ui.input({ type: 'number', value: '32', min: '0', max: '64' });
  const repeats = ui.input({ type: 'number', value: '0', min: '0', max: '20' });

  const khz = ui.input({ type: 'number', value: '38', min: '30', max: '60' });
  const timings = ui.input({ placeholder: '9000, 4500, 560, 560, 560, 1690', value: '' });

  const protoFields = ui.el('div', {},
    ui.el('div.grid.cols-2', { style: { gap: '10px' } },
      ui.field('Protocol', proto),
      ui.field('Bits', bits, '0 = protocol default')),
    ui.field('Data (hex)', data, 'Big-endian hex, e.g. 20DF10EF'),
    ui.field('Repeats', repeats, '0 = protocol minimum'));

  const rawFields = ui.el('div', { style: { display: 'none' } },
    ui.field('Carrier (kHz)', khz),
    ui.field('Timings (µs)', timings, 'Comma/space separated mark/space durations'));

  mode.addEventListener('change', () => {
    const raw = mode.value === 'raw';
    protoFields.style.display = raw ? 'none' : 'block';
    rawFields.style.display = raw ? 'block' : 'none';
  });

  const sendBtn = ui.button('Send', { variant: 'primary', icon: ICON.send, onClick: async () => {
    try {
      if (mode.value === 'raw') {
        const tim = (timings.value || '').split(/[\s,]+/).filter(Boolean).map((x) => parseInt(x, 10));
        if (!tim.length || tim.some((n) => !Number.isFinite(n) || n < 0 || n > 65535)) return ui.toast('Enter valid timings (0–65535 µs)', 'warn');
        const cap = { kind: 'raw', khz: clampInt(khz.value, 38, 1, 1000), timings: tim };
        await txCapture(cap);
      } else {
        const dv = (data.value || '').trim();
        if (!/^(0x)?[0-9a-fA-F]+$/.test(dv)) return ui.toast('Enter hex data', 'warn');
        const cap = { kind: 'code', protocol: proto.value, data: normHex(dv), bits: clampInt(bits.value, 32, 0, 64) };
        await txCapture(cap, clampInt(repeats.value, 0, 0, 100));
      }
    } catch (e) { ui.toast(e.message, 'error'); }
  } });

  return ui.card('Transmit', { icon: ICON.broadcast, actions: sendBtn },
    ui.field('Mode', mode),
    protoFields, rawFields);
}

// shared transmit for a normalized capture
async function txCapture(cap, repeats = 0) {
  const { ctx } = S;
  try {
    const fit = fitForNano(cap, repeats);
    if (!fit.ok) throw new Error(`signal ${fit.reason}`);
    cap = fit.cap; // a long raw that's just frame + repeats goes out as its first frame
    let note;
    if (cap.kind === 'code') {
      note = await S.device.irTx({ protocol: cap.protocol, data: cap.data, bits: cap.bits }, repeats);
      ctx.log('tx', `IR TX ${cap.protocol} 0x${cap.data} (${cap.bits} bits)${repeats ? ` ×${repeats}` : ''}`);
    } else {
      note = await S.device.irRawTx({ khz: cap.khz, timings: cap.timings });
      ctx.log('tx', `IR TX raw ${cap.khz}kHz ${cap.timings.length} timings`);
    }
    ui.toast(note || `Sent ${describeCapture(cap)}`, 'success', 2200);
    return note;
  } catch (e) { ui.toast(`TX failed: ${e.message}`, 'error'); ctx.log('err', `IR tx: ${e.message}`); throw e; }
}

// =============================== 4. LIBRARY ===============================
function libraryCard(ctx) {
  S.libHost = ui.el('div', { style: { display: 'flex', flexDirection: 'column', gap: '14px' } });
  return ui.card('Remote library', {
    icon: ICON.files, sub: '.ir remotes',
    actions: [
      ui.button('New remote', { variant: 'default', size: 'sm', icon: ICON.chip, onClick: () => newRemoteDialog() }),
      ui.button('Import .ir', { variant: 'ghost', size: 'sm', icon: ICON.upload, onClick: () => importDialog(ctx) }),
      ui.button('Browse IR DB', { variant: 'ghost', size: 'sm', icon: ICON.remote, title: 'Search 8,900+ community remotes', onClick: () => { location.hash = '#irdb'; } }),
    ],
  }, S.libHost);
}

function renderLibrary() {
  if (!S.libHost) return;
  ui.clear(S.libHost);
  if (!S.library.length) {
    S.libHost.append(ui.empty(ICON.files, 'No remotes yet', 'Create one, import a .ir file, or save a learned capture.'));
    return;
  }
  for (const remote of S.library) S.libHost.append(remoteCard(remote));
}

function remoteCard(remote) {
  const btns = ui.el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '10px' } });
  if (!remote.buttons.length) {
    btns.append(ui.el('span.muted', { style: { fontSize: '13px' } }, 'No buttons — learn one and save it here, or add manually.'));
  }
  remote.buttons.forEach((b, i) => btns.append(remoteButton(remote, b, i)));

  const head = ui.el('div.row', { style: { alignItems: 'center', gap: '10px' } },
    ui.el('div', {}, ui.el('b', {}, remote.name),
      ui.el('span.muted', { style: { marginLeft: '8px', fontSize: '12px' } }, `${remote.buttons.length} button${remote.buttons.length === 1 ? '' : 's'}`)),
    ui.el('div.row.gap-sm', { style: { marginLeft: 'auto' } },
      ui.button('', { variant: 'ghost', size: 'sm', icon: ICON.send, title: 'Add button manually', onClick: () => addButtonDialog(remote) }),
      ui.button('', { variant: 'ghost', size: 'sm', icon: ICON.download, title: 'Export .ir', onClick: () => exportRemote(remote) }),
      ui.button('', { variant: 'ghost', size: 'sm', icon: ICON.trash, title: 'Delete remote', onClick: () => deleteRemote(remote) })));

  return ui.el('div', { style: { padding: '14px', background: 'var(--bg)', border: '1px solid var(--edge)', borderRadius: '12px' } }, head, btns);
}

function remoteButton(remote, b, i) {
  const label = ui.el('button.btn.btn-default', {
    style: { padding: '9px 14px' },
    title: describeCapture(b.capture),
    onClick: () => txCapture(b.capture),
  }, ui.el('span.btn-ico', { html: ICON.broadcast, style: { width: '15px', height: '15px' } }), ui.el('span', {}, b.name));

  const del = ui.el('button.btn.btn-ghost.btn-sm', {
    title: 'Remove button', style: { padding: '4px' },
    onClick: (e) => { e.stopPropagation(); remote.buttons.splice(i, 1); saveLibrary(); renderLibrary(); },
  }, ui.el('span.btn-ico', { html: ICON.x, style: { width: '13px', height: '13px' } }));

  return ui.el('div.row', { style: { alignItems: 'stretch', gap: '2px' } }, label, del);
}

// ---- library dialogs ----
function newRemoteDialog() {
  const name = ui.input({ placeholder: 'e.g. Living room TV', value: '' });
  const m = ui.modal({
    title: 'New remote',
    body: ui.field('Remote name', name),
    actions: [ui.button('Cancel', { variant: 'ghost', onClick: () => m.close() }),
      ui.button('Create', { variant: 'primary', onClick: () => {
        const n = name.value.trim(); if (!n) return ui.toast('Enter a name', 'warn');
        S.library.push(newRemote(n)); saveLibrary(); renderLibrary(); m.close();
      } })],
  });
}

function saveCaptureDialog(cap) {
  const remoteSel = ui.select([{ value: '__new', label: '➕ New remote…' }, ...S.library.map((r) => ({ value: r.id, label: r.name }))]);
  const newName = ui.input({ placeholder: 'Remote name', value: S.library.length ? '' : 'My Remote' });
  const btnName = ui.input({ value: defaultButtonName(cap) });
  const newField = ui.field('New remote name', newName);
  if (S.library.length) newField.style.display = 'none';
  remoteSel.addEventListener('change', () => { newField.style.display = remoteSel.value === '__new' ? 'block' : 'none'; });
  if (!S.library.length) remoteSel.value = '__new';

  const m = ui.modal({
    title: 'Save capture to library',
    body: ui.el('div', {},
      ui.el('div.row', { style: { gap: '8px', marginBottom: '8px' } }, ui.badge(describeCapture(cap), cap.kind === 'code' ? 'info' : 'neutral')),
      ui.field('Remote', remoteSel), newField, ui.field('Button name', btnName)),
    actions: [ui.button('Cancel', { variant: 'ghost', onClick: () => m.close() }),
      ui.button('Save', { variant: 'primary', onClick: () => {
        let remote;
        if (remoteSel.value === '__new') {
          const n = newName.value.trim() || 'My Remote';
          remote = newRemote(n); S.library.push(remote);
        } else remote = S.library.find((r) => r.id === remoteSel.value);
        if (!remote) return ui.toast('Pick a remote', 'warn');
        remote.buttons.push({ name: btnName.value.trim() || 'Button', capture: stripTs(cap) });
        saveLibrary(); renderLibrary(); m.close(); ui.toast('Saved to library', 'success');
      } })],
  });
}

function addButtonDialog(remote) {
  const name = ui.input({ value: 'Button' });
  const proto = ui.select(PROTO_NAMES.map((n) => ({ value: n, label: n })));
  const data = ui.input({ placeholder: '20DF10EF' });
  const bits = ui.input({ type: 'number', value: '32', min: '0', max: '64' });
  const m = ui.modal({
    title: `Add button to ${remote.name}`,
    body: ui.el('div', {},
      ui.field('Button name', name),
      ui.el('div.grid.cols-2', { style: { gap: '10px' } }, ui.field('Protocol', proto), ui.field('Bits', bits)),
      ui.field('Data (hex)', data)),
    actions: [ui.button('Cancel', { variant: 'ghost', onClick: () => m.close() }),
      ui.button('Add', { variant: 'primary', onClick: () => {
        const dv = (data.value || '').trim();
        if (!/^(0x)?[0-9a-fA-F]+$/.test(dv)) return ui.toast('Enter hex data', 'warn');
        remote.buttons.push({ name: name.value.trim() || 'Button', capture: { kind: 'code', protocol: proto.value, data: normHex(dv), bits: clampInt(bits.value, 32, 0, 64) } });
        saveLibrary(); renderLibrary(); m.close();
      } })],
  });
}

function deleteRemote(remote) {
  const m = ui.modal({
    title: 'Delete remote',
    body: ui.el('p', {}, 'Delete ', ui.el('b', {}, remote.name), ' and its ', String(remote.buttons.length), ' button(s)?'),
    actions: [ui.button('Cancel', { variant: 'ghost', onClick: () => m.close() }),
      ui.button('Delete', { variant: 'danger', onClick: () => {
        S.library = S.library.filter((r) => r.id !== remote.id); saveLibrary(); renderLibrary(); m.close();
      } })],
  });
}

function importDialog(ctx) {
  const file = ui.el('input', { type: 'file', accept: '.ir,text/plain' });
  const m = ui.modal({
    title: 'Import .ir remote',
    body: ui.el('div', {},
      ui.el('p.muted', { style: { marginTop: 0, fontSize: '13px' } }, 'Load a Flipper-format .ir file. Parsed and raw buttons are both supported.'),
      ui.field('.ir file', file)),
    actions: [ui.button('Cancel', { variant: 'ghost', onClick: () => m.close() }),
      ui.button('Import', { variant: 'primary', onClick: async () => {
        const f = file.files[0]; if (!f) return ui.toast('Pick a file', 'warn');
        try {
          const text = await f.text();
          const parsed = parseIrText(text);
          const remote = {
            id: uid(), name: f.name.replace(/\.ir$/i, '') || 'Imported',
            filetype: parsed.filetype, version: parsed.version, buttons: parsed.buttons,
          };
          S.library.push(remote); saveLibrary(); renderLibrary(); m.close();
          ui.toast(`Imported ${remote.buttons.length} button(s)`, 'success');
          ctx.log('info', `IR imported ${remote.name} (${remote.buttons.length} buttons)`);
        } catch (e) { ui.toast(`Import failed: ${e.message}`, 'error'); ctx.log('err', `IR import: ${e.message}`); }
      } })],
  });
}

function exportRemote(remote) {
  try {
    const text = writeIr(remote);
    ui.download(`${remote.name.replace(/[^\w.-]+/g, '_')}.ir`, text, 'text/plain');
    ui.toast('Exported .ir', 'success');
  } catch (e) { ui.toast(`Export failed: ${e.message}`, 'error'); }
}

// =========================== library persistence ===========================
function loadLibrary() {
  try { const v = JSON.parse(localStorage.getItem(LS_KEY)); return Array.isArray(v) ? v : []; } catch { return []; }
}
function saveLibrary() {
  try { localStorage.setItem(LS_KEY, JSON.stringify(S.library)); } catch (e) { ui.toast('Could not save library', 'error'); }
}
function newRemote(name) { return { id: uid(), name, filetype: 'IR signals file', version: 1, buttons: [] }; }
function uid() { return (crypto.randomUUID && crypto.randomUUID()) || `r${Date.now()}${Math.random().toString(16).slice(2, 8)}`; }
function stripTs(cap) { const { ts, ...rest } = cap; return rest; }

// =============================== helpers ===============================
function defaultButtonName(cap) {
  return cap.kind === 'code' ? `${cap.protocol}_${cap.data}` : `raw_${cap.khz}k`;
}
function normHex(s) { return String(s).trim().replace(/^0[xX]/, '').replace(/[^0-9a-fA-F]/g, '').toUpperCase() || '0'; }
function clampInt(v, dflt, lo, hi) { let n = parseInt(v, 10); if (!Number.isFinite(n)) n = dflt; return Math.max(lo, Math.min(hi, n)); }

// ==================== capture-event parser (port of ir.rs) ====================
// EVT_IR JSON body: { protocol:<u8 id>, name?, data:<hex str>, bits:<u16>, khz?:<u16>, timings?:[u16] }
function parseCaptureEvent(v) {
  const protoId = Number(v.protocol) || 0;
  const name = ID_TO_NAME.get(protoId);
  if (name) {
    let data;
    try { data = parseU64(v.data != null ? v.data : '0'); } catch { return null; }
    const bits = Number(v.bits) || 0;
    // zero data / zero bits / all-ones are decoder noise (ir.rs)
    if (data === 0n || bits === 0 || data === 0xFFFFFFFFFFFFFFFFn) return null;
    return { kind: 'code', protocol: name, data: data.toString(16).toUpperCase(), bits };
  }
  const timings = parseEventTimings(v);
  if (!timings.length) return null; // device-known but unmapped, no raw payload → skip
  const khz = v.khz != null ? Number(v.khz) : 38;
  return { kind: 'raw', khz, timings };
}
function parseEventTimings(v) {
  if (!Array.isArray(v.timings)) return [];
  const out = [];
  for (const t of v.timings) { const n = Number(t); if (!Number.isFinite(n) || n < 0 || n > 65535) throw new Error('IR timing out of range'); out.push(n); }
  return out;
}
function parseU64(s) {
  let h = String(s).trim().replace(/^["']|["']$/g, '').trim().replace(/^0[xX]/, '');
  if (h === '') throw new Error('empty hex');
  if (!/^[0-9a-fA-F]+$/.test(h)) throw new Error(`bad hex u64 '${s}'`);
  return BigInt('0x' + h);
}
