// Tag Chirp — make a nearby AirTag / Find My / DULT tracker play its locate sound,
// so you can physically find a tracker that is following you. Pairs with Tag-Sweep
// (which DETECTS a stalking tracker); this one makes the flagged tag audible.
// Authorized counter-surveillance use only — the Nano connects as a BLE central
// and writes the standard "play sound" control-point opcode.
import * as ui from '../ui.js';
import { ICON } from '../icons.js';
import { classifyTracker } from './tracker_lib.js';
import { playSound } from './findmy_sound.js';

const CONF_COLOR = { confirmed: 'bad', likely: 'warn', possible: 'neutral' };
let ctx = null, S = null;

function freshState() {
  return { scanning: false, ringing: null, showAll: false, devices: new Map(), content: null, status: null, manual: '', manualType: 0 };
}

export default {
  id: 'chirp',
  title: 'Tag Chirp',
  icon: ICON.bell,
  subtitle: 'Make a nearby AirTag / Find My tracker play its locate sound — so you can find a tag that is following you.',
  async mount(root, c) {
    ctx = c; S = freshState();
    const content = ui.el('div'); S.content = content; root.append(content);
    render();
  },
  unmount() { try { ctx?.device?.stopTask?.(); } catch {} S = null; ctx = null; },
};

// ---------------------------------------------------------------- scanning ---
async function scan() {
  if (!S || S.scanning || S.ringing) return;
  S.scanning = true; setStatus(null); render();
  ctx.log('info', 'chirp scan');
  try {
    await ctx.device.bleScan({ durationMs: 6000 }, (d) => onDevice(d));
  } catch (e) {
    ctx.log('err', `ble: ${e.message}`); ctx.toast(e.message, 'error');
  } finally {
    try { await ctx.device.stopTask(); } catch {}
    if (S) { S.scanning = false; render(); }
  }
}

function onDevice(d) {
  if (!S) return;
  const key = String(d.address).toLowerCase();
  const verdict = classifyTracker(toObs(d));
  const rec = S.devices.get(key) || { mac: key };
  rec.rssi = d.rssi;
  if (d.name) rec.name = d.name;
  // AirTags advertise with a random address — the firmware tells us which.
  rec.addrType = (d.addr_type === 1 || d.addr_type === 3) ? 1 : 0;
  if (verdict) { rec.brand = verdict.brand; rec.model = verdict.model; rec.confidence = verdict.confidence; rec.ringable = verdict.ringable; rec.tracker = true; }
  S.devices.set(key, rec);
  scheduleDraw();
}

// Best-effort pull of company id / name / service uuids / raw advert bytes from
// whatever fields the firmware attaches to a scan hit (mirrors Tag-Sweep).
function toObs(d) {
  const obs = { mac: d.address, company_id: d.company_id, name: d.name };
  const svc = [];
  for (const [k, val] of Object.entries(d)) {
    if (/uuid|service|svc/i.test(k)) (Array.isArray(val) ? val : [val]).forEach((u) => { const n = uuid16(u); if (n != null) svc.push(n); });
    if (/mfg|manufactur|adv|raw|payload|data/i.test(k) && (typeof val === 'string' || Array.isArray(val))) { const b = toBytes(val); if (b && b.length) obs.raw = b; }
  }
  if (svc.length) obs.svcUuids = svc;
  return obs;
}
function uuid16(u) {
  if (typeof u === 'number') return u & 0xffff;
  if (typeof u !== 'string') return null;
  const s = u.toLowerCase().replace(/[^0-9a-f]/g, '');
  if (s.length === 4) return parseInt(s, 16);
  if (s.length === 32 && s.startsWith('0000') && s.endsWith('00805f9b34fb')) return parseInt(s.slice(4, 8), 16);
  return null;
}
function toBytes(v) {
  if (Array.isArray(v) && v.every((x) => Number.isInteger(x) && x >= 0 && x < 256)) return Uint8Array.from(v);
  if (typeof v === 'string' && /^[0-9a-fA-F]{4,}$/.test(v) && v.length % 2 === 0) { const n = v.length >> 1, o = new Uint8Array(n); for (let i = 0; i < n; i++) o[i] = parseInt(v.substr(i * 2, 2), 16); return o; }
  return null;
}

