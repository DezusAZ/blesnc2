// Tag ID — a dedicated census + field guide of nearby item-finder trackers.
// Where Tag-Sweep answers "is one FOLLOWING me?" and Tag Chirp makes one beep,
// this panel answers "WHAT trackers are around me, and which kind is each?" It
// scans continuously and identifies every tracker it can — Apple AirTag / Find My,
// Samsung SmartTag, Tile, Chipolo, Pebblebee, the Google Find My Device network,
// and generic DULT tags — grouped by brand, with the model and the signature that
// matched. A built-in field guide lists every type we know, so the space is
// populated even before anything is in range. Authorized use only.
import * as ui from '../ui.js';
import { ICON } from '../icons.js';
import { classifyTracker, TRACKER_GUIDE } from './tracker_lib.js';
import { playSound } from './findmy_sound.js';

const CONF_COLOR = { confirmed: 'bad', likely: 'warn', possible: 'neutral' };
// Display order + label for each ecosystem.
const CATS = [
  ['apple', 'Apple AirTag / Find My'],
  ['samsung', 'Samsung SmartTag'],
  ['tile', 'Tile'],
  ['google', 'Google Find My Device'],
  ['chipolo', 'Chipolo'],
  ['pebblebee', 'Pebblebee'],
  ['dult', 'DULT tracker'],
  ['other', 'Other / unidentified'],
];
const CAT_LABEL = Object.fromEntries(CATS.map(([k, l]) => [k, l]));

let ctx = null, S = null;

function freshState() {
  return { running: false, ringing: null, showAll: false, hits: new Map(), content: null, drawPending: false, stats: { seen: 0 } };
}

