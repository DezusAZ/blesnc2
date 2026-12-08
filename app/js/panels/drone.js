// Sky-Watch — passive drone detection via OpenDroneID / ASTM F3411 Remote ID.
// Compliant drones broadcast a "digital license plate" (ID, live position,
// altitude, and the OPERATOR's position). We listen for it on Wi-Fi beacons
// (the sure path — raw 802.11 frames from monitor mode) and opportunistically on
// BLE, decode it, and plot each drone + its pilot on a radar relative to your
// browser GPS. Receiving this broadcast is by design public — the same thing the
// official OpenDroneID phone apps do.
import * as ui from '../ui.js';
import { ICON } from '../icons.js';
import { parseMac, fmtMac, parseFrame, mgmtSubtype, FILTER_PRESETS } from './wifi_lib.js';
import { decodeAny, foldMessages, odidFromBeaconBody, odidFromBleServiceData, locateOdid, UA_TYPE, MSG_LEN } from './drone_lib.js';
import { startGeo, stopGeo, onGeo, currentFix, distanceBearing, fmtDist, validCoord, toGeoJSON } from '../geo.js';
import * as recorder from '../recorder.js';

const CHANNELS = [1, 6, 11]; // 2.4 GHz; ch 6 is the common Remote ID beacon channel
let ctx = null, S = null;

function freshState() {
  return {
    running: false, useBle: true, audio: true, ac: null,
    dwellMs: 2200, drones: new Map(), off: null, offGeo: null, fix: null,
    stats: { beacons: 0 }, content: null, listHost: null, radar: null, rctx: null, drawPending: false,
  };
}

export default {
  id: 'drone',
  title: 'Sky-Watch',
  icon: ICON.drone,
  subtitle: 'Passively detect Remote ID drones and map each drone + its operator.',
  async mount(root, c) {
    ctx = c; S = freshState();
    const content = ui.el('div'); S.content = content; root.append(content);
    S.offGeo = onGeo((f) => { S.fix = f; scheduleDraw(); });
    startGeo();
    render();
  },
  unmount() { stopEngine(); try { S?.offGeo?.(); } catch {} stopGeo(); S = null; ctx = null; },
};

// ============================================================ engine =========
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function idle(ms) { for (let l = ms; l > 0 && S && S.running; l -= 150) await sleep(Math.min(150, l)); }

async function startEngine() {
  if (!S || S.running) return;
  const myS = S; myS.running = true; ensureAudio(); render();
  ctx.log('info', 'sky-watch start');
  try {
    while (myS.running && S === myS) {
      if (myS.useBle) { await blePass(); if (!(myS.running && S === myS)) break; }
      await monitorHop();
    }
  } catch (e) { ctx?.log?.('err', `sky-watch: ${e.message}`); }
  finally { try { await ctx?.device?.stopTask?.(); } catch {} myS.running = false; if (S === myS) render(); }
}
function stopEngine() {
  if (!S) return;
  S.running = false; try { S.off?.(); } catch {} S.off = null;
  try { ctx?.device?.stopTask?.(); } catch {} render();
}

async function monitorHop() {
  for (const ch of CHANNELS) {
    if (!S.running) break;
    const off = ctx.device.onWifiFrame((p) => onFrame(p, ch)); S.off = off;
    try { await ctx.device.wifiMonitorStart(ch, FILTER_PRESETS.beacons()); await idle(S.dwellMs); }
    catch (e) { ctx.log('err', `monitor ch${ch}: ${e.message}`); }
    finally { off(); S.off = null; try { await ctx.device.stopTask(); } catch {} }
  }
}

function onFrame(payload, ch) {
  if (!S || !S.running || payload.length < 7) return;
  const fr = parseFrame(payload.subarray(6));
  if (!fr || fr.ftype !== 0 || fr.subtype !== mgmtSubtype.BEACON) return;
  S.stats.beacons++;
  const odid = odidFromBeaconBody(fr.body);
  if (!odid) return;
  const msgs = decodeAny(odid, 0);
  if (msgs.length) record(fmtMac(fr.addr2), msgs, { rssi: payload[0] << 24 >> 24, channel: ch, via: 'Wi-Fi' });
}

