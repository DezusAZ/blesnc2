// Tracker Poisoner — counter-surveillance chaff for the roving RF fingerprinting
// sensors deployed alongside ALPR / "Flock" cameras (they track people by the
// MAC/OUI of the wireless devices they carry, and group devices moving together
// into one "radio identity").
//
// Keeps an always-growing pool of REAL nearby devices seen while you travel
// (BLE adverts, Wi-Fi APs, and Wi-Fi CLIENTS via probe-request harvest), then
// broadcasts convincing phantoms so a sensor can't separate your real devices
// from noise.
//
// Convincing is the point: a bare random MAC with no payload is (a) invisible in
// a phone's Bluetooth settings and (b) obvious garbage to a real scanner. So a
// phantom clones a real observed device's IDENTITY — vendor OUI + name +
// manufacturer data — and only changes the address. Two sources:
//   • SCRAMBLE (default): real OUI + real name/mfg, randomized device half.
//   • REPLAY (secondary): the exact real device (MAC + name + mfg) from the pool.
// One shared 2.4 GHz radio, so the engine time-slices: discover burst → chaff
// burst, looping. BLE phantoms advertise one-at-a-time for a full dwell so a
// phone/scanner actually catches them; Wi-Fi phantoms (probe reqs + beacons)
// blast fast.
//
// Defensive / privacy use on hardware you own, in unlicensed spectrum.
import * as ui from '../ui.js';
import { ICON } from '../icons.js';
import {
  parseMac, fmtMac, scrambleMac, buildProbeReq, buildBeacon,
  parseFrame, mgmtSubtype, FILTER_PRESETS, ssidFromFrame,
} from './wifi_lib.js';

const LS_KEY = 'bleshark_poison_pool_v1';
const MAX_POOL = 4000;
const WIFI_CHANNELS = [1, 6, 11];

// Fallback identities so chaff is convincing before the live pool fills. Real
// vendor OUI prefixes + plausible product names + BLE company IDs. Approximate
// pairings — good enough that a passive sensor sees a coherent "real" device.
const SEED_DEVICES = [
  { name: 'AirPods Pro', oui: '3c:15:c2', company: 0x004c, svc: '' },
  { name: 'AirPods', oui: 'a4:83:e7', company: 0x004c, svc: '' },
  { name: 'Apple Watch', oui: 'f0:18:98', company: 0x004c, svc: '180f' },
  { name: 'Galaxy Buds2', oui: '5c:0a:5b', company: 0x0075, svc: '' },
  { name: 'Galaxy Watch', oui: '8c:77:12', company: 0x0075, svc: '180f' },
  { name: 'Pixel Buds', oui: '3c:5a:b4', company: 0x00e0, svc: '' },
  { name: 'Nest', oui: 'f4:f5:e8', company: 0x00e0, svc: '' },
  { name: 'Surface Earbuds', oui: '28:18:78', company: 0x0006, svc: '' },
  { name: 'Mi Band', oui: '24:6f:28', company: 0x0157, svc: '180f' },
  { name: 'BT Speaker', oui: '7c:b0:c2', company: 0x00a9, svc: '' },
];
// Extremely common SSIDs — for phantom beacons and wildcard probe fallback.
const SEED_SSIDS = ['xfinitywifi', 'NETGEAR', 'ATT-WiFi', 'linksys', 'TP-Link_Guest', 'HOME-2G', 'CoffeeShop', 'eduroam', 'Xfinity Mobile'];

let ctx = null;
let S = null;

function freshState() {
  return {
    pool: loadPool(),            // { ble:{mac:rec}, wifi:{mac:rec} }
    running: false,
    discovery: true,
    chaff: true,
    bands: { ble: true, wifi: true },
    mode: 'scramble',            // 'scramble' | 'replay'
    harvestProbes: true,         // Wi-Fi: capture real client probe requests
    clusterSize: 6,              // Wi-Fi frames per iteration
    bleDwellMs: 1500,            // how long each BLE phantom advertises
    chaffBurstMs: 12000,
    discBleMs: 4000,
    probeHarvestMs: 3000,
    chIdx: 0,
    currentBle: null,            // phantom currently on air (for verification)
    stats: { txBle: 0, txWifi: 0, cycles: 0 },
    poolDrawPending: false,
    content: null,
  };
}