// ------------------------------------------------------------------- ring ----
async function ring(rec) {
  if (!S || S.ringing || S.scanning) return;
  const mac = rec.mac;
  S.ringing = mac; setStatus('connecting', mac); render();
  ctx.log('tx', `chirp ring ${mac} (addr_type=${rec.addrType || 0})`);
  try {
    const res = await playSound(ctx.device, mac, {
      addrType: rec.addrType || 0,
      onStage: ({ step, detail }) => { setStatus(step, detail); ctx.log('evt', `chirp ${step}${detail ? ': ' + detail : ''}`); },
    });
    ctx.toast(`🔔 ${res.protocol} sound triggered — listen for the chirp and follow it`, 'success', 7000);
    setStatus('done', res.protocol);
  } catch (e) {
    ctx.log('err', `chirp: ${e.message}`);
    ctx.toast(`Couldn't ring it: ${e.message}`, 'error', 9000);
    setStatus('failed', e.message);
    try { await ctx.device.stopTask(); } catch {}
  } finally {
    if (S) { S.ringing = null; render(); }
  }
}

function ringManual() {
  const mac = (S.manual || '').trim();
  if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(mac)) return ctx.toast('Enter a MAC like AA:BB:CC:DD:EE:FF', 'warn');
  ring({ mac: mac.toLowerCase(), addrType: Number(S.manualType) || 0 });
}

function setStatus(step, detail) { if (S) S.status = step ? { step, detail, t: Date.now() } : null; }

// ----------------------------------------------------------------- render ----
function render() {
  const host = ui.clear(S.content);
  host.append(ui.el('div', {},
    ui.el('div.warn-note', { style: { marginBottom: '14px' } },
      'Rings a tracker that is ', ui.el('b', {}, 'separated from its owner'), ' so you can locate it by ear — the counter-stalking case. A tag sitting next to its owner’s phone hides its sound service and can’t be rung. Authorized use only; connecting is active, not passive.'),
    controlsCard(),
    ui.el('div', { style: { height: '16px' } }),
    listCard(),
    ui.el('div', { style: { height: '16px' } }),
    manualCard(),
  ));
}

function controlsCard() {
  const scanning = S.scanning, busy = scanning || !!S.ringing;
  const btn = ui.button(scanning ? 'Scanning…' : 'Scan for trackers', {
    variant: 'primary', icon: scanning ? ICON.refresh : ICON.search,
    onClick: () => scan(),
  });
  if (busy) btn.disabled = true;
  return ui.card('Find a tracker', { icon: ICON.bell, sub: scanning ? 'listening 6s…' : (S.ringing ? 'ringing…' : 'idle'), actions: btn },
    ui.el('div.row', { style: { flexWrap: 'wrap', gap: '16px', alignItems: 'center' } },
      ui.toggle('Show all BLE devices', S.showAll, (v) => { S.showAll = v; render(); }),
      ui.el('div.muted', { style: { fontSize: '12px' } }, `${S.devices.size} device${S.devices.size === 1 ? '' : 's'} seen`)),
    statusLine(),
  );
}

function statusLine() {
  if (!S.status) return null;
  const { step, detail } = S.status;
  const label = {
    connecting: 'Connecting to the tracker…',
    enumerating: 'Reading its services…',
    selected: `Sound protocol: ${detail}`,
    playing: `Playing sound (${detail})…`,
    stopping: 'Sending stop…',
    done: `Done — ${detail || 'sound triggered'}`,
    failed: `Failed — ${detail || ''}`,
  }[step] || step;
  const bad = step === 'failed';
  return ui.el('div', { style: { marginTop: '12px', padding: '10px 12px', borderRadius: '9px', fontSize: '13px', background: bad ? 'rgba(255,90,90,.10)' : 'rgba(34,211,238,.08)', border: `1px solid ${bad ? 'rgba(255,90,90,.4)' : 'var(--edge)'}` } },
    (S.ringing && !bad && step !== 'done') ? ui.el('span', { style: { marginRight: '8px' } }, ui.spinner('')) : null,
    ui.el('span', {}, label));
}