// Best-effort BLE: some firmware exposes raw adv bytes in the device object; if a
// value carries an ODID payload (very specific signature), decode it.
async function blePass() {
  try {
    await ctx.device.bleScan({ durationMs: 3000 }, (d) => {
      const odid = odidFromBleDevice(d);
      if (odid) { const msgs = decodeAny(odid, 0); if (msgs.length) record(d.address, msgs, { rssi: d.rssi, via: 'BLE' }); }
    });
  } catch (e) { ctx.log('err', `ble: ${e.message}`); }
}
function odidFromBleDevice(d) {
  for (const v of Object.values(d)) {
    let bytes = null;
    if (typeof v === 'string' && /^[0-9a-fA-F]{8,}$/.test(v)) bytes = hexToBytes(v);
    else if (Array.isArray(v) && v.every((x) => Number.isInteger(x) && x >= 0 && x < 256)) bytes = Uint8Array.from(v);
    if (bytes) { const o = locateOdid(bytes) || odidFromBleServiceData(bytes); if (o && o.length >= MSG_LEN) return o; }
  }
  return null;
}
function hexToBytes(h) { const n = h.length >> 1, o = new Uint8Array(n); for (let i = 0; i < n; i++) o[i] = parseInt(h.substr(i * 2, 2), 16); return o; }

function record(mac, msgs, meta) {
  const key = String(mac).toLowerCase();
  const now = Date.now();
  const cur = S.drones.get(key) || { mac: key, first: now, count: 0 };
  const isNew = !S.drones.has(key);
  foldMessages(msgs, cur);
  cur.count++; cur.last = now; cur.rssi = meta.rssi ?? cur.rssi; cur.channel = meta.channel ?? cur.channel; cur.via = meta.via;
  S.drones.set(key, cur);
  if (isNew) {
    ctx.toast(`Drone detected: ${cur.id || cur.mac}`, 'warn', 6000); alert(); ctx.log('evt', `drone ${cur.id || cur.mac}`);
    recorder.notify({ source: 'drone', kind: 'drone', severity: 'warn', title: `Drone ${cur.id || cur.mac}`, detail: cur.altGeo != null ? `${Math.round(cur.altGeo)}m alt` : '', id: cur.mac, ...(validCoord(cur.lat, cur.lon) ? { lat: cur.lat, lon: cur.lon } : {}) });
  }
  scheduleDraw();
}

function ensureAudio() { if (!S.audio) return; try { const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return; if (!S.ac) S.ac = new AC(); if (S.ac.state === 'suspended') S.ac.resume(); } catch {} }
function alert() {
  if (!S.audio || !S.ac) return;
  try { const t = S.ac.currentTime; for (let i = 0; i < 2; i++) { const o = S.ac.createOscillator(), g = S.ac.createGain(); o.type = 'sine'; o.frequency.value = 1100 - i * 300; o.connect(g); g.connect(S.ac.destination); g.gain.setValueAtTime(0.08, t + i * 0.16); g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.16 + 0.14); o.start(t + i * 0.16); o.stop(t + i * 0.16 + 0.15); } } catch {}
}

// ============================================================ render =========
function render() {
  const host = ui.clear(S.content);
  const n = S.drones.size;
  host.append(ui.el('div', {},
    ui.el('div.warn-note', { style: { marginBottom: '14px' } },
      'Passive reception of the public Remote ID broadcast (like the OpenDroneID apps) — the Nano never transmits here. Coverage: Wi-Fi Beacon Remote ID is the reliable path; BLE is opportunistic (depends on the firmware exposing raw advert bytes).'),
    n ? ui.el('div', { style: { marginBottom: '14px', padding: '12px 14px', borderRadius: '10px', background: 'rgba(96,224,255,.08)', border: '1px solid rgba(96,224,255,.35)' } },
      ui.el('span.badge.badge-info', {}, `${n} drone${n === 1 ? '' : 's'}`), ui.el('span', { style: { marginLeft: '8px', fontWeight: '600' } }, 'Remote ID detected nearby')) : null,
    controlsCard(),
    ui.el('div.grid.cols-2', { style: { gap: '16px', marginTop: '16px', alignItems: 'start' } }, radarCard(), listCard()),
  ));
}

