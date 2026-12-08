// Fox-Hunt — radio direction finding for a single WiFi AP or BLE device.
//
// Lock one emitter, then the Nano re-scans just that target as fast as it can and
// streams back RSSI. The panel turns that stream into: a smoothed strength meter
// + peak-hold, a rough range estimate (path-loss, calibratable), a geiger-style
// audio cue (hotter = faster/higher), a live strip chart, and — when you WALK
// with location on — a bearing arrow recovered from the spatial RSSI gradient.
//
// Authorized use only: locate your own gear, hunt a rogue AP on a network you run,
// or sweep a space you control for a hidden tracker/camera. The Nano only listens.
import * as ui from '../ui.js';
import { ICON } from '../icons.js';
import { startGeo, stopGeo, onGeo, currentFix, distanceBearing, fmtDist, geoSupported } from '../geo.js';
import {
  ema, quality, rssiToMeters, bearingToCompass, gradientBearing, estimateLocation,
} from './foxhunt_lib.js';

let ctx = null, S = null;

const ENVIRON = { open: { n: 2.0, label: 'Open / outdoor' }, indoor: { n: 2.7, label: 'Indoor' }, dense: { n: 3.4, label: 'Dense / walls' } };

function freshState() {
  return {
    radio: 'ble',               // 'ble' | 'wifi'
    target: null,               // {kind, id, label, channel?}
    running: false, engineTok: 0,
    ema: null, peak: null, lastRssi: null, lastSeen: 0,
    samples: [],                // {ts, rssi} — strip chart (bounded)
    survey: [],                 // {lat, lon, rssi, ts} — DF samples (bounded)
    bearing: null, estLoc: null,              // {bearing, confidence, ...}
    cal: { refRssi: -40, refDist: 1, n: 2.7 }, env: 'indoor',
    audio: true, ac: null, tickTimer: null,
    fix: null, offGeo: null,
    picker: { scanning: false, items: [] },
    // element refs (live-updated without re-render)
    radar: null, rctx: null, strip: null, sctx: null,
    refs: {}, content: null, drawPending: false,
  };
}

