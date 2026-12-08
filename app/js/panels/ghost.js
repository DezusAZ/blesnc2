// Ghost-Swarm — broadcast PHANTOM drone Remote IDs (the decoy counterpart to
// Sky-Watch). Dual-use, so it's built with rails: it emits generated decoy IDs
// (GHOST-xxxx) around a point you choose — to mask your own drone's Remote ID
// among phantoms, or to red-team a detection deployment you're authorized to
// test. It does NOT impersonate a specific real aircraft. Broadcasting Remote ID
// is regulated (aviation) — you are responsible for the law where you are.
import * as ui from '../ui.js';
import { ICON } from '../icons.js';
import { parseMac, fmtMac, buildBeacon } from './wifi_lib.js';
import { encodeBasicId, encodeLocation, encodeSystem, encodePack, odidVendorIE } from './drone_lib.js';
import { currentFix, startGeo, stopGeo, onGeo } from '../geo.js';

let ctx = null, S = null;

function freshState() {
  return {
    running: false, count: 6, radiusM: 300, gapMs: 250, channel: 6,
    centerMode: 'gps', manualLat: '', manualLon: '',
    phantoms: [], counter: 0, stats: { tx: 0 }, fix: null, offGeo: null,
    content: null, statHost: null,
  };
}

export default {
  id: 'ghost',
  title: 'Ghost-Swarm',
  icon: ICON.ghost,
  subtitle: 'Broadcast phantom drone Remote IDs — decoy chaff (authorized/lawful use only).',
  async mount(root, c) {
    ctx = c; S = freshState();
    const content = ui.el('div'); S.content = content; root.append(content);
    S.offGeo = onGeo((f) => { S.fix = f; }); startGeo();
    render();
  },
  unmount() { stopEngine(); try { S?.offGeo?.(); } catch {} stopGeo(); S = null; ctx = null; },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function center() {
  if (S.centerMode === 'manual') { const lat = parseFloat(S.manualLat), lon = parseFloat(S.manualLon); return Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null; }
  return S.fix || currentFix();
}
function randMac() { const m = new Uint8Array(6); for (let i = 0; i < 6; i++) m[i] = (Math.random() * 256) | 0; m[0] = (m[0] & 0xfc) | 0x02; return m; } // locally-administered unicast
function hex4() { return ((Math.random() * 0x10000) | 0).toString(16).toUpperCase().padStart(4, '0'); }
function offset(c, radiusM) {
  const r = radiusM * Math.sqrt(Math.random()), a = Math.random() * 2 * Math.PI;
  return { lat: c.lat + (r * Math.cos(a)) / 111320, lon: c.lon + (r * Math.sin(a)) / (111320 * Math.cos(c.lat * Math.PI / 180)) };
}
function makePhantoms(c) {
  const arr = [];
  for (let i = 0; i < S.count; i++) {
    const p = offset(c, S.radiusM);
    arr.push({ id: 'GHOST-' + hex4(), mac: randMac(), lat: p.lat, lon: p.lon, alt: 30 + Math.random() * 120, heading: (Math.random() * 360) | 0,
      opLat: c.lat + (Math.random() - 0.5) * 6e-4, opLon: c.lon + (Math.random() - 0.5) * 6e-4,
      dLat: (Math.random() - 0.5) * 2e-5, dLon: (Math.random() - 0.5) * 2e-5 });
  }
  return arr;
}

async function startEngine() {
  if (!S || S.running) return;
  const c = center();
  if (!c) { ctx.toast('Need a center point — enable GPS or enter a manual lat/lon.', 'warn', 6000); return; }
  S.phantoms = makePhantoms(c);
  const myS = S; myS.running = true; render();
  ctx.log('info', `ghost-swarm start — ${myS.count} phantoms`);
  try {
    while (myS.running && S === myS) {
      for (const p of myS.phantoms) {
        if (!(myS.running && S === myS)) break;
        p.lat += p.dLat; p.lon += p.dLon; // gentle drift so they look alive
        const pack = encodePack([encodeBasicId(p.id, 2), encodeLocation(p.lat, p.lon, p.alt, p.heading), encodeSystem(p.opLat, p.opLon)]);
        const frame = Uint8Array.from([...buildBeacon(p.mac, 'RID-' + p.id.slice(6), myS.channel), ...odidVendorIE(pack, myS.counter++ & 0xff)]);
        try { await ctx.device.wifiRawTx(frame, myS.channel); myS.stats.tx++; } catch { /* keep flowing */ }
        renderStats();
        await sleep(myS.gapMs);
      }
    }
  } catch (e) { ctx?.log?.('err', `ghost-swarm: ${e.message}`); }
  finally { try { await ctx?.device?.stopTask?.(); } catch {} myS.running = false; if (S === myS) render(); }
}
function stopEngine() { if (!S) return; S.running = false; try { ctx?.device?.stopTask?.(); } catch {} render(); }

// ============================================================ render =========
function render() {
  const host = ui.clear(S.content);
  const c = center();
  host.append(ui.el('div', {},
    ui.el('div.warn-note', { style: { marginBottom: '14px' } },
      'Transmits phantom Remote ID. Lawful/authorized use only — to mask YOUR OWN drone among decoys, or to test a detection system you are authorized to test. Broadcasting Remote ID is regulated (aviation); do not create false sightings or impersonate real aircraft. You are responsible for local law.'),
    controlsCard(c),
    ui.el('div', { style: { height: '16px' } }),
    listCard(),
  ));
}
function controlsCard(c) {
  const running = S.running;
  const master = ui.button(running ? 'Stop' : 'Broadcast swarm', { variant: running ? 'danger' : 'primary', icon: running ? ICON.stop : ICON.play, onClick: () => (running ? stopEngine() : startEngine()) });
  const modeSel = ui.select([{ value: 'gps', label: 'My GPS location', selected: S.centerMode === 'gps' }, { value: 'manual', label: 'Manual lat/lon', selected: S.centerMode === 'manual' }]);
  modeSel.addEventListener('change', () => { S.centerMode = modeSel.value; render(); });
  const latIn = ui.input({ placeholder: 'lat', value: S.manualLat, style: { width: '110px' } }); latIn.addEventListener('change', () => { S.manualLat = latIn.value; });
  const lonIn = ui.input({ placeholder: 'lon', value: S.manualLon, style: { width: '110px' } }); lonIn.addEventListener('change', () => { S.manualLon = lonIn.value; });
  return ui.card('Decoy swarm', { icon: ICON.ghost, sub: running ? `broadcasting ${S.phantoms.length} phantoms on ch ${S.channel}` : 'idle', actions: master },
    ui.el('div.row', { style: { flexWrap: 'wrap', gap: '20px', alignItems: 'flex-end' } },
      block('Phantoms', num(S.count, 1, 20, (v) => { S.count = v; })),
      block('Radius (m)', num(S.radiusM, 20, 3000, (v) => { S.radiusM = v; })),
      block('Gap (ms)', num(S.gapMs, 60, 2000, (v) => { S.gapMs = v; })),
      block('Channel', num(S.channel, 1, 11, (v) => { S.channel = v; })),
      block('Center', modeSel),
      S.centerMode === 'manual' ? block('Lat / Lon', ui.el('div.row', { style: { gap: '6px' } }, latIn, lonIn)) : null),
    ui.el('div', { style: { marginTop: '12px', fontSize: '12px', color: c ? 'var(--good,#5fd08a)' : 'var(--warn,#e0a03e)' } },
      c ? `Center: ${c.lat.toFixed(5)}, ${c.lon.toFixed(5)}` : 'No center yet — enable GPS or enter a manual lat/lon.'),
    ui.el('div#ghost-stats', { style: { marginTop: '12px' } }, statsRow()));
}
function statsRow() {
  return ui.el('div.grid.cols-3', { style: { gap: '12px' } },
    ui.stat('Phantom beacons', String(S.stats.tx), { kind: 'accent', sub: 'sent' }),
    ui.stat('Swarm size', String(S.phantoms.length || S.count), { sub: 'phantoms' }),
    ui.stat('Channel', String(S.channel), { sub: '2.4 GHz' }));
}
function renderStats() { const el = document.querySelector('#ghost-stats'); if (el) ui.clear(el).append(statsRow()); }
function listCard() {
  if (!S.phantoms.length) return ui.card('Phantoms', { icon: ICON.drone }, ui.el('p.muted', {}, 'Press Broadcast swarm to generate decoys.'));
  return ui.card('Phantoms on air', { icon: ICON.drone, sub: `${S.phantoms.length}` },
    ui.table([
      { label: 'Decoy ID', cell: (p) => ui.el('span.mono', { style: { fontSize: '12px' } }, p.id) },
      { label: 'MAC', cell: (p) => ui.el('span.mono.muted', { style: { fontSize: '11px' } }, fmtMac(p.mac)) },
      { label: 'Position', cell: (p) => ui.el('span.mono', { style: { fontSize: '11px' } }, `${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}`) },
      { label: 'Alt', align: 'right', width: '60px', cell: (p) => ui.el('span.muted', {}, `${Math.round(p.alt)}m`) },
    ], S.phantoms, { empty: 'none' }));
}
function block(label, node) { return ui.el('div', {}, ui.el('div.muted', { style: { fontSize: '11px', textTransform: 'uppercase', letterSpacing: '.5px', marginBottom: '6px' } }, label), node); }
function num(value, min, max, onChange) {
  const inp = ui.input({ type: 'number', value, min, max, style: { width: '90px' } });
  inp.addEventListener('change', () => { let v = Number(inp.value); if (!Number.isFinite(v)) v = value; v = Math.max(min, Math.min(max, v)); inp.value = v; onChange(v); });
  return inp;
}
