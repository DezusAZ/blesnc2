// Watchlist — tag any device and get alerted when it comes near. Give a scanned
// device (or a manual rule: address / name / company ID / service UUID) a label,
// a proximity threshold and an alert, and the Nano watches for it on every sweep:
// when a watched device is detected near you it beeps, toasts, and logs to the
// session recorder. Useful for counter-stalking (a specific tracker that keeps
// coming back), keeping tabs on your own gear, or flagging anything suspicious.
// The whole list lives in this browser. Authorized use only.
import * as ui from '../ui.js';
import { ICON } from '../icons.js';
import * as recorder from '../recorder.js';
import {
  MATCH_TYPES, PROXIMITY, DEFAULT_THRESHOLD, ABSENT_MS,
  firstMatch, shouldAlert, newId, ruleLabel, normMac, parseU16,
} from './watch_lib.js';

const LS_KEY = 'blesnc2_watchlist_v1';
const TYPE_LABEL = { mac: 'Address (MAC)', name: 'Name contains', company: 'Company ID', service: 'Service UUID' };
let ctx = null, S = null;

function load() { try { const v = JSON.parse(localStorage.getItem(LS_KEY)); return Array.isArray(v) ? v : []; } catch { return []; } }
function persist() { try { localStorage.setItem(LS_KEY, JSON.stringify(S.entries)); } catch {} }

function freshState() {
  return { running: false, audio: true, ac: null, entries: load(), rt: new Map(), recent: new Map(), content: null, drawPending: false, stats: { seen: 0 } };
}

export default {
  id: 'watch',
  title: 'Watchlist',
  icon: ICON.pin,
  subtitle: 'Tag any device and get alerted when it comes near — a specific tracker, your own gear, or anything you flag.',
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
  if (!S || S.running) return;
  const myS = S; myS.running = true; ensureAudio(); render();
  ctx.log('info', 'watchlist scan start');
  try {
    while (myS.running && S === myS) {
      try { await ctx.device.bleScan({ durationMs: 5000 }, (d) => onDevice(d)); }
      catch (e) { ctx.log('err', `ble: ${e.message}`); await idle(800); }
      await idle(300);
    }
  } catch (e) { ctx?.log?.('err', `watchlist: ${e.message}`); }
  finally { try { await ctx?.device?.stopTask?.(); } catch {} myS.running = false; if (S === myS) render(); }
}
function stopEngine() { if (!S) return; S.running = false; try { ctx?.device?.stopTask?.(); } catch {} render(); }

function onDevice(d) {
  if (!S || !S.running || !d.address) return;
  S.stats.seen++;
  const obs = toObs(d);
  const key = normMac(d.address);
  const prev = S.recent.get(key) || {};
  S.recent.set(key, { address: d.address, name: d.name || prev.name, company_id: d.company_id ?? prev.company_id, svcUuids: obs.svcUuids || prev.svcUuids, rssi: d.rssi, last: Date.now() });

  const entry = firstMatch(obs, S.entries);
  if (entry) {
    const now = Date.now();
    const rt = S.rt.get(entry.id) || {};
    if (shouldAlert(entry, rt, d.rssi, now)) { fireAlert(entry, d.rssi); rt.lastAlert = now; }
    rt.lastSeen = now; rt.rssi = d.rssi;
    S.rt.set(entry.id, rt);
  }
  scheduleDraw();
}

function fireAlert(entry, rssi) {
  beep();
  ctx.toast(`\u{1F514} ${entry.label} is near (${rssi} dBm)`, 'error', 6000);
  ctx.log('evt', `watch alert: ${entry.label} @ ${rssi} dBm`);
  recorder.notify({ source: 'watch', kind: 'proximity', severity: 'alert', title: `${entry.label} nearby`, detail: `${ruleLabel(entry)} · ${rssi} dBm`, id: entry.id });
}

