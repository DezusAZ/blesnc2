// Flock Detection — turn the BLEShark into a passive Flock/ALPR camera detector.
// The device is only the RF sensor: we run Wi-Fi scans (catch Flock hotspot
// SSIDs + AP OUIs) and channel-hopping promiscuous monitor (catch the signature
// wildcard probe requests + Flock MAC OUIs), then classify everything web-side
// with flock_lib. Optional BLE scan catches Flock OUIs on Bluetooth too.
//
// Passive counter-surveillance only — no transmit, no attack. Same idea as the
// open-source Flock-You / DeFlock detectors, ported to run over the Nano.
import * as ui from '../ui.js';
import { ICON } from '../icons.js';
import { parseMac, fmtMac, parseFrame, mgmtSubtype, ssidFromFrame } from './wifi_lib.js';
import { classify, FLOCK_OUIS, FLOCK_SSID_PATTERNS, CONFIDENCE_RANK, ouiOf } from './flock_lib.js';
import * as recorder from '../recorder.js';

const CHANNELS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const CONF_COLOR = { confirmed: 'bad', likely: 'warn', possible: 'neutral' };

let ctx = null;
let S = null;

function freshState() {
  return {
    running: false,
    useBle: true,           // BLE is a documented Flock detection vector — on by default
    dwellMs: 1600,          // monitor dwell per channel
    hits: new Map(),        // mac -> detection record
    stats: { frames: 0, aps: 0, alerts: 0 },
    off: null,
    audio: true,
    ac: null,               // AudioContext, primed on the Start click (autoplay policy)
    content: null, listHost: null, drawPending: false,
  };
}

export default {
  id: 'flock',
  title: 'Flock Detect',
  icon: ICON.camera,
  subtitle: 'Passively detect Flock / ALPR surveillance cameras with the Nano as the sensor.',

  async mount(root, c) {
    ctx = c;
    S = freshState();
    const content = ui.el('div');
    S.content = content;
    root.append(content);
    render();
  },
  unmount() { stopEngine(); S = null; ctx = null; },
};

// ============================================================ engine =========
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function idle(ms) { const step = 150; for (let left = ms; left > 0 && S && S.running; left -= step) await sleep(Math.min(step, left)); }

async function startEngine() {
  if (!S || S.running) return;
  const myS = S;
  myS.running = true;
  ensureAudio();   // this runs from the Start click (a user gesture) → beep is allowed
  render();
  ctx.log('info', 'flock detect start');
  try {
    while (myS.running && S === myS) {
      await scanPass();
      if (myS.useBle && myS.running) await blePass();
      if (!(myS.running && S === myS)) break;
      await monitorHop();
    }
  } catch (e) { ctx?.log?.('err', `flock: ${e.message}`); }
  finally { try { await ctx?.device?.stopTask?.(); } catch {} myS.running = false; if (S === myS) render(); }
}

function stopEngine() {
  if (!S) return;
  S.running = false;
  try { S.off?.(); } catch {} S.off = null;
  try { ctx?.device?.stopTask?.(); } catch {}
  render();
}

// Wi-Fi scan → classify APs by SSID pattern + OUI.
async function scanPass() {
  try {
    await ctx.device.wifiScan({}, (n) => {
      S.stats.aps++;
      const verdict = classify({ mac: n.bssid, ssid: n.ssid, kind: 'ap' });
      if (verdict) record(n.bssid, verdict, { ssid: n.ssid, rssi: n.rssi, channel: n.channel, kind: 'Wi-Fi AP' });
    });
  } catch (e) { ctx.log('err', `scan: ${e.message}`); await idle(600); }
}

// Optional BLE scan → classify by OUI.
async function blePass() {
  try {
    await ctx.device.bleScan({ durationMs: 3000 }, (d) => {
      const verdict = classify({ mac: d.address, kind: 'ble' });
      if (verdict) record(d.address, verdict, { rssi: d.rssi, name: d.name, kind: 'BLE' });
    });
  } catch (e) { ctx.log('err', `ble: ${e.message}`); }
}

