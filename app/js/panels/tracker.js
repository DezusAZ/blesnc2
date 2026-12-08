// Tag-Sweep — anti-stalking BLE tracker detection. Scans for AirTag / Find My,
// Tile, Samsung SmartTag, and Chipolo signatures, and — the part that matters —
// flags any tracker that PERSISTS as you move (a device separated from its owner
// travelling with you). The Nano is only the sensor; classification is web-side.
import * as ui from '../ui.js';
import { ICON } from '../icons.js';
import { classifyTracker, isFollowing, gridKey, CONF_RANK } from './tracker_lib.js';
import { startGeo, stopGeo, onGeo, currentFix } from '../geo.js';
import { playSound } from './findmy_sound.js';
import * as recorder from '../recorder.js';

const CONF_COLOR = { confirmed: 'bad', likely: 'warn', possible: 'neutral' };
let ctx = null, S = null;

// A tracker can be rung when the classifier says so (Apple/Find My, Google Find
// My network, DULT). Tile/Samsung/Chipolo/Pebblebee use mechanisms we don't drive.
const canRing = (r) => r.ringable === true;

function freshState() {
  return { running: false, audio: true, ac: null, hits: new Map(), fix: null, offGeo: null, content: null, listHost: null, drawPending: false, ringing: null, stats: { seen: 0 } };
}