export default {
  id: 'foxhunt',
  title: 'Fox-Hunt',
  icon: ICON.target,
  subtitle: 'Track down a WiFi AP or BLE device by signal — range, geiger audio, and walk-to-resolve bearing.',
  async mount(root, c) {
    ctx = c; S = freshState();
    if (geoSupported()) { S.offGeo = onGeo((f) => { S.fix = f; }); startGeo(); }
    const content = ui.el('div'); S.content = content; root.append(content);
    render();
  },
  unmount() {
    stopEngine();
    try { S?.offGeo?.(); } catch {}
    stopGeo();
    S = null; ctx = null;
  },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------- engine ----------------
async function startEngine() {
  if (!S || S.running || !S.target) return;
  S.running = true;
  const tok = ++S.engineTok;
  S.ema = null; S.peak = null; S.samples = []; S.survey = []; S.bearing = null;
  ensureAudio(); scheduleTick();
  ctx.log('info', `fox-hunt lock ${S.target.label}`);
  render();
  while (S && S.running && S.engineTok === tok) {
    let rssi = null;
    try { rssi = await sampleTarget(); } catch (e) { /* transient scan error — keep hunting */ }
    if (!S || S.engineTok !== tok) break;
    const now = Date.now();
    if (rssi != null && Number.isFinite(rssi)) {
      S.lastRssi = rssi; S.lastSeen = now;
      S.ema = ema(S.ema, rssi, 0.35);
      S.peak = S.peak == null ? rssi : Math.max(S.peak, rssi);
      S.samples.push({ ts: now, rssi }); if (S.samples.length > 600) S.samples.shift();
      const f = S.fix || currentFix();
      if (f) {
        S.survey.push({ lat: f.lat, lon: f.lon, rssi, ts: now });
        if (S.survey.length > 400) S.survey.shift();
        const recent = S.survey.slice(-120);
        const b = gradientBearing(recent);
        if (b) S.bearing = b;
        if (S.survey.length >= 4) S.estLoc = estimateLocation(S.survey.slice(-200));
      }
    }
    requestDraw();
    await sleep(S.radio === 'wifi' ? 80 : 120);
  }
}

function stopEngine() {
  if (!S) return;
  S.running = false; S.engineTok++;
  if (S.tickTimer) { clearTimeout(S.tickTimer); S.tickTimer = null; }
}

async function sampleTarget() {
  const t = S.target;
  if (S.radio === 'wifi') {
    const opts = { bssid: t.id, active: true, dwellMs: 120 };
    if (t.channel) opts.channel = t.channel;
    const nets = await ctx.device.wifiScan(opts);
    const hit = nets.find((n) => (n.bssid || '').toLowerCase() === t.id.toLowerCase());
    return hit ? hit.rssi : null;
  }
  let best = null;
  await ctx.device.bleScan({ durationMs: 700, passive: false }, (d) => {
    if ((d.address || '').toLowerCase() === t.id.toLowerCase() && d.rssi != null) {
      best = best == null ? d.rssi : Math.max(best, d.rssi);
    }
  });
  return best;
}

// ---------------- target acquisition ----------------
async function scanForTargets() {
  if (!S || S.picker.scanning) return;
  S.picker.scanning = true; S.picker.items = []; render();
  try {
    if (S.radio === 'wifi') {
      const nets = await ctx.device.wifiScan({ active: true });
      S.picker.items = nets
        .filter((n) => n.bssid)
        .map((n) => ({ id: n.bssid, label: n.ssid || '(hidden)', sub: `${n.bssid} · ch ${n.channel ?? '?'}`, rssi: n.rssi, channel: n.channel }));
    } else {
      const devs = await ctx.device.bleScan({ durationMs: 3500, passive: false });
      S.picker.items = devs
        .filter((d) => d.address)
        .map((d) => ({ id: d.address, label: d.name || '(unnamed)', sub: d.address, rssi: d.rssi }));
    }
    S.picker.items.sort((a, b) => (b.rssi ?? -999) - (a.rssi ?? -999));
  } catch (e) {
    ui.toast(`Scan failed: ${e.message}`, 'error');
  } finally {
    S.picker.scanning = false; render();
  }
}

function lockTarget(item) {
  S.target = { kind: S.radio, id: item.id, label: item.label, channel: item.channel };
  startEngine();
}

function unlock() { stopEngine(); S.target = null; S.bearing = null; render(); }

// ---------------- audio (geiger) ----------------
function ensureAudio() {
  if (!S.audio) return;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!S.ac) S.ac = new AC();
    if (S.ac.state === 'suspended') S.ac.resume();
  } catch {}
}
function scheduleTick() {
  if (!S || !S.running) return;
  const q = quality(S.ema);
  const fresh = Date.now() - S.lastSeen < 2500;
  const interval = fresh ? 520 - q * 460 : 900;       // hotter → faster clicks
  if (S.audio && S.ac && fresh) {
    try {
      const t = S.ac.currentTime, o = S.ac.createOscillator(), g = S.ac.createGain();
      o.type = 'square'; o.frequency.value = 420 + q * 900;  // hotter → higher pitch
      o.connect(g); g.connect(S.ac.destination);
      g.gain.setValueAtTime(0.06, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
      o.start(t); o.stop(t + 0.06);
    } catch {}
  }
  S.tickTimer = setTimeout(scheduleTick, Math.max(50, interval));
}

// ---------------- render (shell) ----------------
function render() {
  if (!S || !S.content) return;
  const c = S.content; ui.clear(c); S.refs = {};
  c.append(hunting() ? huntView() : acquireView());
}
const hunting = () => S && S.target && S.running;

function radioToggle() {
  const mk = (key, label) => ui.button(label, {
    variant: S.radio === key ? 'primary' : 'ghost',
    onClick: () => { if (S.radio !== key) { S.radio = key; S.picker.items = []; render(); } },
  });
  return ui.el('div.row', { style: { gap: '8px' } }, mk('ble', 'BLE device'), mk('wifi', 'WiFi AP'));
}

function acquireView() {
  const p = S.picker;
  const list = p.items.length
    ? ui.table(
        [
          { label: 'Name', cell: (r) => ui.el('div', {}, ui.el('div', {}, r.label), ui.el('div.muted', { style: { fontSize: '11px' } }, r.sub)) },
          { label: 'Signal', width: '110px', cell: (r) => ui.el('span.row', { style: { gap: '8px', justifyContent: 'flex-end' } }, ui.el('span.muted', { style: { fontSize: '11px' } }, r.rssi != null ? `${r.rssi}` : ''), ui.rssiMeter(r.rssi)) },
          { label: '', width: '90px', cell: (r) => ui.button('Lock', { variant: 'primary', icon: ICON.target, onClick: () => lockTarget(r) }) },
        ],
        p.items,
        { empty: p.scanning ? 'Scanning…' : 'No targets yet — run a scan or paste a MAC below.' }
      )
    : ui.el('div.muted', { style: { padding: '10px 2px' } }, p.scanning ? 'Scanning…' : 'No targets yet — run a scan or paste a MAC/BSSID below.');

  const manual = ui.input({ placeholder: S.radio === 'wifi' ? 'AP BSSID aa:bb:cc:dd:ee:ff' : 'BLE MAC aa:bb:cc:dd:ee:ff' });
  const chan = ui.input({ type: 'number', placeholder: 'ch (optional)', style: { maxWidth: '110px' } });

  return ui.card('Pick a target to hunt', { icon: ICON.target, actions: ui.button(p.scanning ? 'Scanning…' : 'Scan', { icon: ICON.search, disabled: p.scanning, onClick: scanForTargets }) },
    radioToggle(),
    ui.el('div', { style: { marginTop: '12px' } }, list),
    ui.el('div.row', { style: { gap: '8px', marginTop: '12px', flexWrap: 'wrap' } },
      manual, S.radio === 'wifi' ? chan : null,
      ui.button('Lock manual', {
        onClick: () => {
          const id = (manual.value || '').trim();
          if (!/^[0-9a-fA-F:]{11,17}$/.test(id)) return ui.toast('Enter a MAC/BSSID like aa:bb:cc:dd:ee:ff', 'error');
          lockTarget({ id, label: id, channel: chan.value ? Number(chan.value) : undefined });
        },
      })),
    ui.el('div.note', { style: { marginTop: '14px' } },
      'Single omni antenna: signal strength estimates RANGE, not direction. To get a bearing, lock the target and WALK a few metres with location enabled — the bearing is recovered from how the signal changes as you move.'));
}

function huntView() {
  const t = S.target;
  const big = ui.el('div.fox-dbm', { style: { fontSize: '44px', fontWeight: '700', lineHeight: '1' } }, '—');
  const bar = ui.el('div', { style: { height: '12px', borderRadius: '6px', background: 'var(--edge)', overflow: 'hidden', marginTop: '10px' } },
    ui.el('div.fox-bar', { style: { height: '100%', width: '0%', background: 'linear-gradient(90deg,#2b6,#6e6)', transition: 'width .12s' } }));
  const dist = ui.el('div.fox-dist', {}, '—');
  const peak = ui.el('span.fox-peak', {}, '—');
  const age = ui.el('span.fox-age', {}, '—');
  const est = ui.el('div.fox-est', {}, '—');
  const dfText = ui.el('div.fox-df', { style: { fontSize: '13px' } }, 'Bearing: walk a few metres to resolve…');
  Object.assign(S.refs, { big, bar: bar.firstChild, dist, peak, age, dfText, est });

  // radar canvas
  const radar = document.createElement('canvas');
  radar.width = 320; radar.height = 320;
  Object.assign(radar.style, { width: '100%', maxWidth: '320px', aspectRatio: '1', background: 'radial-gradient(circle,#0c1622,#0a0f16)', borderRadius: '10px', border: '1px solid var(--edge)' });
  S.radar = radar; S.rctx = radar.getContext ? radar.getContext('2d') : null;

  // strip chart canvas
  const strip = document.createElement('canvas');
  strip.width = 560; strip.height = 90;
  Object.assign(strip.style, { width: '100%', height: '90px', background: '#0a0f16', borderRadius: '8px', border: '1px solid var(--edge)', marginTop: '12px' });
  S.strip = strip; S.sctx = strip.getContext ? strip.getContext('2d') : null;

  const envSel = ui.select(Object.entries(ENVIRON).map(([k, v]) => ({ value: k, label: v.label, selected: k === S.env })), {
    onChange: (e) => { S.env = e.target.value; S.cal.n = ENVIRON[S.env].n; },
  });

  const left = ui.card(`Signal · ${t.label}`, { icon: ICON.broadcast, actions: ui.button('Unlock', { variant: 'ghost', icon: ICON.x, onClick: unlock }) },
    big,
    bar,
    ui.el('div.row', { style: { gap: '18px', marginTop: '12px', flexWrap: 'wrap', fontSize: '13px' } },
      ui.el('div', {}, ui.el('div.muted', {}, 'Est. range'), dist),
      ui.el('div', {}, ui.el('div.muted', {}, 'Peak'), peak),
      ui.el('div', {}, ui.el('div.muted', {}, 'Last seen'), age),
      ui.el('div', {}, ui.el('div.muted', {}, 'Est. fox'), est)),
    strip,
    ui.el('div.row', { style: { gap: '8px', marginTop: '12px', flexWrap: 'wrap', alignItems: 'center' } },
      ui.toggle('Audio', S.audio, (v) => { S.audio = v; if (v) ensureAudio(); }),
      ui.el('span.muted', { style: { fontSize: '12px' } }, 'Environment'), envSel,
      ui.button('Calibrate 1 m', { variant: 'ghost', onClick: () => { if (S.ema != null) { S.cal.refRssi = Math.round(S.ema); ui.toast(`Range anchored: ${S.cal.refRssi} dBm = 1 m`); } } }),
      ui.button('Reset survey', { variant: 'ghost', icon: ICON.refresh, onClick: () => { S.survey = []; S.bearing = null; ui.toast('Direction survey cleared'); } })));

  const right = ui.card('Radar', { icon: ICON.target },
    ui.el('div', { style: { display: 'flex', justifyContent: 'center' } }, radar),
    dfText,
    ui.el('div.note', { style: { marginTop: '10px', fontSize: '12px' } },
      'Green ring = estimated range. The green arrow is your live bearing (it appears once you move). As you walk, faint green dots trail your path and the yellow ✕ marks the strength-weighted best guess of where the target is. Range is a rough path-loss estimate — hit “Calibrate 1 m” standing ~1 m away to sharpen it.'));

  requestDraw();
  return ui.el('div.grid.cols-2', { style: { gap: '16px', alignItems: 'start' } }, left, right);
}

// ---------------- live drawing ----------------
function requestDraw() {
  if (!S || S.drawPending) return;
  S.drawPending = true;
  requestAnimationFrame(() => {
    if (!S) return;
    S.drawPending = false;
    updateReadouts();
    drawRadar();
    drawStrip();
  });
}

function updateReadouts() {
  const r = S.refs; if (!r.big) return;
  const fresh = Date.now() - S.lastSeen < 2500;
  const e = S.ema;
  r.big.textContent = e != null ? `${Math.round(e)} dBm` : '— dBm';
  r.big.style.opacity = fresh ? '1' : '0.4';
  if (r.bar) r.bar.style.width = `${Math.round(quality(e) * 100)}%`;
  const d = e != null ? rssiToMeters(e, S.cal) : null;
  r.dist.textContent = d != null ? `~${fmtDist(d)}` : '—';
  r.peak.textContent = S.peak != null ? `${Math.round(S.peak)} dBm` : '—';
  const agoMs = S.lastSeen ? Date.now() - S.lastSeen : null;
  r.age.textContent = agoMs == null ? '—' : agoMs < 1500 ? 'now' : `${(agoMs / 1000).toFixed(0)}s ago`;
  if (r.est) {
    const f = S.fix || currentFix();
    if (S.estLoc && f) { const db = distanceBearing(f, S.estLoc); r.est.textContent = `~${fmtDist(db.dist)} ${bearingToCompass(db.bearing)}`; }
    else r.est.textContent = '\u2014';
  }
  if (r.dfText) {
    if (S.bearing && S.bearing.confidence > 0.15) {
      const b = Math.round(S.bearing.bearing);
      r.dfText.textContent = `Bearing ≈ ${b}° ${bearingToCompass(b)} · confidence ${Math.round(S.bearing.confidence * 100)}%`;
      r.dfText.style.color = 'var(--good, #6e6)';
    } else {
      r.dfText.textContent = geoSupported() ? 'Bearing: walk a few metres to resolve…' : 'Bearing: needs location (unavailable here).';
      r.dfText.style.color = '';
    }
  }
}

function drawRadar() {
  const c = S.rctx; if (!c) return;
  const W = S.radar.width, H = S.radar.height, cx = W / 2, cy = H / 2, R = Math.min(cx, cy) - 18;
  c.clearRect(0, 0, W, H);
  const d = S.ema != null ? rssiToMeters(S.ema, S.cal) : null;
  const maxD = Math.max(5, (d || 10) * 1.6);
  c.strokeStyle = 'rgba(120,180,220,0.25)'; c.fillStyle = 'rgba(150,190,220,0.55)';
  c.lineWidth = 1; c.font = '10px system-ui';
  for (let i = 1; i <= 3; i++) {
    c.beginPath(); c.arc(cx, cy, (R * i) / 3, 0, 7); c.stroke();
    c.fillText(fmtDist((maxD * i) / 3), cx + 3, cy - (R * i) / 3 + 12);
  }
  // crosshair + N marker
  c.strokeStyle = 'rgba(120,180,220,0.15)';
  c.beginPath(); c.moveTo(cx, cy - R); c.lineTo(cx, cy + R); c.moveTo(cx - R, cy); c.lineTo(cx + R, cy); c.stroke();
  c.fillStyle = 'rgba(150,190,220,0.6)'; c.fillText('N', cx - 3, cy - R - 4);

  // target range ring (where the emitter sits, distance-wise)
  if (d != null) {
    const rr = Math.max(4, Math.min(R, (d / maxD) * R));
    c.strokeStyle = 'rgba(110,230,140,0.8)'; c.lineWidth = 2;
    c.beginPath(); c.arc(cx, cy, rr, 0, 7); c.stroke();

    // bearing arrow + blip once movement resolves a direction
    const bb = S.bearing;
    if (bb && bb.confidence > 0.15) {
      const ang = (bb.bearing - 90) * Math.PI / 180; // 0°=N=up
      const len = rr;
      const ex = cx + Math.cos(ang) * len, ey = cy + Math.sin(ang) * len;
      c.strokeStyle = `rgba(110,230,140,${0.4 + bb.confidence * 0.6})`;
      c.lineWidth = 2 + bb.confidence * 3;
      c.beginPath(); c.moveTo(cx, cy); c.lineTo(ex, ey); c.stroke();
      c.fillStyle = '#6ee68c'; c.beginPath(); c.arc(ex, ey, 5, 0, 7); c.fill();
    }
  }
  // breadcrumb trail of recent survey positions + the strength-weighted fox estimate
  const f = S.fix || currentFix();
  if (f && S.survey.length) {
    c.fillStyle = 'rgba(110,230,140,0.22)';
    for (const pt of S.survey.slice(-80)) {
      const db = distanceBearing(f, pt); if (!(db.dist >= 0)) continue;
      const a = (db.bearing - 90) * Math.PI / 180, rr = Math.min(R, (db.dist / maxD) * R);
      c.beginPath(); c.arc(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr, 1.5, 0, 7); c.fill();
    }
  }
  if (f && S.estLoc) {
    const db = distanceBearing(f, S.estLoc);
    const a = (db.bearing - 90) * Math.PI / 180, rr = Math.min(R, (db.dist / maxD) * R);
    const ex = cx + Math.cos(a) * rr, ey = cy + Math.sin(a) * rr;
    c.strokeStyle = '#ffd166'; c.lineWidth = 2;
    c.beginPath(); c.moveTo(ex - 5, ey - 5); c.lineTo(ex + 5, ey + 5); c.moveTo(ex + 5, ey - 5); c.lineTo(ex - 5, ey + 5); c.stroke();
  }
  // you
  c.fillStyle = '#5fd08a'; c.beginPath(); c.arc(cx, cy, 4, 0, 7); c.fill();
}

function drawStrip() {
  const c = S.sctx; if (!c) return;
  const W = S.strip.width, H = S.strip.height;
  c.clearRect(0, 0, W, H);
  const pts = S.samples; if (!pts.length) return;
  const lo = -95, hi = -30;
  const yOf = (r) => H - ((Math.max(lo, Math.min(hi, r)) - lo) / (hi - lo)) * (H - 6) - 3;
  const n = Math.min(pts.length, W);
  const slice = pts.slice(-n);
  // peak line
  if (S.peak != null) {
    c.strokeStyle = 'rgba(110,230,140,0.35)'; c.setLineDash([4, 4]); c.lineWidth = 1;
    c.beginPath(); c.moveTo(0, yOf(S.peak)); c.lineTo(W, yOf(S.peak)); c.stroke(); c.setLineDash([]);
  }
  c.strokeStyle = '#6ee68c'; c.lineWidth = 1.5; c.beginPath();
  slice.forEach((p, i) => {
    const x = (i / Math.max(1, n - 1)) * W, y = yOf(p.rssi);
    i ? c.lineTo(x, y) : c.moveTo(x, y);
  });
  c.stroke();
}