export default {
  id: 'poison',
  title: 'Poisoner',
  icon: ICON.ghost,
  subtitle: 'Anti-fingerprinting chaff — flood convincing phantom BLE/Wi-Fi devices so trackers can\'t pick out your real ones.',

  async mount(root, c) {
    ctx = c;
    S = freshState();
    const content = ui.el('div', { style: { position: 'relative' } }); // anchor for the drifting ghost
    S.content = content;
    root.append(content);
    render();
  },

  unmount() {
    stopEngine();
    savePool();
    // Do NOT null S/ctx: an in-flight engine loop still reads them as it unwinds.
    // The next mount() reassigns both; the loop's `S === myS` guard stops an old
    // loop from driving a fresh mount.
  },
};

// ============================================================ pool store =====
function loadPool() {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_KEY) || '{}');
    return { ble: raw.ble || {}, wifi: raw.wifi || {} };
  } catch { return { ble: {}, wifi: {} }; }
}
function savePool() { try { localStorage.setItem(LS_KEY, JSON.stringify(S.pool)); } catch {} }
function poolSize(band) { return Object.keys(S.pool[band]).length; }

function addToPool(band, mac, extra = {}) {
  if (!mac) return;
  const key = String(mac).toLowerCase();
  if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(key)) return;
  const store = S.pool[band];
  const now = Date.now();
  const rec = store[key];
  if (rec) {
    rec.seen++; rec.last = now;
    if (extra.rssi != null) rec.rssi = extra.rssi;
    if (extra.name) rec.name = extra.name;
    if (extra.vendor) rec.vendor = extra.vendor;
    if (extra.company_id != null) rec.company_id = extra.company_id;
    if (extra.ssid) rec.ssid = extra.ssid;
    if (extra.kind) rec.kind = extra.kind;
  } else {
    store[key] = { mac: key, oui: key.slice(0, 8), seen: 1, last: now, ...extra };
    if (Object.keys(store).length > MAX_POOL) prune(band);
  }
  schedulePoolDraw();
}
function prune(band) {
  const store = S.pool[band];
  const entries = Object.values(store).sort((a, b) => a.last - b.last);
  for (const e of entries.slice(0, entries.length - MAX_POOL)) delete store[e.mac];
}
function addBle(d) {
  addToPool('ble', d.address, {
    rssi: d.rssi, name: d.name || null,
    vendor: d.vendor || d.company || null,
    company_id: d.company_id != null ? d.company_id : null,
    kind: 'ble',
  });
}
function addWifiAp(n) { addToPool('wifi', n.bssid, { rssi: n.rssi, ssid: n.ssid || null, vendor: n.vendor || null, kind: 'ap' }); }

// ============================================================ engine =========
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Interruptible wait — bails promptly when the engine is stopped/torn down.
async function idle(ms) {
  const step = 150;
  for (let left = ms; left > 0 && S && S.running; left -= step) await sleep(Math.min(step, left));
}

async function startEngine() {
  if (!S || S.running) return;
  if (!S.discovery && !S.chaff) { ctx.toast('Enable Discovery and/or Broadcast first.', 'warn'); return; }
  const myS = S;
  myS.running = true;
  render();
  ctx.log('info', `poisoner start — bands:${bandLabel()} mode:${myS.mode} disc:${myS.discovery} chaff:${myS.chaff}`);
  try {
    while (myS.running && S === myS) {
      if (myS.discovery && anyBand()) await discoverBurst();
      if (!(myS.running && S === myS)) break;
      if (myS.chaff && anyBand()) await chaffBurst();
      else if (!myS.discovery) await sleep(400);
      myS.stats.cycles++;
      savePool();
    }
  } catch (e) {
    ctx?.log?.('err', `poisoner: ${e.message}`);
  } finally {
    try { await ctx?.device?.stopTask?.(); } catch {}
    myS.running = false;
    myS.currentBle = null;
    if (S === myS) { savePool(); render(); }
  }
}