export default {
  id: 'tracker',
  title: 'Tag-Sweep',
  icon: ICON.tag,
  subtitle: 'Detect AirTags / Tile / SmartTags following you — anti-stalking BLE sweep.',
  async mount(root, c) {
    ctx = c; S = freshState();
    const content = ui.el('div'); S.content = content; root.append(content);
    S.offGeo = onGeo((f) => { S.fix = f; }); startGeo();
    render();
  },
  unmount() { stopEngine(); try { S?.offGeo?.(); } catch {} stopGeo(); S = null; ctx = null; },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function idle(ms) { for (let l = ms; l > 0 && S && S.running; l -= 150) await sleep(Math.min(150, l)); }

async function startEngine() {
  if (!S || S.running) return;
  const myS = S; myS.running = true; ensureAudio(); render();
  ctx.log('info', 'tag-sweep start');
  try {
    while (myS.running && S === myS) {
      try { await ctx.device.bleScan({ durationMs: 5000 }, (d) => onDevice(d)); }
      catch (e) { ctx.log('err', `ble: ${e.message}`); await idle(800); }
      await idle(400);
    }
  } catch (e) { ctx?.log?.('err', `tag-sweep: ${e.message}`); }
  finally { try { await ctx?.device?.stopTask?.(); } catch {} myS.running = false; if (S === myS) render(); }
}
function stopEngine() { if (!S) return; S.running = false; try { ctx?.device?.stopTask?.(); } catch {} render(); }

// Ring a flagged Apple/Find My tracker so you can locate it by ear. Scanning and
// connecting share the radio, so stop the sweep first.
async function ringRow(rec) {
  if (!S || S.ringing) return;
  if (S.running) { stopEngine(); await sleep(350); }
  S.ringing = rec.mac; scheduleDraw();
  ctx.log('tx', `ring ${rec.mac}`);
  try {
    const res = await playSound(ctx.device, rec.mac, {
      addrType: rec.addrType || 0,
      onStage: ({ step, detail }) => ctx.log('evt', `ring ${step}${detail ? ': ' + detail : ''}`),
    });
    ctx.toast(`\u{1F514} ${res.protocol} sound triggered — follow the chirp`, 'success', 7000);
  } catch (e) {
    ctx.log('err', `ring: ${e.message}`);
    ctx.toast(`Couldn't ring it: ${e.message}`, 'error', 9000);
    try { await ctx.device.stopTask(); } catch {}
  } finally {
    if (S) { S.ringing = null; scheduleDraw(); }
  }
}

function onDevice(d) {
  if (!S || !S.running) return;
  S.stats.seen++;
  const verdict = classifyTracker(toObs(d));
  if (!verdict) return;
  const key = String(d.address).toLowerCase();
  const now = Date.now();
  const rec = S.hits.get(key) || { mac: key, first: now, count: 0, places: new Set() };
  const isNew = !S.hits.has(key);
  rec.count++; rec.last = now; rec.rssi = d.rssi;
  rec.addrType = (d.addr_type === 1 || d.addr_type === 3) ? 1 : 0; // AirTags use random addresses
  if (isNew || CONF_RANK[verdict.confidence] > CONF_RANK[rec.confidence || '']) { rec.brand = verdict.brand; rec.confidence = verdict.confidence; rec.why = verdict.why; rec.ringable = verdict.ringable; }
  const fix = S.fix || currentFix();
  if (fix) rec.places.add(gridKey(fix.lat, fix.lon));
  const wasFollowing = rec.following;
  rec.following = isFollowing(rec);
  S.hits.set(key, rec);
  if (rec.following && !wasFollowing) {
    ctx.toast(`⚠ ${rec.brand} may be following you`, 'error', 8000); alert(); ctx.log('evt', `tracker following: ${rec.mac}`);
    recorder.notify({ source: 'tracker', kind: 'tracker', severity: 'alert', title: `${rec.brand} following you`, detail: `${rec.count}× · ${rec.places ? rec.places.size : 0} place(s)`, id: rec.mac });
  }
  scheduleDraw();
}

// Pull whatever the BLE scan exposes: company id, name, opportunistic service
// UUIDs and raw manufacturer/advert bytes from any extra field the firmware adds.
function toObs(d) {
  const obs = { mac: d.address, company_id: d.company_id, name: d.name };
  const svc = [];
  for (const [k, val] of Object.entries(d)) {
    if (/uuid|service|svc/i.test(k)) {
      (Array.isArray(val) ? val : [val]).forEach((u) => { const n = uuid16(u); if (n != null) svc.push(n); });
    }
    if (/mfg|manufactur|adv|raw|payload|data/i.test(k) && (typeof val === 'string' || Array.isArray(val))) {
      const b = toBytes(val); if (b && b.length) obs.raw = b;
    }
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

function ensureAudio() { if (!S.audio) return; try { const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return; if (!S.ac) S.ac = new AC(); if (S.ac.state === 'suspended') S.ac.resume(); } catch {} }
function alert() { if (!S.audio || !S.ac) return; try { const t = S.ac.currentTime; for (let i = 0; i < 3; i++) { const o = S.ac.createOscillator(), g = S.ac.createGain(); o.type = 'square'; o.frequency.value = 700; o.connect(g); g.connect(S.ac.destination); g.gain.setValueAtTime(0.07, t + i * 0.2); g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.2 + 0.15); o.start(t + i * 0.2); o.stop(t + i * 0.2 + 0.16); } } catch {} }

// ============================================================ render =========
function render() {
  const host = ui.clear(S.content);
  const following = [...S.hits.values()].filter((r) => r.following).length;
  host.append(ui.el('div', {},
    ui.el('div.warn-note', { style: { marginBottom: '14px' } },
      'Passive BLE sweep — the Nano only listens. A single sighting isn\'t alarming (trackers are everywhere); the real signal is one that stays with you as you move. Precise AirTag ID needs raw advert bytes; where those aren\'t exposed, nameless Apple beacons are flagged as "possible".'),
    following ? ui.el('div', { style: { marginBottom: '14px', padding: '12px 14px', borderRadius: '10px', background: 'rgba(255,90,90,.10)', border: '1px solid rgba(255,90,90,.4)' } },
      ui.el('span.badge.badge-bad', {}, `${following} following you`), ui.el('span', { style: { marginLeft: '8px', fontWeight: '600' } }, 'A tracker has persisted as you moved')) : null,
    controlsCard(),
    ui.el('div', { style: { height: '16px' } }),
    listCard(),
  ));
}
function controlsCard() {
  const running = S.running;
  const master = ui.button(running ? 'Stop' : 'Start sweep', { variant: running ? 'danger' : 'primary', icon: running ? ICON.stop : ICON.play, onClick: () => (running ? stopEngine() : startEngine()) });
  const fix = S.fix || currentFix();
  return ui.card('Sweep', { icon: ICON.tag, sub: running ? 'scanning BLE' : 'idle', actions: master },
    ui.el('div.row', { style: { flexWrap: 'wrap', gap: '20px', alignItems: 'center' } },
      ui.toggle('Audio alert', S.audio, (v) => { S.audio = v; }),
      ui.el('div.muted', { style: { fontSize: '12px' } }, `${S.stats.seen} devices scanned`),
      ui.el('div.muted', { style: { fontSize: '12px' } }, fix ? 'GPS on — tracks movement across locations' : 'No GPS — using time+persistence only')),
  );
}
function listCard() {
  const host = ui.el('div#tracker-list'); S.listHost = host; drawList(host);
  const n = S.hits.size;
  return ui.card('Nearby trackers', { icon: ICON.tag, sub: `${n} flagged`, actions: [
    ui.button('Clear', { variant: 'ghost', size: 'sm', icon: ICON.trash, onClick: () => { S.hits.clear(); render(); } }),
  ] }, host);
}
function drawList(host) {
  const rows = [...S.hits.values()].sort((a, b) => (b.following - a.following) || (CONF_RANK[b.confidence] - CONF_RANK[a.confidence]) || (b.last - a.last));
  ui.clear(host).append(ui.table([
    { label: '', width: '90px', cell: (r) => r.following ? ui.badge('FOLLOWING', 'bad') : ui.badge(r.confidence, CONF_COLOR[r.confidence]) },
    { label: 'Tracker', cell: (r) => ui.el('div', {}, ui.el('div', { style: { fontSize: '13px', fontWeight: '600' } }, r.brand), ui.el('div.mono.muted', { style: { fontSize: '11px' } }, r.mac)) },
    { label: 'Persistence', cell: (r) => ui.el('span.muted', { style: { fontSize: '12px' } }, `${r.count}× · ${Math.round(((r.last - r.first) / 60000)) || 0} min${r.places && r.places.size ? ' · ' + r.places.size + ' place' + (r.places.size === 1 ? '' : 's') : ''}`) },
    { label: 'Sig', align: 'right', width: '54px', cell: (r) => ui.rssiMeter(r.rssi) },
    { label: '', align: 'right', width: '84px', cell: (r) => {
      if (!canRing(r)) return null;
      const b = ui.button(S.ringing === r.mac ? 'Ringing…' : 'Ring', { variant: 'ghost', size: 'sm', icon: ICON.bell, onClick: () => ringRow(r) });
      if (S.ringing) b.disabled = true;
      return b;
    } },
  ], rows, { empty: S.running ? 'Sweeping… walk around for the persistence signal.' : 'No trackers yet — press Start sweep.' }));
}
function scheduleDraw() {
  if (!S || S.drawPending) return; S.drawPending = true;
  requestAnimationFrame(() => { if (!S) return; S.drawPending = false; const h = document.querySelector('#tracker-list'); if (h) drawList(h); });
}