export default {
  id: 'tagid',
  title: 'Tag ID',
  icon: ICON.tag,
  subtitle: 'Identify every nearby tracker — AirTag, SmartTag, Tile, Chipolo, Pebblebee, Google Find My & more.',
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
async function startEngine() {
  if (!S || S.running || S.ringing) return;
  const myS = S; myS.running = true; render();
  ctx.log('info', 'tag-id scan start');
  try {
    while (myS.running && S === myS) {
      try { await ctx.device.bleScan({ durationMs: 5000 }, (d) => onDevice(d)); }
      catch (e) { ctx.log('err', `ble: ${e.message}`); await idle(800); }
      await idle(300);
    }
  } catch (e) { ctx?.log?.('err', `tag-id: ${e.message}`); }
  finally { try { await ctx?.device?.stopTask?.(); } catch {} myS.running = false; if (S === myS) render(); }
}
function stopEngine() { if (!S) return; S.running = false; try { ctx?.device?.stopTask?.(); } catch {} }

function onDevice(d) {
  if (!S) return;
  S.stats.seen++;
  const verdict = classifyTracker(toObs(d));
  if (!verdict && !S.showAll) return;
  const key = String(d.address).toLowerCase();
  const now = Date.now();
  const rec = S.hits.get(key) || { mac: key, first: now, count: 0, category: 'other', brand: 'Unknown device', confidence: null, ringable: false };
  rec.count++; rec.last = now; rec.rssi = d.rssi;
  if (d.name) rec.name = d.name;
  rec.addrType = (d.addr_type === 1 || d.addr_type === 3) ? 1 : 0;
  if (verdict) { rec.brand = verdict.brand; rec.model = verdict.model; rec.category = verdict.category; rec.confidence = verdict.confidence; rec.why = verdict.why; rec.ringable = verdict.ringable; rec.tracker = true; }
  S.hits.set(key, rec);
  scheduleDraw();
}

// Pull company id / name / service uuids (16- and 128-bit) / raw advert bytes
// from whatever fields the firmware attaches to a scan hit.
function toObs(d) {
  const obs = { mac: d.address, company_id: d.company_id, name: d.name };
  const svc = [], svc128 = [];
  for (const [k, val] of Object.entries(d)) {
    if (/uuid|service|svc/i.test(k)) (Array.isArray(val) ? val : [val]).forEach((u) => {
      const n = uuid16(u); if (n != null) { svc.push(n); return; }
      if (typeof u === 'string' && /^[0-9a-f-]{36}$/i.test(u)) svc128.push(u.toLowerCase());
    });
    if (/mfg|manufactur|adv|raw|payload|data/i.test(k) && (typeof val === 'string' || Array.isArray(val))) { const b = toBytes(val); if (b && b.length) obs.raw = b; }
  }
  if (svc.length) obs.svcUuids = svc;
  if (svc128.length) obs.svcUuids128 = svc128;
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

// ----------------------------------------------------------------- render ----
function render() {
  const host = ui.clear(S.content);
  host.append(ui.el('div', {},
    ui.el('div.warn-note', { style: { marginBottom: '14px' } },
      'Identifies nearby item-finder tags by their BLE signature. Service UUIDs give a positive ID; where the firmware only exposes the company ID, a nameless Apple beacon is flagged ', ui.el('b', {}, '“possible”'), ' (most are AirTags). Passive listening — ring is active. Authorized use only.'),
    controlsCard(),
    ui.el('div', { style: { height: '16px' } }),
    resultsHost(),
    ui.el('div', { style: { height: '16px' } }),
    guideCard(),
  ));
}

function controlsCard() {
  const running = S.running, busy = !!S.ringing;
  const master = ui.button(running ? 'Stop' : 'Scan', { variant: running ? 'danger' : 'primary', icon: running ? ICON.stop : ICON.search, onClick: () => { if (running) { stopEngine(); render(); } else startEngine(); } });
  if (busy) master.disabled = true;
  return ui.card('Scan', { icon: ICON.tag, sub: running ? 'listening…' : (S.ringing ? 'ringing…' : 'idle'), actions: [
    master,
    ui.button('Clear', { variant: 'ghost', size: 'sm', icon: ICON.trash, onClick: () => { S.hits.clear(); render(); } }),
  ] },
    ui.el('div.row', { style: { flexWrap: 'wrap', gap: '18px', alignItems: 'center' } },
      ui.toggle('Show all BLE devices', S.showAll, (v) => { S.showAll = v; if (!v) for (const [k, r] of S.hits) if (!r.tracker) S.hits.delete(k); render(); })),
  );
}

function summaryChips() {
  const counts = {}; let ids = 0;
  for (const r of S.hits.values()) if (r.tracker) { counts[r.category] = (counts[r.category] || 0) + 1; ids++; }
  const keys = CATS.map(([k]) => k).filter((k) => counts[k]);
  return ui.el('div.row', { style: { flexWrap: 'wrap', gap: '8px', marginBottom: keys.length ? '14px' : '0', alignItems: 'center' } },
    ui.el('span', { style: { fontSize: '12.5px', fontWeight: '600' } }, `${ids} tracker${ids === 1 ? '' : 's'} identified`),
    ui.el('span.muted', { style: { fontSize: '12px' } }, `· ${S.stats.seen} scanned`),
    ...keys.map((k) => ui.badge(`${CAT_LABEL[k]} · ${counts[k]}`, k === 'apple' || k === 'samsung' || k === 'tile' ? 'warn' : 'neutral')));
}

function resultsHost() {
  const host = ui.el('div#tagid-results');
  drawResults(host);
  return host;
}

function drawResults(host) {
  ui.clear(host);
  host.append(summaryChips());
  const groups = new Map();
  for (const r of S.hits.values()) { if (!r.tracker && !S.showAll) continue; const c = r.category || 'other'; (groups.get(c) || groups.set(c, []).get(c)).push(r); }
  const present = CATS.map(([k]) => k).filter((k) => groups.has(k));
  if (!present.length) {
    host.append(ui.empty(ICON.tag, S.running ? 'Scanning…' : 'No trackers yet', S.running ? 'Walk around a space; identified tags appear here grouped by brand.' : 'Press Scan. Known tracker types are listed in the field guide below.'));
    return;
  }
  for (const cat of present) {
    const rows = groups.get(cat).sort((a, b) => (b.rssi ?? -999) - (a.rssi ?? -999));
    host.append(ui.card(CAT_LABEL[cat], { icon: ICON.tag, sub: `${rows.length} seen` },
      ui.table([
        { label: 'Device', cell: (r) => ui.el('div', {},
          ui.el('div', { style: { fontSize: '13px', fontWeight: '600' } }, r.model || r.name || r.brand),
          ui.el('div.mono.muted', { style: { fontSize: '11px' } }, r.mac)) },
        { label: 'ID', cell: (r) => ui.el('div', {},
          r.confidence ? ui.badge(r.confidence, CONF_COLOR[r.confidence]) : ui.badge('BLE', 'neutral'),
          r.why ? ui.el('div.muted', { style: { fontSize: '11px', marginTop: '4px' } }, r.why) : null) },
        { label: 'Seen', width: '58px', align: 'right', cell: (r) => ui.el('span.muted', { style: { fontSize: '12px' } }, `${r.count}×`) },
        { label: 'Sig', width: '54px', align: 'right', cell: (r) => ui.rssiMeter(r.rssi) },
        { label: '', width: '84px', align: 'right', cell: (r) => {
          if (!r.ringable) return null;
          const b = ui.button(S.ringing === r.mac ? 'Ringing…' : 'Ring', { variant: 'ghost', size: 'sm', icon: ICON.bell, onClick: () => ringRow(r) });
          if (S.ringing) b.disabled = true;
          return b;
        } },
      ], rows, { empty: '' })));
  }
}

function guideCard() {
  return ui.card('Field guide — known tracker types', { icon: ICON.info, sub: `${TRACKER_GUIDE.length} families` },
    ui.el('div', {}, ...TRACKER_GUIDE.map((g) => ui.el('div', { style: { padding: '10px 0', borderBottom: '1px solid var(--edge-soft)' } },
      ui.el('div.row', { style: { gap: '8px', alignItems: 'center', flexWrap: 'wrap' } },
        ui.el('span', { style: { fontWeight: '600', fontSize: '13px' } }, g.brand),
        g.ringable ? ui.badge('ringable', 'good') : ui.badge('detect-only', 'neutral')),
      ui.el('div.muted', { style: { fontSize: '12px', marginTop: '4px' } }, g.blurb)))));
}

function scheduleDraw() {
  if (!S || S.drawPending) return; S.drawPending = true;
  requestAnimationFrame(() => { if (!S) return; S.drawPending = false; const h = document.querySelector('#tagid-results'); if (h) drawResults(h); });
}