// Channel-hopping promiscuous monitor → classify every frame's transmitter by
// OUI, and flag the Flock wildcard-probe signature.
async function monitorHop() {
  for (const ch of CHANNELS) {
    if (!S.running) break;
    const off = ctx.device.onWifiFrame((payload) => onFrame(payload, ch));
    S.off = off;
    try {
      await ctx.device.wifiMonitorStart(ch, { types: 7, mgmt_subtypes: 0, ctrl_subtypes: 0, data_subtypes: 0, subtype_block: false, protected: 0, dedup: false });
      await idle(S.dwellMs);
    } catch (e) { ctx.log('err', `monitor ch${ch}: ${e.message}`); }
    finally { off(); S.off = null; try { await ctx.device.stopTask(); } catch {} }
  }
}

function onFrame(payload, channel) {
  if (!S || !S.running || payload.length < 7) return;
  S.stats.frames++;
  const rssi = payload[0] << 24 >> 24; // int8
  const fr = parseFrame(payload.subarray(6));
  if (!fr) return;
  const mac = fmtMac(fr.addr2 || fr.station);
  if (!mac || /^ff:ff:ff/.test(mac)) return;
  const isProbe = fr.ftype === 0 && fr.subtype === mgmtSubtype.PROBE_REQ;
  const isNamed = fr.ftype === 0 && (fr.subtype === mgmtSubtype.BEACON || fr.subtype === mgmtSubtype.PROBE_RESP);
  let ssid = null, wildcard = false, hasSsidIE = false;
  if (isProbe || isNamed) {
    const ie = ssidFromFrame(fr);
    if (ie !== undefined) { hasSsidIE = true; ssid = ie || null; if (isProbe && ie === '') wildcard = true; }
  }
  const verdict = classify({ mac, ssid: ssid || undefined, kind: isProbe ? 'probe' : (isNamed ? 'ap' : 'data'), wildcard });
  if (verdict) record(mac, verdict, { ssid, rssi, channel, kind: isProbe ? (wildcard ? 'wildcard probe' : 'probe') : (isNamed ? 'beacon' : 'frame') });
}

function record(mac, verdict, meta) {
  const key = String(mac).toLowerCase();
  const now = Date.now();
  const cur = S.hits.get(key);
  const isNew = !cur;
  const upgraded = cur && CONFIDENCE_RANK[verdict.confidence] > CONFIDENCE_RANK[cur.confidence];
  const rec = cur || { mac: key, oui: ouiOf(key), first: now, count: 0 };
  rec.count++; rec.last = now;
  rec.rssi = meta.rssi ?? rec.rssi;
  rec.channel = meta.channel ?? rec.channel;
  if (meta.ssid) rec.ssid = meta.ssid;
  if (meta.name) rec.name = meta.name;
  rec.medium = meta.kind || rec.medium;
  // keep the strongest verdict
  if (isNew || upgraded) { rec.confidence = verdict.confidence; rec.method = verdict.method; rec.why = verdict.why; rec.vendor = verdict.vendor; }
  S.hits.set(key, rec);
  // Surface any strong (confirmed/likely) NEW or upgraded hit visibly + audibly.
  // 'possible' (bare OUI) stays quiet to avoid Espressif false-positive spam.
  if (isNew || upgraded) {
    const strong = rec.confidence === 'confirmed' || rec.confidence === 'likely';
    if (strong) {
      S.stats.alerts++;
      recorder.notify({ source: 'flock', kind: 'flock', severity: 'alert', title: `Flock ${rec.vendor || rec.oui}`, detail: `${rec.method || ''}${rec.ssid ? ' · ' + rec.ssid : ''} · ${rec.mac}`, id: rec.mac });
      ctx.toast(`${rec.confidence.toUpperCase()} · ${rec.vendor} · ${rec.mac}${rec.medium ? ' (' + rec.medium + ')' : ''}`,
        rec.confidence === 'confirmed' ? 'error' : 'warn', 6000);
      alert();
    }
  }
  scheduleDraw();
}