function stopEngine() {
  if (!S) return;
  S.running = false;
  S.currentBle = null;
  render();
  try { ctx?.device?.stopTask?.(); } catch {}
}

async function discoverBurst() {
  try {
    if (S.bands.ble) await ctx.device.bleScan({ durationMs: S.discBleMs }, (d) => addBle(d));
    if (S.running && S.bands.wifi) await ctx.device.wifiScan({}, (n) => addWifiAp(n));
    if (S.running && S.bands.wifi && S.harvestProbes) await harvestProbes(S.probeHarvestMs);
  } catch (e) { ctx.log('err', `discover: ${e.message}`); await sleep(800); }
  renderStats();
}

// Listen for real client probe requests and pool their source MAC + probed SSID.
async function harvestProbes(ms) {
  const off = ctx.device.onWifiFrame((payload) => {
    try {
      const fr = parseFrame(payload.subarray(6));
      if (fr && fr.ftype === 0 && fr.subtype === mgmtSubtype.PROBE_REQ) {
        addToPool('wifi', fmtMac(fr.station), { kind: 'client', ssid: ssidFromFrame(fr) || null });
      }
    } catch {}
  });
  try {
    const ch = WIFI_CHANNELS[S.chIdx++ % WIFI_CHANNELS.length];
    await ctx.device.wifiMonitorStart(ch, FILTER_PRESETS['probe-req']());
    ctx.log('info', `probe harvest ch${ch} ${ms}ms`);
    await idle(ms);
  } catch (e) { ctx.log('err', `harvest: ${e.message}`); }
  finally { off(); try { await ctx.device.stopTask(); } catch {} }
}

async function chaffBurst() {
  const end = Date.now() + S.chaffBurstMs;
  while (S.running && S.chaff && Date.now() < end) {
    // Wi-Fi: fast burst of phantom frames (probe reqs from phantom clients,
    // beacons from phantom APs). Instantaneous, so cluster them.
    if (S.bands.wifi) {
      for (let i = 0; i < S.clusterSize && S.running; i++) {
        try {
          const src = parseMac(nextWifiMac());
          const ch = WIFI_CHANNELS[S.chIdx++ % WIFI_CHANNELS.length];
          const asAp = (S.chIdx & 1) === 0;
          const frame = asAp ? buildBeacon(src, pickSsid(), ch) : buildProbeReq(src, (S.chIdx & 2) ? pickSsid() : '');
          await ctx.device.wifiRawTx(frame, ch);
          S.stats.txWifi++;
        } catch { /* keep flowing */ }
      }
      renderStats();
    }
    // BLE: advertise ONE realistic phantom for a full dwell so it's discoverable.
    if (S.bands.ble) {
      const p = nextBlePhantom();
      if (p) {
        S.currentBle = p;
        try {
          const spec = { mac: p.mac, connectable: true, interval_ms: 100, duration_ms: S.bleDwellMs + 300 };
          if (p.name) spec.name = p.name;
          if (p.mfg) spec.mfg = p.mfg;
          if (p.svc) spec.service_uuid = p.svc;
          await ctx.device.bleAdv(spec);
          S.stats.txBle++;
        } catch { /* keep flowing */ }
        renderStats();
        await idle(S.bleDwellMs);
      } else { await idle(400); }
    } else {
      await idle(500); // wifi-only pacing
    }
  }
  S.currentBle = null;
  try { await ctx.device.stopTask(); } catch {} // free the radio before next discover
  renderStats();
}

