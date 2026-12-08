// RF Baseline — a "flight recorder" for a place's radio environment. First you
// LEARN the normal RF of where you are (a room, a car, a hotel): every nearby
// emitter is folded into a baseline. Then you MONITOR: anything that is NOT in
// the baseline and sticks around (seen enough times over enough time to count as
// persistent, not a passer-by) is flagged — a planted tag, bug, or camera that
// wasn't here before. Beeps, toasts and logs to the session recorder with GPS.
//
// This is the "tell me what's NEW and persistent" detector — it needs no prior
// signature for the thing you're hunting, which is what makes it different from
// the Watchlist (watch a known device) and Tag ID (name a tracker type).
// Passive BLE listening; the baseline lives in this browser. Authorized use only.
import * as ui from '../ui.js';
import { ICON } from '../icons.js';
import * as recorder from '../recorder.js';
import { classifyTracker } from './tracker_lib.js';
import {
  SENSITIVITY, DEFAULT_SENSITIVITY, sensitivityOf,
  fingerprint, updateTrack, trackSpan, isPersistent, emitterStatus, shouldFlag,
  baselineSize, emptyBaseline, learn, normMac,
} from './baseline_lib.js';

const LS_KEY = 'blesnc2_baseline_v1';
let ctx = null, S = null;

function loadBaseline() {
  try { const v = JSON.parse(localStorage.getItem(LS_KEY)); if (v && v.keys && typeof v.keys === 'object') return v; } catch {}
  return emptyBaseline();
}
function persistBaseline() { try { localStorage.setItem(LS_KEY, JSON.stringify(S.baseline)); } catch {} S.baselineDirty = false; }

function freshState() {
  return {
    mode: 'idle', running: false, audio: true, ac: null,
    sensitivity: DEFAULT_SENSITIVITY,
    baseline: loadBaseline(), baselineDirty: false,
    tracks: new Map(), meta: new Map(), alerted: new Set(),
    content: null, drawPending: false,
    stats: { seen: 0, persistent: 0 },
  };
}
const sens = () => sensitivityOf(S.sensitivity);