function toObs(d) {
  const obs = { address: d.address, name: d.name, company_id: d.company_id };
  const svc = [];
  for (const [k, val] of Object.entries(d)) {
    if (/uuid|service|svc/i.test(k)) (Array.isArray(val) ? val : [val]).forEach((u) => { const n = uuid16(u); if (n != null) svc.push(n); });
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

function ensureAudio() { if (!S.audio) return; try { const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return; if (!S.ac) S.ac = new AC(); if (S.ac.state === 'suspended') S.ac.resume(); } catch {} }
function beep() { if (!S.audio || !S.ac) return; try { const t = S.ac.currentTime; for (let i = 0; i < 2; i++) { const o = S.ac.createOscillator(), g = S.ac.createGain(); o.type = 'sine'; o.frequency.value = 880 + i * 220; o.connect(g); g.connect(S.ac.destination); g.gain.setValueAtTime(0.08, t + i * 0.18); g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.18 + 0.16); o.start(t + i * 0.18); o.stop(t + i * 0.18 + 0.17); } } catch {} }

// --------------------------------------------------------------- watchlist ---
function upsert(entry) {
  const i = S.entries.findIndex((e) => e.id === entry.id);
  if (i >= 0) S.entries[i] = entry; else S.entries.push(entry);
  persist(); render();
}
function removeEntry(id) { S.entries = S.entries.filter((e) => e.id !== id); S.rt.delete(id); persist(); render(); }

function presentOf(entry) {
  const rt = S.rt.get(entry.id);
  if (rt && rt.lastSeen && (Date.now() - rt.lastSeen) < ABSENT_MS) return rt;
  return null;
}

// --------------------------------------------------------------- add/edit ----
function openForm(existing, prefill) {
  const e = existing || Object.assign({ matchType: 'mac', matchValue: '', label: '', category: '', rssiThreshold: DEFAULT_THRESHOLD, alertOn: true, note: '' }, prefill || {});
  const label = ui.input({ value: e.label, placeholder: 'e.g. Stalker tag, My headphones' });
  const typeSel = ui.select(MATCH_TYPES.map((t) => ({ value: t, label: TYPE_LABEL[t], selected: e.matchType === t })));
  const valInput = ui.input({ value: e.matchValue, placeholder: 'AA:BB:CC:DD:EE:FF', style: { fontFamily: 'var(--mono, monospace)' } });
  const cat = ui.input({ value: e.category, placeholder: 'optional tag, e.g. suspicious' });
  const prox = ui.select(PROXIMITY.map((p) => ({ value: p.value, label: p.label, selected: Number(e.rssiThreshold) === p.value })));
  let alertOn = e.alertOn !== false;
  const hint = ui.el('div.muted', { style: { fontSize: '11px', marginTop: '4px' } }, '');
  const updateHint = () => { hint.textContent = { mac: 'Exact device address.', name: 'Matches if the advertised name contains this text.', company: 'BLE SIG company ID, hex (e.g. 0x004C = Apple).', service: 'Advertised 16-bit service UUID, hex (e.g. 0xFD5A).' }[typeSel.value]; valInput.placeholder = { mac: 'AA:BB:CC:DD:EE:FF', name: 'Tile', company: '0x004C', service: '0xFD5A' }[typeSel.value]; };
  typeSel.addEventListener('change', updateHint); updateHint();

  const dlg = ui.modal({
    title: existing ? 'Edit watch' : 'Add to watchlist',
    body: ui.el('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
      ui.field('Label', label),
      ui.el('div.row', { style: { gap: '10px', flexWrap: 'wrap' } },
        ui.el('div', { style: { minWidth: '170px' } }, ui.field('Match on', typeSel)),
        ui.el('div', { style: { flex: '1', minWidth: '180px' } }, ui.field('Value', valInput))),
      hint,
      ui.el('div.row', { style: { gap: '10px', flexWrap: 'wrap' } },
        ui.el('div', { style: { flex: '1', minWidth: '150px' } }, ui.field('Alert proximity', prox)),
        ui.el('div', { style: { minWidth: '150px' } }, ui.field('Category', cat))),
      ui.toggle('Alert when near', alertOn, (v) => alertOn = v),
    ),
    actions: [
      ui.button('Cancel', { variant: 'ghost', onClick: () => dlg.close() }),
      ui.button(existing ? 'Save' : 'Add', { variant: 'primary', icon: ICON.check, onClick: () => {
        const lbl = (label.value || '').trim();
        const val = (valInput.value || '').trim();
        if (!val) return ui.toast('Enter a value to match', 'warn');
        if (typeSel.value === 'mac' && !/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(val)) return ui.toast('MAC must look like AA:BB:CC:DD:EE:FF', 'warn');
        if ((typeSel.value === 'company' || typeSel.value === 'service') && parseU16(val) == null) return ui.toast('Enter a hex value like 0x004C', 'warn');
        const entry = {
          id: existing ? existing.id : newId(),
          label: lbl || ruleLabel({ matchType: typeSel.value, matchValue: val }),
          matchType: typeSel.value, matchValue: val,
          category: (cat.value || '').trim(),
          rssiThreshold: Number(prox.value),
          alertOn, note: e.note || '',
          createdAt: existing ? existing.createdAt : Date.now(),
        };
        upsert(entry); dlg.close();
      } }),
    ],
  });
}

// ----------------------------------------------------------------- render ----
function render() {
  const host = ui.clear(S.content);
  host.append(ui.el('div', {},
    ui.el('div.warn-note', { style: { marginBottom: '14px' } },
      'Alerts fire when a ', ui.el('b', {}, 'watched'), ' device is detected near you (by the proximity you set). Passive BLE listening; the whole list stays in this browser. Authorized use only.'),
    controlsCard(),
    ui.el('div', { style: { height: '16px' } }),
    watchlistCard(),
    ui.el('div', { style: { height: '16px' } }),
    addFromScanCard(),
  ));
}

function controlsCard() {
  const running = S.running;
  const master = ui.button(running ? 'Stop' : 'Start watching', { variant: running ? 'danger' : 'primary', icon: running ? ICON.stop : ICON.play, onClick: () => (running ? stopEngine() : startEngine()) });
  const present = S.entries.filter((e) => presentOf(e)).length;
  return ui.card('Watch', { icon: ICON.pin, sub: running ? 'scanning…' : 'idle', actions: [
    master,
    ui.button('Add rule', { variant: 'ghost', size: 'sm', icon: ICON.target, onClick: () => openForm(null) }),
  ] },
    ui.el('div.row', { style: { flexWrap: 'wrap', gap: '18px', alignItems: 'center' } },
      ui.toggle('Audio alert', S.audio, (v) => { S.audio = v; if (v) ensureAudio(); }),
      ui.button('Enable notifications', { variant: 'ghost', size: 'sm', icon: ICON.bell, onClick: async () => { const ok = await recorder.enableNotifications(); ui.toast(ok ? 'Browser notifications on' : 'Notifications unavailable / denied', ok ? 'success' : 'warn'); } }),
      ui.el('div.muted', { style: { fontSize: '12px' } }, `${S.entries.length} watched · ${present} present · ${S.stats.seen} scanned`)),
  );
}

function watchlistCard() {
  const host = ui.el('div#watch-list'); drawList(host);
  return ui.card('Watched devices', { icon: ICON.shield, sub: `${S.entries.length} rule${S.entries.length === 1 ? '' : 's'}` }, host);
}
function drawList(host) {
  ui.clear(host).append(ui.table([
    { label: '', width: '92px', cell: (e) => { const rt = presentOf(e); return rt ? ui.badge(`NEAR ${rt.rssi}`, 'bad') : ui.badge('away', 'neutral'); } },
    { label: 'Label', cell: (e) => ui.el('div', {},
      ui.el('div', { style: { fontSize: '13px', fontWeight: '600' } }, e.label),
      ui.el('div.mono.muted', { style: { fontSize: '11px' } }, ruleLabel(e) + (e.category ? `  ·  ${e.category}` : ''))) },
    { label: 'Proximity', width: '120px', cell: (e) => ui.el('span.muted', { style: { fontSize: '12px' } }, (PROXIMITY.find((p) => p.value === Number(e.rssiThreshold)) || {}).label || 'Any') },
    { label: 'Alert', width: '54px', align: 'center', cell: (e) => e.alertOn === false ? ui.el('span.muted', {}, 'off') : ui.el('span', {}, '\u{1F514}') },
    { label: '', width: '96px', align: 'right', cell: (e) => ui.el('div.row.gap-sm', { style: { justifyContent: 'flex-end' } },
      ui.button('Edit', { variant: 'ghost', size: 'sm', onClick: () => openForm(e) }),
      ui.button('', { variant: 'ghost', size: 'sm', icon: ICON.trash, onClick: () => removeEntry(e.id) })) },
  ], S.entries, { empty: 'No watched devices yet. Add a rule, or add one from the scan below.' }));
}

function addFromScanCard() {
  const host = ui.el('div#watch-recent'); drawRecent(host);
  return ui.card('Add from scan', { icon: ICON.search, sub: S.running ? 'live' : 'start watching to populate' , actions: [
    ui.button('Clear', { variant: 'ghost', size: 'sm', icon: ICON.trash, onClick: () => { S.recent.clear(); render(); } }),
  ] }, host);
}
function drawRecent(host) {
  const now = Date.now();
  const rows = [...S.recent.values()]
    .filter((d) => !S.entries.some((e) => e.matchType === 'mac' && normMac(e.matchValue) === normMac(d.address)))
    .sort((a, b) => (b.rssi ?? -999) - (a.rssi ?? -999)).slice(0, 40);
  ui.clear(host).append(ui.table([
    { label: 'Device', cell: (d) => ui.el('div', {},
      ui.el('div', { style: { fontSize: '13px', fontWeight: '600' } }, d.name || '(no name)'),
      ui.el('div.mono.muted', { style: { fontSize: '11px' } }, d.address + (d.company_id != null ? `  ·  0x${d.company_id.toString(16).padStart(4, '0')}` : ''))) },
    { label: 'Sig', width: '54px', align: 'right', cell: (d) => ui.rssiMeter(d.rssi) },
    { label: '', width: '86px', align: 'right', cell: (d) => ui.button('Watch', { variant: 'ghost', size: 'sm', icon: ICON.pin, onClick: () => openForm(null, { matchType: 'mac', matchValue: d.address, label: d.name || d.address }) }) },
  ], rows, { empty: S.running ? 'Scanning… nearby devices will appear here.' : 'Press Start watching to list nearby devices.' }));
}

function scheduleDraw() {
  if (!S || S.drawPending) return; S.drawPending = true;
  requestAnimationFrame(() => { if (!S) return; S.drawPending = false; const l = document.querySelector('#watch-list'); if (l) drawList(l); const r = document.querySelector('#watch-recent'); if (r) drawRecent(r); });
}