// ---- phantom identity generation ----
function nextBlePhantom() {
  const named = Object.values(S.pool.ble).filter((r) => r.name);
  if (S.mode === 'replay') {
    const all = Object.values(S.pool.ble);
    if (!all.length) return seedPhantom();
    const r = all[(Math.random() * all.length) | 0];
    return { mac: r.mac, name: r.name || null, mfg: r.company_id != null ? mfgHex(r.company_id) : null, svc: null };
  }
  // scramble: clone a real observed identity (OUI + name + company) with a new
  // device half → looks like another unit of a device that's genuinely nearby.
  if (named.length && Math.random() < 0.85) {
    const r = named[(Math.random() * named.length) | 0];
    const oui = parseMac(r.mac).subarray(0, 3);
    return {
      mac: fmtMac(scrambleMac(oui)),
      name: r.name,
      mfg: r.company_id != null ? mfgHex(r.company_id) : randVendorMfg(),
      svc: null,
    };
  }
  return seedPhantom();
}
function seedPhantom() {
  const d = SEED_DEVICES[(Math.random() * SEED_DEVICES.length) | 0];
  const oui = parseMac(d.oui + ':00:00:00').subarray(0, 3);
  return { mac: fmtMac(scrambleMac(oui)), name: d.name, mfg: mfgHex(d.company), svc: d.svc || null };
}
function mfgHex(companyId) {
  const c = companyId & 0xffff;
  const b = [c & 0xff, (c >> 8) & 0xff, (Math.random() * 256) | 0, (Math.random() * 256) | 0, (Math.random() * 256) | 0];
  return b.map((x) => x.toString(16).padStart(2, '0')).join('');
}
function randVendorMfg() { return mfgHex(SEED_DEVICES[(Math.random() * SEED_DEVICES.length) | 0].company); }

function nextWifiMac() {
  if (S.mode === 'replay') {
    const keys = Object.keys(S.pool.wifi);
    if (keys.length) return keys[(Math.random() * keys.length) | 0];
  }
  return fmtMac(scrambleMac(pickOui('wifi')));
}
function pickSsid() {
  const real = wifiSsids();
  const pool = real.length ? real.concat(SEED_SSIDS) : SEED_SSIDS;
  return pool[(Math.random() * pool.length) | 0];
}
function wifiSsids() {
  const set = new Set();
  for (const r of Object.values(S.pool.wifi)) if (r.ssid) set.add(r.ssid);
  return [...set];
}
function pickOui(band) {
  const keys = Object.keys(S.pool[band]);
  if (keys.length) return parseMac(keys[(Math.random() * keys.length) | 0]).subarray(0, 3);
  const d = SEED_DEVICES[(Math.random() * SEED_DEVICES.length) | 0];
  return parseMac(d.oui + ':00:00:00').subarray(0, 3);
}

function anyBand() { return S.bands.ble || S.bands.wifi; }
function bandLabel() { return [S.bands.ble && 'BLE', S.bands.wifi && 'Wi-Fi'].filter(Boolean).join('+') || 'none'; }
function wifiClients() { return Object.values(S.pool.wifi).filter((r) => r.kind === 'client').length; }

// ============================================================ render =========
function render() {
  const host = ui.clear(S.content);
  host.append(
    warningNote(),
    controlsCard(),
    verifyCard(),
    ui.el('div.grid.cols-2', { style: { marginTop: '16px', gap: '16px' } },
      poolCard('ble', 'Bluetooth pool', ICON.bluetooth),
      poolCard('wifi', 'Wi-Fi pool', ICON.wifi),
    ),
  );
  // Running indicator: a ghost drifting around the panel (can't draw to the
  // device's own OLED — the firmware owns it — so this lives in the WebUI).
  if (S.running) host.append(ui.el('div.poison-ghost', { html: ICON.ghost, title: 'poisoning…' }));
}

function warningNote() {
  return ui.el('div.warn-note', { style: { marginBottom: '14px' } },
    'Counter-surveillance / privacy tool for your own use in unlicensed 2.4 GHz. It transmits phantom BLE/Wi-Fi frames. Use it lawfully; you are responsible for local RF regulations.');
}