export default {
  id: 'baseline',
  title: 'RF Baseline',
  icon: ICON.broadcast,
  subtitle: 'Learn a place’s normal RF, then catch any new device that shows up and sticks around — a planted tag, bug, or camera.',
  async mount(root, c) {
    ctx = c; S = freshState();
    const content = ui.el('div'); S.content = content; root.append(content);
    render();
  },
  unmount() { stopEngine(); S = null; ctx = null; },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function idle(ms) { for (let l = ms; l > 0 && S && S.running; l -= 150) await sleep(Math.min(150, l)); }

// ---------------------------------------------------------------- scanning ---
async function startEngine(mode) {
  if (!S || S.running) return;
  S.mode = mode;
  if (mode === 'monitor') { S.tracks = new Map(); S.alerted = new Set(); S.stats.persistent = 0; }
  const myS = S; myS.running = true; ensureAudio(); render();
  ctx.log('info', `baseline ${mode} start`);
  try {
    while (myS.running && S === myS) {
      try { await ctx.device.bleScan({ durationMs: 5000 }, (d) => onDevice(d)); }
      catch (e) { ctx.log('err', `ble: ${e.message}`); await idle(800); }
      if (S.mode === 'learn' && S.baselineDirty) persistBaseline();
      await idle(300);
    }
  } catch (e) { ctx?.log?.('err', `baseline: ${e.message}`); }
  finally {
    try { await ctx?.device?.stopTask?.(); } catch {}
    myS.running = false;
    if (S === myS) { if (S.mode === 'learn' && S.baselineDirty) persistBaseline(); S.mode = 'idle'; render(); }
  }
}
function stopEngine() { if (!S) return; S.running = false; try { ctx?.device?.stopTask?.(); } catch {} }

function onDevice(d) {
  if (!S || !S.running || !d.address) return;
  S.stats.seen++;
  const obs = toObs(d);
  const fp = fingerprint(obs);
  const now = Date.now();
  S.meta.set(fp.key, { label: fp.label, kind: fp.kind, obs, rssi: d.rssi, at: now });

  if (S.mode === 'learn') {
    learn(S.baseline, fp, obs, d.rssi, now);
    S.baselineDirty = true;
  } else if (S.mode === 'monitor') {
    const t = updateTrack(S.tracks.get(fp.key), d.rssi, now);
    S.tracks.set(fp.key, t);
    const inBase = !!S.baseline.keys[fp.key];
    if (shouldFlag(t, inBase, S.alerted.has(fp.key), sens())) {
      S.alerted.add(fp.key); S.stats.persistent++;
      fireAlert(fp, t, obs, d.rssi);
    }
  }
  scheduleDraw();
}

function fireAlert(fp, track, obs, rssi) {
  beep();
  const tr = classifyTracker(obs);
  const what = tr ? `${tr.brand}${tr.model ? ' ' + tr.model : ''}` : fp.label;
  ctx.toast(`\u{1F6A8} New persistent emitter: ${what} (${rssi} dBm)`, 'error', 7000);
  ctx.log('evt', `baseline: new persistent ${what} @ ${rssi} dBm`);
  recorder.notify({ source: 'baseline', kind: 'new-emitter', severity: 'alert', title: `New persistent emitter: ${what}`, detail: `${fp.label} · ${track.hits} sightings over ${Math.round(trackSpan(track) / 1000)}s · ${rssi} dBm`, id: fp.key });
}

function toObs(d) {
  const obs = { address: d.address, name: d.name, company_id: d.company_id };
  const svc = [];
  for (const [k, val] of Object.entries(d)) {
    if (/uuid|service|svc/i.test(k)) (Array.isArray(val) ? val : [val]).forEach((u) => { const n = uuid16(u); if (n != null) svc.push(n); });
  }
  if (svc.length) obs.svcUuids = svc;
  if (d.raw) obs.raw = d.raw;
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

function ensureAudio() { if (!S.audio) return; try { const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return; if (!S.ac) S.ac = new AC(); if (S.ac.state === 'suspended') S.ac.resume(); } catch {} }
function beep() { if (!S.audio || !S.ac) return; try { const t = S.ac.currentTime; for (let i = 0; i < 3; i++) { const o = S.ac.createOscillator(), g = S.ac.createGain(); o.type = 'square'; o.frequency.value = 660 + i * 180; o.connect(g); g.connect(S.ac.destination); g.gain.setValueAtTime(0.06, t + i * 0.14); g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.14 + 0.12); o.start(t + i * 0.14); o.stop(t + i * 0.14 + 0.13); } } catch {} }

// ------------------------------------------------------------- baseline ops --
function resetBaseline() {
  S.baseline = emptyBaseline(); persistBaseline();
  S.tracks.clear(); S.alerted.clear(); S.stats.persistent = 0;
  ui.toast('Baseline cleared', 'info'); render();
}
function addToBaseline(key) {
  const m = S.meta.get(key); const now = Date.now();
  const fp = m ? fingerprint(m.obs) : { key, kind: 'mac', label: key };
  learn(S.baseline, fp, m ? m.obs : {}, m ? m.rssi : null, now);
  persistBaseline();
  S.alerted.add(key); // stop it re-alerting
  ui.toast('Added to baseline', 'success'); render();
}
function exportBaseline() {
  const name = `blesnc2-baseline-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '')}.json`;
  ui.download(name, JSON.stringify(S.baseline, null, 2), 'application/json');
}

// ----------------------------------------------------------------- render ----
function render() {
  const host = ui.clear(S.content);
  host.append(ui.el('div', {},
    ui.el('div.warn-note', { style: { marginBottom: '14px' } },
      ui.el('b', {}, 'Learn'), ' the normal RF where you are, then ', ui.el('b', {}, 'Monitor'),
      ' — anything new that sticks around gets flagged as a possible planted device. Passive BLE listening; the baseline stays in this browser. Authorized use only.'),
    controlsCard(),
    ui.el('div', { style: { height: '16px' } }),
    S.mode === 'monitor' ? liveCard() : baselineCard(),
  ));
}

function controlsCard() {
  const running = S.running;
  const actions = [];
  if (running) {
    actions.push(ui.button('Stop', { variant: 'danger', icon: ICON.stop, onClick: () => stopEngine() }));
  } else {
    actions.push(ui.button('Learn baseline', { variant: 'default', icon: ICON.search, onClick: () => startEngine('learn') }));
    actions.push(ui.button('Monitor', { variant: 'primary', icon: ICON.shield, title: baselineSize(S.baseline) ? '' : 'Learn a baseline first for best results', onClick: () => startEngine('monitor') }));
  }
  const sel = ui.select(SENSITIVITY.map((s) => ({ value: s.value, label: s.label, selected: s.value === S.sensitivity })));
  sel.addEventListener('change', () => { S.sensitivity = sel.value; if (S.mode !== 'monitor') render(); });

  const modeLabel = running ? (S.mode === 'learn' ? 'learning…' : 'monitoring…') : `baseline: ${baselineSize(S.baseline)} device${baselineSize(S.baseline) === 1 ? '' : 's'}`;

  return ui.card('RF Baseline', { icon: ICON.broadcast, sub: modeLabel, actions },
    ui.el('div.row', { style: { flexWrap: 'wrap', gap: '18px', alignItems: 'center' } },
      ui.el('div', { style: { minWidth: '230px' } }, ui.field('Persistence threshold', sel)),
      ui.toggle('Audio alert', S.audio, (v) => { S.audio = v; if (v) ensureAudio(); }),
      ui.button('Notifications', { variant: 'ghost', size: 'sm', icon: ICON.bell, onClick: async () => { const ok = await recorder.enableNotifications(); ui.toast(ok ? 'Browser notifications on' : 'Notifications unavailable / denied', ok ? 'success' : 'warn'); } }),
      ui.button('Export', { variant: 'ghost', size: 'sm', icon: ICON.download, disabled: !baselineSize(S.baseline), onClick: () => exportBaseline() }),
      ui.button('Reset baseline', { variant: 'ghost', size: 'sm', icon: ICON.trash, onClick: () => resetBaseline() }),
    ),
    ui.el('div.muted', { style: { fontSize: '12px', marginTop: '10px' } },
      `${S.stats.seen} sightings this run` + (S.mode === 'monitor' ? ` · ${S.stats.persistent} new persistent` : '')),
  );
}

// --- baseline (idle / learn) view -------------------------------------------
function baselineCard() {
  const host = ui.el('div#baseline-list'); drawBaseline(host);
  return ui.card(S.mode === 'learn' ? 'Learning — devices in range' : 'Baseline', { icon: ICON.chip, sub: `${baselineSize(S.baseline)} device${baselineSize(S.baseline) === 1 ? '' : 's'}` }, host);
}
function drawBaseline(host) {
  const rows = Object.values(S.baseline.keys).sort((a, b) => (b.bestRssi ?? -999) - (a.bestRssi ?? -999));
  ui.clear(host).append(ui.table([
    { label: 'Device', cell: (e) => ui.el('div', {},
      ui.el('div', { style: { fontSize: '13px', fontWeight: '600' } }, e.label || '(device)'),
      ui.el('div.mono.muted', { style: { fontSize: '11px' } }, `${e.kind === 'sig' ? 'signature' : 'address'} · ${e.hits} seen`)) },
    { label: 'Best sig', width: '70px', align: 'right', cell: (e) => ui.rssiMeter(e.bestRssi) },
  ], rows, { empty: S.mode === 'learn' ? 'Scanning… nearby devices are being learned.' : 'No baseline yet. Press “Learn baseline” and let it run while the area is clean.' }));
}

// --- monitor (live) view ----------------------------------------------------
function liveCard() {
  const host = ui.el('div#baseline-live'); drawLive(host);
  return ui.card('Monitoring against baseline', { icon: ICON.shield, sub: `${S.tracks.size} in range` }, host);
}
function statusBadge(status) {
  if (status === 'baseline') return ui.badge('baseline', 'neutral');
  if (status === 'persistent') return ui.badge('NEW · PERSISTENT', 'bad');
  return ui.badge('new', 'warn');
}
function drawLive(host) {
  const o = sens();
  const rows = [...S.tracks.entries()].map(([key, t]) => {
    const inBase = !!S.baseline.keys[key];
    return { key, t, inBase, status: emitterStatus(t, inBase, o), meta: S.meta.get(key) };
  }).sort((a, b) => {
    const rank = (r) => (r.status === 'persistent' ? 2 : r.status === 'new' ? 1 : 0);
    return rank(b) - rank(a) || (b.t.bestRssi ?? -999) - (a.t.bestRssi ?? -999);
  });
  ui.clear(host).append(ui.table([
    { label: '', width: '150px', cell: (r) => statusBadge(r.status) },
    { label: 'Device', cell: (r) => {
      const tr = r.meta ? classifyTracker(r.meta.obs) : null;
      const title = tr ? `${tr.brand}${tr.model ? ' ' + tr.model : ''}` : (r.meta?.label || r.key);
      return ui.el('div', {},
        ui.el('div', { style: { fontSize: '13px', fontWeight: '600' } }, title),
        ui.el('div.mono.muted', { style: { fontSize: '11px' } }, `${r.t.hits} seen · ${Math.round(trackSpan(r.t) / 1000)}s` + (tr ? ` · ${tr.confidence} tracker` : ''))); } },
    { label: 'Sig', width: '58px', align: 'right', cell: (r) => ui.rssiMeter(r.t.lastRssi ?? r.t.bestRssi) },
    { label: '', width: '110px', align: 'right', cell: (r) => r.inBase ? ui.el('span.muted', { style: { fontSize: '11px' } }, '—')
      : ui.button('Mark known', { variant: 'ghost', size: 'sm', icon: ICON.check, title: 'Add to baseline and stop alerting', onClick: () => addToBaseline(r.key) }) },
  ], rows, { empty: 'Scanning… devices will appear here. New ones that persist get flagged.' }));
}

function scheduleDraw() {
  if (!S || S.drawPending) return; S.drawPending = true;
  requestAnimationFrame(() => {
    if (!S) return; S.drawPending = false;
    const l = document.querySelector('#baseline-list'); if (l) drawBaseline(l);
    const v = document.querySelector('#baseline-live'); if (v) drawLive(v);
  });
}