function controlsCard() {
  const running = S.running;
  const master = ui.button(running ? 'Stop' : 'Start watching', { variant: running ? 'danger' : 'primary', icon: running ? ICON.stop : ICON.play, onClick: () => (running ? stopEngine() : startEngine()) });
  const fix = S.fix || currentFix();
  return ui.card('Detector', { icon: ICON.drone, sub: running ? 'scanning Wi-Fi beacons (ch 1/6/11)' : 'idle', actions: master },
    ui.el('div.row', { style: { flexWrap: 'wrap', gap: '20px', alignItems: 'center' } },
      ui.toggle('Also scan BLE', S.useBle, (v) => { S.useBle = v; }),
      ui.toggle('Audio alert', S.audio, (v) => { S.audio = v; }),
      ui.el('div.muted', { style: { fontSize: '12px' } }, `${S.stats.beacons} beacons`),
      ui.el('div.row', { style: { gap: '6px', alignItems: 'center', fontSize: '12px' } },
        ui.el('span.btn-ico', { html: ICON.pin, style: { width: '15px', color: fix ? 'var(--good,#5fd08a)' : 'var(--ink-3,#7a8aa0)' } }),
        ui.el('span.muted', {}, fix ? `GPS ${fix.lat.toFixed(4)}, ${fix.lon.toFixed(4)} (±${Math.round(fix.acc)}m)` : 'GPS: waiting/denied — plotting needs location'))),
  );
}

function radarCard() {
  const canvas = document.createElement('canvas');
  canvas.width = 340; canvas.height = 340;
  Object.assign(canvas.style, { width: '100%', maxWidth: '340px', aspectRatio: '1', background: 'radial-gradient(circle,#0c1622,#0a0f16)', borderRadius: '10px', border: '1px solid var(--edge)' });
  S.radar = canvas; S.rctx = canvas.getContext ? canvas.getContext('2d') : null;
  drawRadar();
  return ui.card('Radar', { icon: ICON.target, sub: 'you at center · drones ▲ · operators ●' },
    ui.el('div', { style: { display: 'flex', justifyContent: 'center' } }, canvas),
    ui.el('div.muted', { style: { fontSize: '11px', textAlign: 'center', marginTop: '6px' } }, S.fix || currentFix() ? '' : 'Enable location to plot positions — raw coordinates still show in the list.'));
}

function drawRadar() {
  const c = S.rctx; if (!c) return;
  const W = 340, R = 150, cx = 170, cy = 170;
  c.clearRect(0, 0, W, W);
  const fix = S.fix || currentFix();
  const targets = [];
  for (const d of S.drones.values()) {
    if (fix && validCoord(d.lat, d.lon)) targets.push({ ...distanceBearing(fix, d), kind: 'drone', label: d.id || d.mac, rec: d });
    if (fix && validCoord(d.opLat, d.opLon)) targets.push({ ...distanceBearing(fix, { lat: d.opLat, lon: d.opLon }), kind: 'op', label: 'pilot', rec: d });
  }
  const maxD = Math.max(200, ...targets.map((t) => t.dist));
  // rings + labels
  c.strokeStyle = 'rgba(96,224,255,.18)'; c.fillStyle = 'rgba(150,170,190,.6)'; c.font = '10px system-ui';
  for (let i = 1; i <= 3; i++) { c.beginPath(); c.arc(cx, cy, (R * i) / 3, 0, 7); c.stroke(); c.fillText(fmtDist((maxD * i) / 3), cx + 3, cy - (R * i) / 3 + 12); }
  c.beginPath(); c.moveTo(cx, cy - R); c.lineTo(cx, cy + R); c.moveTo(cx - R, cy); c.lineTo(cx + R, cy); c.stroke();
  c.fillStyle = 'rgba(150,170,190,.8)'; c.fillText('N', cx - 3, cy - R - 4);
  // you
  c.fillStyle = '#5fd08a'; c.beginPath(); c.arc(cx, cy, 4, 0, 7); c.fill();
  // targets
  for (const t of targets) {
    const r = (t.dist / maxD) * R, a = (t.bearing - 90) * Math.PI / 180;
    const x = cx + r * Math.cos(a), y = cy + r * Math.sin(a);
    if (t.kind === 'drone') { c.fillStyle = '#60e0ff'; tri(c, x, y, 6); } else { c.fillStyle = '#e0a03e'; c.beginPath(); c.arc(x, y, 4, 0, 7); c.fill(); }
    c.fillStyle = 'rgba(200,215,230,.85)'; c.font = '9px system-ui'; c.fillText(t.label.slice(0, 12), x + 7, y + 3);
  }
  // link drone→operator
  c.strokeStyle = 'rgba(224,160,62,.35)';
  for (const d of S.drones.values()) {
    if (fix && validCoord(d.lat, d.lon) && validCoord(d.opLat, d.opLon)) {
      const dp = pt(distanceBearing(fix, d), maxD, R, cx, cy), op = pt(distanceBearing(fix, { lat: d.opLat, lon: d.opLon }), maxD, R, cx, cy);
      c.beginPath(); c.moveTo(dp.x, dp.y); c.lineTo(op.x, op.y); c.stroke();
    }
  }
}
function pt(db, maxD, R, cx, cy) { const r = (db.dist / maxD) * R, a = (db.bearing - 90) * Math.PI / 180; return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) }; }
function tri(c, x, y, s) { c.beginPath(); c.moveTo(x, y - s); c.lineTo(x - s, y + s); c.lineTo(x + s, y + s); c.closePath(); c.fill(); }