function controlsCard() {
  const running = S.running;
  const master = ui.button(running ? 'Stop' : 'Start poisoning', {
    variant: running ? 'danger' : 'primary',
    icon: running ? ICON.stop : ICON.play,
    onClick: () => (running ? stopEngine() : startEngine()),
  });
  const modeSel = ui.select([
    { value: 'scramble', label: 'Scramble — clone real identity, new address (recommended)', selected: S.mode === 'scramble' },
    { value: 'replay', label: 'Replay — exact real devices from pool', selected: S.mode === 'replay' },
  ]);
  modeSel.addEventListener('change', () => { S.mode = modeSel.value; });

  return ui.card('Control', { icon: ICON.ghost, sub: running ? 'running' : 'idle', actions: master },
    ui.el('div.row', { style: { flexWrap: 'wrap', gap: '22px', alignItems: 'flex-start' } },
      block('Bands', ui.el('div.row', { style: { gap: '16px' } },
        ui.toggle('Bluetooth', S.bands.ble, (v) => { S.bands.ble = v; }),
        ui.toggle('Wi-Fi', S.bands.wifi, (v) => { S.bands.wifi = v; }),
      )),
      block('Engine', ui.el('div.row', { style: { gap: '16px' } },
        ui.toggle('Discovery', S.discovery, (v) => { S.discovery = v; }),
        ui.toggle('Broadcast', S.chaff, (v) => { S.chaff = v; }),
        ui.toggle('Harvest probes', S.harvestProbes, (v) => { S.harvestProbes = v; }),
      )),
      block('Chaff source', modeSel),
    ),
    ui.el('div.row', { style: { flexWrap: 'wrap', gap: '22px', marginTop: '14px', alignItems: 'flex-end' } },
      numField('BLE dwell (ms)', S.bleDwellMs, 400, 6000, (v) => { S.bleDwellMs = v; }),
      numField('Wi-Fi cluster', S.clusterSize, 1, 32, (v) => { S.clusterSize = v; }),
      numField('Chaff burst (ms)', S.chaffBurstMs, 3000, 60000, (v) => { S.chaffBurstMs = v; }),
    ),
    ui.el('div#poison-stats', { style: { marginTop: '16px' } }, statsRow()),
  );
}

function statsRow() {
  const cur = S.currentBle;
  return ui.el('div', {},
    ui.el('div.grid.cols-3', { style: { gap: '12px' } },
      ui.stat('Phantom BLE adverts', String(S.stats.txBle), { kind: 'accent', sub: 'sent' }),
      ui.stat('Phantom Wi-Fi frames', String(S.stats.txWifi), { kind: 'accent', sub: 'sent' }),
      ui.stat('Pool', `${poolSize('ble')} BLE · ${poolSize('wifi')} Wi-Fi`, { sub: `${wifiClients()} clients` }),
    ),
    cur ? ui.el('div', { style: { marginTop: '12px', padding: '10px 12px', borderRadius: '10px', background: 'var(--bg-2)', border: '1px solid var(--edge-soft)' } },
      ui.el('span.muted', { style: { fontSize: '11px', textTransform: 'uppercase', letterSpacing: '.5px' } }, 'On air now — look for this in nRF Connect / LightBlue'),
      ui.el('div.row', { style: { gap: '10px', marginTop: '5px', alignItems: 'center', flexWrap: 'wrap' } },
        ui.badge(cur.name || '(no name)', 'good'),
        ui.el('span.mono', { style: { fontSize: '12.5px' } }, cur.mac),
      ),
    ) : null,
  );
}
function renderStats() {
  const el = document.querySelector('#poison-stats');
  if (el) ui.clear(el).append(statsRow());
}

function verifyCard() {
  return ui.card('How to verify it\'s working', { icon: ICON.info },
    ui.el('ul', { style: { margin: '0', paddingLeft: '20px', lineHeight: '1.7', color: 'var(--ink-2)', fontSize: '13.5px' } },
      li('Your phone\'s Bluetooth <b>settings</b> hide most adverts — install a real BLE scanner: <b>nRF Connect</b> (Android/iOS) or <b>LightBlue</b> (iOS). Every phantom shows there with its name + signal.'),
      li('When Broadcast is on, the <b>“On air now”</b> box above shows the exact phantom currently transmitting — search for that name/MAC in the scanner to confirm.'),
      li('Phantoms clone the <b>name and vendor</b> of devices actually around you (or common devices), so they read as real — not empty garbage adverts.'),
      li('Wi-Fi: with <b>Harvest probes</b> on, it learns the SSIDs real clients nearby are looking for and rebroadcasts phantom clients probing for those same networks.'),
    ),
  );
}
function li(html) { return ui.el('li', { html }); }