function candidates() {
  const all = [...S.devices.values()];
  const list = S.showAll ? all : all.filter((r) => r.tracker);
  return list.sort((a, b) => (Number(!!b.tracker) - Number(!!a.tracker)) || ((b.rssi ?? -999) - (a.rssi ?? -999)));
}

function listCard() {
  const rows = candidates();
  const host = ui.el('div#chirp-list');
  drawList(host, rows);
  return ui.card('Candidates', { icon: ICON.tag, sub: `${rows.length} shown`, actions: [
    ui.button('Clear', { variant: 'ghost', size: 'sm', icon: ICON.trash, onClick: () => { S.devices.clear(); render(); } }),
  ] }, host);
}

function drawList(host, rows) {
  ui.clear(host).append(ui.table([
    { label: '', width: '86px', cell: (r) => r.tracker ? ui.badge(r.confidence || 'tracker', CONF_COLOR[r.confidence] || 'warn') : ui.badge('BLE', 'neutral') },
    { label: 'Device', cell: (r) => ui.el('div', {}, ui.el('div', { style: { fontSize: '13px', fontWeight: '600' } }, r.model || r.brand || r.name || 'Unknown device'), ui.el('div.mono.muted', { style: { fontSize: '11px' } }, r.mac)) },
    { label: 'Sig', align: 'right', width: '54px', cell: (r) => ui.rssiMeter(r.rssi) },
    { label: '', align: 'right', width: '96px', cell: (r) => {
      if (r.tracker && r.ringable === false) return ui.el('span.muted', { style: { fontSize: '11px' } }, 'detect-only');
      const b = ui.button('Ring', { variant: 'primary', size: 'sm', icon: ICON.bell, onClick: () => ring(r) });
      if (S.ringing || S.scanning) b.disabled = true;
      return b;
    } },
  ], rows, { empty: S.scanning ? 'Scanning…' : (S.showAll ? 'No devices yet — press Scan.' : 'No trackers yet — press Scan (or enable “Show all BLE”).') }));
}

function manualCard() {
  const addr = ui.input({ placeholder: 'AA:BB:CC:DD:EE:FF', value: S.manual, style: { fontFamily: 'var(--mono, monospace)' } });
  addr.addEventListener('input', () => { S.manual = addr.value; });
  const type = ui.select([
    { value: 0, label: 'Public', selected: Number(S.manualType) === 0 },
    { value: 1, label: 'Random (AirTag)', selected: Number(S.manualType) === 1 },
  ]);
  type.addEventListener('change', () => { S.manualType = Number(type.value); });
  const go = ui.button('Ring', { variant: 'default', size: 'sm', icon: ICON.bell, onClick: () => ringManual() });
  if (S.ringing || S.scanning) go.disabled = true;
  return ui.card('Ring a known address', { icon: ICON.target, sub: 'if you already have the MAC' },
    ui.el('div.row', { style: { gap: '10px', alignItems: 'flex-end', flexWrap: 'wrap' } },
      ui.el('div', { style: { flex: '1', minWidth: '200px' } }, ui.field('Tracker address', addr)),
      ui.el('div', { style: { minWidth: '150px' } }, ui.field('Address type', type)),
      go));
}

function scheduleDraw() {
  if (!S || S.drawPending) return; S.drawPending = true;
  requestAnimationFrame(() => { if (!S) return; S.drawPending = false; const h = document.querySelector('#chirp-list'); if (h) drawList(h, candidates()); });
}