function ensureAudio() {
  if (!S.audio) return;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!S.ac) S.ac = new AC();
    if (S.ac.state === 'suspended') S.ac.resume();
  } catch {}
}

function alert() {
  if (!S.audio || !S.ac) return;
  try {
    if (S.ac.state === 'suspended') S.ac.resume();
    const t = S.ac.currentTime;
    const o = S.ac.createOscillator(), g = S.ac.createGain();
    o.type = 'square'; o.frequency.value = 880; o.connect(g); g.connect(S.ac.destination);
    g.gain.setValueAtTime(0.09, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
    o.start(t); o.stop(t + 0.31);
  } catch {}
}

// ============================================================ render =========
function render() {
  const host = ui.clear(S.content);
  const confirmed = [...S.hits.values()].filter((r) => r.confidence === 'confirmed').length;
  // wrap in ui.el so the conditional banner (null when 0 confirmed) is filtered
  host.append(ui.el('div', {},
    ui.el('div.warn-note', { style: { marginBottom: '14px' } },
      'Passive detection only — the Nano listens, it does not transmit. Signatures are best-effort (from open-source Flock-You / Marauder research); OUI-only hits can be false positives. Detection is awareness, not proof.'),
    confirmed ? ui.el('div', { style: { marginBottom: '14px', padding: '12px 14px', borderRadius: '10px', background: 'rgba(255,90,90,.10)', border: '1px solid rgba(255,90,90,.4)', display: 'flex', gap: '10px', alignItems: 'center' } },
      ui.el('span.badge.badge-bad', {}, `${confirmed} confirmed`),
      ui.el('span', { style: { fontWeight: '600' } }, 'Flock / ALPR signature detected nearby')) : null,
    controlsCard(),
    ui.el('div', { style: { height: '16px' } }),
    listCard(),
    ui.el('div', { style: { height: '16px' } }),
    signaturesCard(),
  ));
}

function controlsCard() {
  const running = S.running;
  const master = ui.button(running ? 'Stop' : 'Start detection', {
    variant: running ? 'danger' : 'primary', icon: running ? ICON.stop : ICON.play,
    onClick: () => (running ? stopEngine() : startEngine()),
  });
  return ui.card('Detector', { icon: ICON.camera, sub: running ? 'scanning (Wi-Fi scan + monitor hop 1–11)' : 'idle', actions: master },
    ui.el('div.row', { style: { flexWrap: 'wrap', gap: '20px', alignItems: 'center' } },
      ui.toggle('Also scan BLE', S.useBle, (v) => { S.useBle = v; }),
      ui.toggle('Audio alert', S.audio, (v) => { S.audio = v; }),
      ui.el('div.muted', { style: { fontSize: '12px' } }, `${S.stats.frames} frames · ${S.stats.aps} APs seen`),
    ),
  );
}

function listCard() {
  const host = ui.el('div#flock-list');
  S.listHost = host;
  drawList(host);
  const n = S.hits.size;
  return ui.card('Detections', { icon: ICON.target, sub: `${n} device${n === 1 ? '' : 's'} flagged`,
    actions: [
      ui.button('Export', { variant: 'ghost', size: 'sm', icon: ICON.download, onClick: () => exportHits() }),
      ui.button('Clear', { variant: 'ghost', size: 'sm', icon: ICON.trash, onClick: () => { S.hits.clear(); S.stats.alerts = 0; render(); } }),
    ] }, host);
}

function drawList(host) {
  const rows = [...S.hits.values()].sort((a, b) => (CONFIDENCE_RANK[b.confidence] - CONFIDENCE_RANK[a.confidence]) || (b.last - a.last));
  ui.clear(host).append(ui.table([
    { label: 'Confidence', width: '104px', cell: (r) => ui.badge(r.confidence, CONF_COLOR[r.confidence]) },
    { label: 'MAC', cell: (r) => ui.el('span.mono', { style: { fontSize: '12px' } }, r.mac) },
    { label: 'Vendor / SSID', cell: (r) => ui.el('span', { style: { fontSize: '12.5px' } }, r.ssid || r.vendor || r.oui) },
    { label: 'Via', width: '120px', cell: (r) => ui.el('span.muted', { style: { fontSize: '11.5px' } }, `${r.medium || '—'}${r.channel ? ' · ch' + r.channel : ''}`) },
    { label: 'Signal', align: 'right', width: '92px', cell: (r) => ui.el('span.row', { style: { justifyContent: 'flex-end', gap: '6px' } }, ui.el('span.muted', { style: { fontSize: '11px' } }, r.rssi != null ? `${r.rssi}` : ''), ui.rssiMeter(r.rssi)) },
  ], rows, { empty: S.running ? 'Listening… drive/walk around to sweep the area.' : 'No detections yet — press Start detection.', onRow: (r) => detail(r) }));
}

function detail(r) {
  ui.modal({
    title: `${r.confidence.toUpperCase()} — ${r.vendor || 'Flock'}`,
    width: '460px',
    body: ui.kv([
      ['MAC', r.mac], ['OUI', r.oui], ['SSID', r.ssid || '—'], ['Name', r.name || '—'],
      ['Seen via', r.medium || '—'], ['Channel', r.channel != null ? String(r.channel) : '—'],
      ['RSSI', r.rssi != null ? `${r.rssi} dBm` : '—'], ['Sightings', String(r.count)],
      ['Method', r.method || '—'], ['Why flagged', r.why || '—'],
    ]),
  });
}

function signaturesCard() {
  const ouiRows = Object.entries(FLOCK_OUIS).map(([oui, info]) => [oui.toUpperCase(), info.vendor + (info.assigned ? ' — assigned' : '')]);
  return ui.card('Signature database', { icon: ICON.chip, sub: `${Object.keys(FLOCK_OUIS).length} OUIs · ${FLOCK_SSID_PATTERNS.length} SSID patterns` },
    ui.el('details', {},
      ui.el('summary', { style: { cursor: 'pointer', color: 'var(--ink-2)', fontSize: '13px', marginBottom: '8px' } }, 'What counts as Flock (from open-source research)'),
      ui.el('div', { style: { marginTop: '10px' } },
        ui.el('div.muted', { style: { fontSize: '11px', textTransform: 'uppercase', letterSpacing: '.5px', marginBottom: '6px' } }, 'MAC OUIs'),
        ui.kv(ouiRows),
        ui.el('div.muted', { style: { fontSize: '11px', textTransform: 'uppercase', letterSpacing: '.5px', margin: '12px 0 6px' } }, 'SSID patterns'),
        ui.kv(FLOCK_SSID_PATTERNS.map((p) => [p.label, String(p.re)])),
        ui.el('div.muted', { style: { fontSize: '12px', marginTop: '12px', lineHeight: '1.5' } },
          'Strongest signal is a matching SSID or the Flock-assigned OUI B4:1E:52. Next is a Flock-range OUI sending a wildcard probe request (the phone-home signature). A bare OUI match is weak — many devices use Espressif chips.'),
      ),
    ),
  );
}

function scheduleDraw() {
  if (!S || S.drawPending) return;
  S.drawPending = true;
  requestAnimationFrame(() => { if (!S) return; S.drawPending = false; const h = document.querySelector('#flock-list'); if (h) drawList(h); });
}
function exportHits() {
  const lines = [...S.hits.values()].map((r) => `${r.confidence}\t${r.mac}\t${r.oui}\t${r.ssid || ''}\t${r.vendor || ''}\t${r.medium || ''}\t${r.channel ?? ''}\t${r.rssi ?? ''}\t${r.method || ''}`);
  const body = `# flock detections — ${lines.length}\n# confidence\tmac\toui\tssid\tvendor\tvia\tchannel\trssi\tmethod\n${lines.join('\n')}\n`;
  ui.download(`flock-detections-${Date.now()}.txt`, new TextEncoder().encode(body));
}