function poolCard(band, title, icon) {
  const host = ui.el(`div#poison-pool-${band}`);
  drawPool(band, host);
  return ui.card(title, {
    icon,
    sub: `${poolSize(band)} real device${poolSize(band) === 1 ? '' : 's'}`,
    actions: [
      ui.button('Export', { variant: 'ghost', size: 'sm', icon: ICON.download, onClick: () => exportPool(band) }),
      ui.button('Clear', { variant: 'ghost', size: 'sm', icon: ICON.trash, onClick: () => { S.pool[band] = {}; savePool(); render(); } }),
    ],
  }, host);
}
function drawPool(band, host) {
  const rows = Object.values(S.pool[band]).sort((a, b) => b.last - a.last).slice(0, 250);
  const cols = band === 'ble'
    ? [
      { label: 'MAC', cell: (r) => ui.el('span.mono', { style: { fontSize: '12px' } }, r.mac) },
      { label: 'Name', cell: (r) => r.name ? ui.el('span', {}, r.name) : ui.el('span.muted', {}, '—') },
      { label: 'OUI', width: '84px', cell: (r) => ui.el('span.mono.muted', { style: { fontSize: '11px' } }, r.oui) },
      { label: 'Seen', align: 'right', width: '60px', cell: (r) => ui.el('span.muted', {}, String(r.seen)) },
    ]
    : [
      { label: 'MAC', cell: (r) => ui.el('span.mono', { style: { fontSize: '12px' } }, r.mac) },
      { label: 'Kind', width: '70px', cell: (r) => ui.badge(r.kind || 'ap', r.kind === 'client' ? 'info' : 'neutral') },
      { label: 'SSID', cell: (r) => ui.el('span.muted', { style: { fontSize: '11.5px' } }, r.ssid || '—') },
      { label: 'Seen', align: 'right', width: '60px', cell: (r) => ui.el('span.muted', {}, String(r.seen)) },
    ];
  ui.clear(host).append(ui.table(cols, rows, { empty: S.running ? 'Discovering…' : 'Empty — Start with Discovery on to fill the pool.' }));
}
function schedulePoolDraw() {
  if (!S || S.poolDrawPending) return;
  S.poolDrawPending = true;
  requestAnimationFrame(() => {
    if (!S) return;
    S.poolDrawPending = false;
    for (const band of ['ble', 'wifi']) {
      const host = document.querySelector(`#poison-pool-${band}`);
      if (host) drawPool(band, host);
    }
  });
}
function exportPool(band) {
  const lines = Object.values(S.pool[band]).map((r) => `${r.mac}\t${r.oui}\t${r.name || r.ssid || ''}\t${r.kind || ''}\t${r.seen}`);
  const body = `# ${band} pool — ${lines.length} devices\n# mac\toui\tname/ssid\tkind\tseen\n${lines.join('\n')}\n`;
  ui.download(`poison-pool-${band}.txt`, new TextEncoder().encode(body));
}

// ---- layout helpers ----
function block(label, node) {
  return ui.el('div', {}, ui.el('div.muted', { style: { fontSize: '11px', textTransform: 'uppercase', letterSpacing: '.5px', marginBottom: '7px' } }, label), node);
}
function numField(label, value, min, max, onChange) {
  const inp = ui.input({ type: 'number', value, min, max, style: { width: '120px' } });
  inp.addEventListener('change', () => {
    let v = Number(inp.value);
    if (!Number.isFinite(v)) v = value;
    v = Math.max(min, Math.min(max, v));
    inp.value = v; onChange(v);
  });
  return block(label, inp);
}