function listCard() {
  const host = ui.el('div#drone-list'); S.listHost = host; drawList(host);
  const n = S.drones.size;
  return ui.card('Detected drones', { icon: ICON.drone, sub: `${n} tracked`, actions: [
    ui.button('Export', { variant: 'ghost', size: 'sm', icon: ICON.download, onClick: exportGeo }),
    ui.button('Clear', { variant: 'ghost', size: 'sm', icon: ICON.trash, onClick: () => { S.drones.clear(); render(); } }),
  ] }, host);
}
function drawList(host) {
  const fix = S.fix || currentFix();
  const rows = [...S.drones.values()].sort((a, b) => b.last - a.last);
  ui.clear(host).append(ui.table([
    { label: 'Drone', cell: (d) => ui.el('div', {}, ui.el('div.mono', { style: { fontSize: '12px' } }, d.id || '(no id)'), ui.el('div.muted', { style: { fontSize: '10.5px' } }, `${UA_TYPE[d.uaType] || 'aircraft'} · ${d.via || ''}`)) },
    { label: 'Position', cell: (d) => validCoord(d.lat, d.lon) ? ui.el('div', {}, ui.el('div.mono', { style: { fontSize: '11px' } }, `${d.lat.toFixed(5)}, ${d.lon.toFixed(5)}`), ui.el('div.muted', { style: { fontSize: '10.5px' } }, `${d.altGeo != null ? Math.round(d.altGeo) + 'm alt' : ''}${fix && validCoord(d.lat, d.lon) ? ' · ' + fmtDist(distanceBearing(fix, d).dist) + ' away' : ''}`)) : ui.el('span.muted', {}, '—') },
    { label: 'Pilot', cell: (d) => validCoord(d.opLat, d.opLon) ? ui.el('span.mono', { style: { fontSize: '11px', color: 'var(--warn,#e0a03e)' } }, `${d.opLat.toFixed(5)}, ${d.opLon.toFixed(5)}`) : ui.el('span.muted', {}, '—') },
    { label: 'Sig', align: 'right', width: '54px', cell: (d) => ui.rssiMeter(d.rssi) },
  ], rows, { empty: S.running ? 'Listening for Remote ID…' : 'No drones yet — press Start watching.' }));
}

function scheduleDraw() {
  if (!S || S.drawPending) return; S.drawPending = true;
  requestAnimationFrame(() => { if (!S) return; S.drawPending = false; if (S.rctx) drawRadar(); const h = document.querySelector('#drone-list'); if (h) drawList(h); });
}
function exportGeo() {
  const pts = [];
  for (const d of S.drones.values()) {
    if (validCoord(d.lat, d.lon)) pts.push({ lat: d.lat, lon: d.lon, kind: 'drone', id: d.id || d.mac, uaType: UA_TYPE[d.uaType], altGeo: d.altGeo });
    if (validCoord(d.opLat, d.opLon)) pts.push({ lat: d.opLat, lon: d.opLon, kind: 'operator', id: d.id || d.mac });
  }
  if (!pts.length) return ctx.toast('No positioned drones to export yet.', 'warn');
  ui.download(`sky-watch-${Date.now()}.geojson`, new TextEncoder().encode(toGeoJSON(pts)), 'application/geo+json');
}
