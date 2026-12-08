// Bluetooth LE — a deep BLE workbench: scanner, GATT explorer (central), and a
// peripheral lab (custom advertiser + GATT server). All wire JSON matches the
// firmware specs the Rust CLI serializes (build_adv_spec / build_serve_spec /
// char_set_spec in cli/src/main.rs).
import * as ui from '../ui.js';
import { ICON } from '../icons.js';
import { hexDecode, hexEncode } from '../device.js';

const te = new TextEncoder();
const ADDR_TYPES = ['public', 'random', 'public-id', 'random-id'];

// ---- module state (reset every mount, torn down in unmount) ----
let ctx = null;
let S = null;

function freshState() {
  return {
    tab: 'scanner',
    // scanner
    devices: new Map(),        // address -> device object (merged across scans)
    scanning: false,
    scanOpts: { durationMs: 8000, passive: false, scanPhy: 3, dedup: false },
    sortKey: 'rssi', sortDir: 'desc',
    // gatt explorer
    selected: null,            // {address, name?, addr_type?}
    connectOpts: { addrType: 0, secure: false, bond: false, mitm: false, sc: false, ioCap: '', passkey: '' },
    connected: false,
    services: null,
    subs: new Set(),           // subscribed char uuids (lowercased)
    offNotify: null,
    notif: { lines: [], host: null },
    // peripheral lab — advertiser
    advRunning: false,
    // peripheral lab — gatt server
    serveRunning: false,
    serveModel: { name: 'BLEShark', services: [defaultSvcRow()] },
    offBleEvent: null,
    serveLog: { lines: [], host: null },
    // hosts
    content: null,
  };
}

function defaultSvcRow() {
  return { uuid: '', chars: [{ uuid: '', r: true, w: false, n: false, i: false, e: false, value: '' }] };
}

export default {
  id: 'ble',
  title: 'Bluetooth LE',
  icon: ICON.bluetooth,
  subtitle: 'Scan, explore GATT, and turn the Nano into an advertiser or peripheral.',

  async mount(root, c) {
    ctx = c;
    S = freshState();

    const tabs = ui.el('div.row.gap-sm', { style: { marginBottom: '16px', flexWrap: 'wrap' } },
      tabBtn('scanner', 'Scanner', ICON.search),
      tabBtn('gatt', 'GATT Explorer', ICON.link),
      tabBtn('lab', 'Peripheral Lab', ICON.broadcast),
    );
    const content = ui.el('div');
    S.content = content;
    root.append(tabs, content);
    renderTab();
  },

  unmount() {
    // best-effort teardown; swallow everything
    try { S?.offNotify?.(); } catch {}
    try { S?.offBleEvent?.(); } catch {}
    const d = ctx?.device;
    if (d) {
      if (S?.connected) { try { d.gattDisconnect(); } catch {} }
      if (S?.advRunning || S?.serveRunning) { try { d.stopTask(); } catch {} }
    }
    S = null; ctx = null;
  },
};

// ---------------- tabs ----------------
function tabBtn(id, label, icon) {
  const active = S.tab === id;
  return ui.el('button.btn', {
    class: `btn ${active ? 'btn-primary' : 'btn-ghost'}`,
    onClick: () => { S.tab = id; renderTab(); },
  }, ui.el('span.btn-ico', { html: icon }), ui.el('span', {}, label));
}
function renderTab() {
  // re-render the tab strip active states by rebuilding it
  const strip = S.content?.previousSibling;
  if (strip) ui.clear(strip).append(
    tabBtn('scanner', 'Scanner', ICON.search),
    tabBtn('gatt', 'GATT Explorer', ICON.link),
    tabBtn('lab', 'Peripheral Lab', ICON.broadcast),
  );
  const host = ui.clear(S.content);
  if (S.tab === 'scanner') host.append(renderScanner());
  else if (S.tab === 'gatt') host.append(renderGatt());
  else host.append(renderLab());
}

// ---------------- 1) SCANNER ----------------
function renderScanner() {
  const wrap = ui.el('div');
  const listHost = ui.el('div');
  S.scanListHost = listHost; // stable target for live redraws during a scan

  const scanBtn = ui.button(S.scanning ? 'Scanning…' : 'Scan', {
    variant: 'primary', icon: S.scanning ? ICON.stop : ICON.search, disabled: S.scanning,
    onClick: () => runScan(listHost),
  });

  wrap.append(
    ui.el('div.row', { style: { marginBottom: '14px', flexWrap: 'wrap', gap: '8px' } },
      scanBtn,
      ui.button('Options', { variant: 'ghost', icon: ICON.chip, onClick: () => scanOptionsDialog() }),
      ui.button('Clear', { variant: 'ghost', icon: ICON.trash, onClick: () => { S.devices.clear(); drawDevices(listHost); } }),
      ui.el('div.topbar-spacer', { style: { flex: '1' } }),
      ui.button('Reset BLE', { variant: 'ghost', icon: ICON.refresh, title: 'Force a clean reset of the BLE stack',
        onClick: async () => { try { await ctx.device.bleReset(); ctx.log('tx', 'ble reset'); ui.toast('BLE stack reset', 'success'); } catch (e) { fail('BLE reset', e); } } }),
    ),
    listHost,
  );
  drawDevices(listHost);
  return wrap;
}

function scanOptionsDialog() {
  const o = S.scanOpts;
  const dur = ui.input({ type: 'number', value: o.durationMs, min: 0, placeholder: '8000' });
  const phy = ui.select([
    { value: 3, label: 'All PHYs', selected: o.scanPhy === 3 },
    { value: 1, label: '1M (fast)', selected: o.scanPhy === 1 },
    { value: 2, label: 'Coded (long range)', selected: o.scanPhy === 2 },
  ]);
  let passive = o.passive, dedup = o.dedup;
  const m = ui.modal({
    title: 'Scan options',
    body: ui.el('div', {},
      ui.field('Duration (ms)', dur, '0 = until stopped'),
      ui.el('div', { style: { height: '10px' } }),
      ui.field('Scan PHY', phy, 'Coded/2M only visible to BLE5 scanners'),
      ui.el('div', { style: { height: '12px' } }),
      ui.toggle('Passive scan (listen only, no scan-response)', passive, (v) => passive = v),
      ui.el('div', { style: { height: '8px' } }),
      ui.toggle('Controller-side de-duplication', dedup, (v) => dedup = v),
    ),
    actions: [
      ui.button('Cancel', { variant: 'ghost', onClick: () => m.close() }),
      ui.button('Save', { variant: 'primary', onClick: () => {
        S.scanOpts = { durationMs: intOr(dur.value, 8000), scanPhy: Number(phy.value), passive, dedup };
        m.close();
      } }),
    ],
  });
}

async function runScan(listHost) {
  if (S.scanning) return;
  S.scanning = true;
  renderTab(); // refresh scan button state
  const o = S.scanOpts;
  const opts = { durationMs: o.durationMs, passive: o.passive, dedup: o.dedup };
  if (o.scanPhy && o.scanPhy !== 3) opts.scanPhy = o.scanPhy; // 3 = device default (all PHYs)
  ctx.log('tx', `ble scan (${o.durationMs}ms${o.passive ? ', passive' : ''}, phy=${o.scanPhy})`);
  try {
    // Render each device the instant its advertisement arrives — results never
    // wait on (or depend on) the scan "completing".
    const found = await ctx.device.bleScan(opts, (d) => {
      if (d.address) { S.devices.set(d.address, d); scheduleLiveDraw(); }
    });
    for (const d of found) if (d.address) S.devices.set(d.address, d);
    ctx.log('evt', `scan complete — ${S.devices.size} device(s)`);
  } catch (e) {
    fail('Scan', e);
  } finally {
    S.scanning = false;
    renderTab();
  }
}

// Coalesce live redraws to one per frame so a burst of advertisements doesn't
// thrash the DOM. Always draws into the current scanner list host.
function scheduleLiveDraw() {
  if (!S || S._drawPending) return;
  S._drawPending = true;
  requestAnimationFrame(() => {
    if (!S) return;
    S._drawPending = false;
    if (S.tab === 'scanner' && S.scanListHost) drawDevices(S.scanListHost);
  });
}

function drawDevices(listHost) {
  const rows = sortedDevices();
  const card = ui.card('Discovered devices', {
    icon: ICON.bluetooth,
    sub: `${rows.length} device${rows.length === 1 ? '' : 's'}`,
    actions: [
      sortChip('rssi', 'Signal'),
      sortChip('name', 'Name'),
      sortChip('address', 'Address'),
    ],
  },
    ui.el('div#ble-devlist', {},
      ui.table([
        { label: 'Name', cell: (d) => d.name ? ui.el('span', {}, d.name) : ui.el('span.muted', {}, '(unnamed)') },
        { label: 'Address', cell: (d) => ui.el('span.mono', {}, d.address) },
        { label: 'Vendor / Company', cell: (d) => ui.el('span.muted', { style: { fontSize: '12px' } }, d.vendor || d.company || (d.company_id != null ? `0x${d.company_id.toString(16).padStart(4, '0')}` : '—')) },
        { label: 'Type', width: '90px', cell: (d) => ui.badge(addrLabel(d.addr_type), 'neutral') },
        { label: 'Signal', align: 'right', width: '110px', cell: (d) => ui.el('span.row', { style: { justifyContent: 'flex-end', gap: '8px' } }, ui.el('span.muted', { style: { fontSize: '11px' } }, d.rssi != null ? `${d.rssi}` : ''), ui.rssiMeter(d.rssi)) },
      ], rows, {
        empty: S.scanning ? 'Scanning…' : 'No devices yet — hit Scan.',
        onRow: (d) => selectForGatt(d),
      }),
    ),
  );
  ui.clear(listHost).append(card);
}

function sortChip(key, label) {
  const on = S.sortKey === key;
  return ui.el('button.btn.btn-ghost.btn-sm', {
    class: `btn btn-ghost btn-sm${on ? ' active' : ''}`,
    style: on ? { color: 'var(--accent)' } : null,
    onClick: () => {
      if (S.sortKey === key) S.sortDir = S.sortDir === 'desc' ? 'asc' : 'desc';
      else { S.sortKey = key; S.sortDir = key === 'rssi' ? 'desc' : 'asc'; }
      drawDevices(document.querySelector('#ble-devlist')?.closest('.card')?.parentElement || S.content);
    },
  }, ui.el('span', {}, label + (on ? (S.sortDir === 'desc' ? ' ↓' : ' ↑') : '')));
}

function sortedDevices() {
  const arr = [...S.devices.values()];
  const dir = S.sortDir === 'desc' ? -1 : 1;
  arr.sort((a, b) => {
    let x, y;
    if (S.sortKey === 'rssi') { x = a.rssi ?? -999; y = b.rssi ?? -999; }
    else if (S.sortKey === 'name') { x = (a.name || '').toLowerCase(); y = (b.name || '').toLowerCase(); }
    else { x = (a.address || '').toLowerCase(); y = (b.address || '').toLowerCase(); }
    return x < y ? -1 * dir : x > y ? 1 * dir : 0;
  });
  return arr;
}

function selectForGatt(d) {
  S.selected = { address: d.address, name: d.name, addr_type: d.addr_type };
  // seed connect addr type from what the scan reported (0 public / 1 random)
  S.connectOpts.addrType = (d.addr_type === 1 || d.addr_type === 3) ? 1 : 0;
  S.tab = 'gatt';
  renderTab();
}

// ---------------- 2) GATT EXPLORER ----------------
function renderGatt() {
  const wrap = ui.el('div');
  if (!S.selected) {
    wrap.append(ui.empty(ICON.link, 'No device selected', 'Pick a device from the Scanner tab to explore its GATT services.'));
    return wrap;
  }
  const dev = S.selected;

  // connect / options card
  const o = S.connectOpts;
  const addrType = ui.select([
    { value: 0, label: 'Public', selected: o.addrType === 0 },
    { value: 1, label: 'Random', selected: o.addrType === 1 },
  ]);
  const ioCap = ui.select([
    { value: '', label: 'Default', selected: o.ioCap === '' },
    { value: 3, label: 'Just Works (3)', selected: o.ioCap === 3 },
    { value: 0, label: 'Display Only (0)', selected: o.ioCap === 0 },
    { value: 1, label: 'Display YesNo (1)', selected: o.ioCap === 1 },
    { value: 2, label: 'Keyboard Only (2)', selected: o.ioCap === 2 },
    { value: 4, label: 'Keyboard+Display (4)', selected: o.ioCap === 4 },
  ]);
  const passkey = ui.input({ type: 'number', value: o.passkey, placeholder: 'e.g. 123456', min: 0, max: 999999 });
  let secure = o.secure, bond = o.bond, mitm = o.mitm, sc = o.sc;

  const treeHost = ui.el('div');
  const connectCard = ui.card('Connection', {
    icon: ICON.target,
    sub: dev.name || dev.address,
    actions: S.connected
      ? ui.button('Disconnect', { variant: 'danger', size: 'sm', icon: ICON.power, onClick: () => disconnectGatt(treeHost) })
      : null,
  },
    ui.el('div.row', { style: { flexWrap: 'wrap', gap: '14px', alignItems: 'flex-end' } },
      ui.el('div', { style: { minWidth: '150px' } }, ui.field('Address type', addrType)),
      ui.el('div', { style: { minWidth: '170px' } }, ui.field('IO capability', ioCap)),
      ui.el('div', { style: { minWidth: '150px' } }, ui.field('Passkey', passkey)),
    ),
    ui.el('div.row', { style: { flexWrap: 'wrap', gap: '16px', margin: '12px 0' } },
      ui.toggle('Secure', secure, (v) => secure = v),
      ui.toggle('Bond', bond, (v) => bond = v),
      ui.toggle('MITM', mitm, (v) => mitm = v),
      ui.toggle('LE SC', sc, (v) => sc = v),
    ),
    S.connected ? ui.el('div.row', {}, ui.badge('Connected', 'good'), ui.el('span.mono.muted', { style: { fontSize: '12px' } }, dev.address))
      : ui.button('Connect', { variant: 'primary', icon: ICON.link, onClick: async () => {
        S.connectOpts = { addrType: Number(addrType.value), secure, bond, mitm, sc, ioCap: ioCap.value === '' ? '' : Number(ioCap.value), passkey: passkey.value };
        await connectGatt(treeHost);
      } }),
  );

  wrap.append(connectCard, ui.el('div', { style: { height: '16px' } }), treeHost);
  if (S.connected && S.services) drawServices(treeHost);
  else if (S.connected) treeHost.append(ui.spinner('Enumerating services…'));
  return wrap;
}

async function connectGatt(treeHost) {
  const o = S.connectOpts;
  // Don't send an explicit connect timeout — let the firmware use its (reliable)
  // default; the host waits generously (see device.gattConnect). Capping it short
  // was cutting off slow secure pairings.
  const opts = { addrType: o.addrType, secure: o.secure, bond: o.bond, mitm: o.mitm, sc: o.sc };
  if (o.ioCap !== '' && o.ioCap != null) opts.ioCap = o.ioCap;
  if (o.passkey !== '' && o.passkey != null) opts.passkey = Number(o.passkey);
  const t = ui.toast('Connecting…', 'info', 20000);
  ctx.log('tx', `gatt connect ${S.selected.address} (addr_type=${o.addrType}${o.secure ? ', secure' : ''})`);
  try {
    await ctx.device.gattConnect(S.selected.address, opts);
    S.connected = true;
    // register the live notification listener once for this session
    S.offNotify?.();
    S.offNotify = ctx.device.onNotification((n) => onNotify(n));
    t.remove();
    ctx.log('info', `connected to ${S.selected.address}`);
    renderTab();
    // enumerate
    const th = document.querySelector('#ble-gatt-tree') || treeHost;
    ui.clear(th).append(ui.spinner('Enumerating services…'));
    try {
      S.services = await ctx.device.gattEnum();
      ctx.log('evt', `gatt enum — ${S.services.length} service(s)`);
      renderTab();
    } catch (e) { fail('GATT enumerate', e); }
  } catch (e) {
    t.remove();
    // A failed/half-open connect can leave the firmware mid-attempt — abort it
    // so the next try starts clean.
    try { await ctx.device.stopTask(); } catch {}
    const msg = e?.message || String(e);
    ctx?.log?.('err', `GATT connect: ${msg}`);
    const hint = /timeout/i.test(msg)
      ? ' — the device never answered. Try, in order: re-scan to confirm it is still advertising; try WITHOUT Secure/Bond first; if you had tried Bond, "forget"/remove the paired device in the camera\'s own app; tap "Reset BLE" in the Scanner tab; unplug and replug the Nano; and make sure the camera is not already connected to its phone.'
      : '';
    ui.toast(`GATT connect failed: ${msg}${hint}`, 'error', hint ? 11000 : 5000);
  }
}

async function disconnectGatt() {
  try { await ctx.device.gattDisconnect(); ctx.log('tx', 'gatt disconnect'); } catch (e) { /* best effort */ }
  try { S.offNotify?.(); } catch {}
  S.offNotify = null;
  S.connected = false; S.services = null; S.subs.clear();
  ui.toast('Disconnected', 'warn');
  renderTab();
}

function drawServices(treeHost) {
  const host = ui.el('div#ble-gatt-tree');
  const svcs = S.services || [];
  if (!svcs.length) { host.append(ui.empty(ICON.info, 'No services', 'The peripheral exposed no GATT services.')); }
  for (const svc of svcs) {
    host.append(ui.card(`Service ${shortUuid(svc.uuid)}`, {
      icon: ICON.chip,
      sub: `handles ${hx(svc.handle)}–${hx(svc.end_handle)}`,
    },
      ui.el('div.mono.muted', { style: { fontSize: '11px', marginBottom: '10px', wordBreak: 'break-all' } }, svc.uuid),
      ...(svc.characteristics || []).map((ch) => charBlock(svc, ch)),
      (!svc.characteristics || !svc.characteristics.length) ? ui.el('p.muted', {}, 'No characteristics.') : null,
    ));
  }
  // live notification stream
  host.append(notifCard());
  ui.clear(treeHost).append(host);
}

function charBlock(svc, ch) {
  const props = (ch.properties || []).map((p) => p.toLowerCase());
  const detail = ui.el('div', { style: { display: 'none', marginTop: '10px' } });
  const uuid = ch.uuid;
  const subbed = S.subs.has(uuid.toLowerCase());

  const actions = ui.el('div.row.gap-sm', { style: { flexWrap: 'wrap' } });
  if (props.some((p) => p.includes('read')))
    actions.append(ui.button('Read', { variant: 'ghost', size: 'sm', icon: ICON.download, onClick: () => readChar(uuid, detail) }));
  if (props.some((p) => p.includes('write')))
    actions.append(ui.button('Write', { variant: 'ghost', size: 'sm', icon: ICON.upload, onClick: () => writeCharForm(uuid, detail, props) }));
  if (props.some((p) => p.includes('notify') || p.includes('indicate'))) {
    const canIndicate = props.some((p) => p.includes('indicate'));
    const canNotify = props.some((p) => p.includes('notify'));
    actions.append(ui.button(subbed ? 'Unsubscribe' : 'Subscribe', {
      variant: subbed ? 'default' : 'ghost', size: 'sm', icon: ICON.broadcast,
      onClick: () => toggleSub(uuid, canIndicate && !canNotify),
    }));
  }

  return ui.el('div', { style: { border: '1px solid var(--edge-soft)', borderRadius: '10px', padding: '11px 13px', marginBottom: '9px', background: 'var(--bg-2)' } },
    ui.el('div.row', { style: { justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' } },
      ui.el('div', {},
        ui.el('div.mono', { style: { fontSize: '12.5px', wordBreak: 'break-all' } }, uuid),
        ui.el('div.row.gap-sm', { style: { marginTop: '6px', flexWrap: 'wrap' } },
          ui.badge(hx(ch.handle), 'neutral'),
          ...props.map((p) => ui.badge(p, propKind(p))),
          subbed ? ui.badge('subscribed', 'good') : null,
        ),
      ),
      actions,
    ),
    detail,
  );
}

async function readChar(uuid, detail) {
  ctx.log('tx', `gatt read ${shortUuid(uuid)}`);
  try {
    const bytes = await ctx.device.gattRead(uuid);
    ui.clear(detail).append(
      ui.el('div.muted', { style: { fontSize: '11px', margin: '2px 0 6px' } }, `${bytes.length} byte(s)`),
      ui.hexdump(bytes),
    );
    detail.style.display = 'block';
    ctx.log('evt', `read ${shortUuid(uuid)} = ${hexEncode(bytes) || '(empty)'}`);
  } catch (e) { fail('Read', e); }
}

function writeCharForm(uuid, detail, props) {
  const canNoResp = props.some((p) => p.includes('write') && (p.includes('no') || p.includes('without') || p.includes('wnr')));
  let asText = false, withResp = true;
  const value = ui.input({ placeholder: 'deadbeef', style: { fontFamily: 'var(--mono, monospace)' } });
  const modeBtn = ui.button('hex', { variant: 'ghost', size: 'sm', onClick: () => { asText = !asText; modeBtn.querySelector('span:last-child').textContent = asText ? 'text' : 'hex'; value.placeholder = asText ? 'hello' : 'deadbeef'; } });
  const respToggle = ui.toggle('With response', withResp, (v) => withResp = v);

  ui.clear(detail).append(
    ui.el('div.row', { style: { gap: '8px', alignItems: 'flex-end', flexWrap: 'wrap' } },
      ui.el('div', { style: { flex: '1', minWidth: '180px' } }, ui.field('Value', value)),
      modeBtn,
    ),
    ui.el('div.row', { style: { gap: '12px', margin: '10px 0', alignItems: 'center', flexWrap: 'wrap' } },
      respToggle,
      ui.button('Send write', { variant: 'primary', size: 'sm', icon: ICON.send, onClick: async () => {
        let bytes;
        try { bytes = asText ? te.encode(value.value) : hexDecode(value.value); }
        catch (e) { return ui.toast('Bad value', 'error'); }
        if (!asText && !value.value.replace(/[^0-9a-fA-F]/g, '').length) return ui.toast('Enter hex bytes', 'warn');
        ctx.log('tx', `gatt write ${shortUuid(uuid)} = ${hexEncode(bytes)} (${withResp ? 'ack' : 'no-resp'})`);
        try {
          await ctx.device.gattWrite(uuid, bytes, withResp);
          ui.toast('Written', 'success');
          ctx.log('evt', `wrote ${bytes.length} byte(s) to ${shortUuid(uuid)}`);
        } catch (e) { fail('Write', e); }
      } }),
    ),
  );
  detail.style.display = 'block';
}

async function toggleSub(uuid, indicate) {
  const key = uuid.toLowerCase();
  try {
    if (S.subs.has(key)) {
      await ctx.device.gattUnsubscribe(uuid);
      S.subs.delete(key);
      ctx.log('tx', `gatt unsubscribe ${shortUuid(uuid)}`);
    } else {
      await ctx.device.gattSubscribe(uuid, indicate);
      S.subs.add(key);
      ctx.log('tx', `gatt subscribe ${shortUuid(uuid)}${indicate ? ' (indicate)' : ''}`);
    }
    // re-render the tree to refresh chips/buttons (keeps notif log via state)
    const th = document.querySelector('#ble-gatt-tree');
    if (th) drawServices(th.parentElement);
  } catch (e) { fail('Subscribe', e); }
}

function onNotify(n) {
  // n = { char, handle, is_notify, hex }
  const bytes = hexDecode(n.hex || '');
  const label = `${shortUuid(n.char || '')} ${hx(n.handle)} ${n.is_notify ? 'NTF' : 'IND'}`;
  pushLog(S.notif, 'evt', `${label}  ${n.hex || ''}  ${ascii(bytes)}`);
  ctx.log('evt', `notify ${label} = ${n.hex || '(empty)'}`);
}

function notifCard() {
  const host = ui.el('div.mono', { style: logBoxStyle() });
  S.notif.host = host;
  S.notif.lines.forEach((l) => host.append(logLine(l)));
  requestAnimationFrame(() => { host.scrollTop = host.scrollHeight; });
  return ui.card('Live notifications', {
    icon: ICON.bolt,
    sub: `${S.subs.size} subscription${S.subs.size === 1 ? '' : 's'}`,
    actions: ui.button('Clear', { variant: 'ghost', size: 'sm', icon: ICON.trash, onClick: () => { S.notif.lines = []; ui.clear(host); } }),
  }, host);
}

// ---------------- 3) PERIPHERAL LAB ----------------
function renderLab() {
  return ui.el('div.grid.cols-2', { style: { alignItems: 'start' } }, advCard(), serveCard());
}

// ---- custom advertiser ----
function advCard() {
  const f = {
    name: ui.input({ placeholder: 'BLEShark' }),
    mfg: ui.input({ placeholder: 'hex, e.g. 4c000215…', class: 'input mono' }),
    service_uuid: ui.input({ placeholder: 'e.g. 180f or full 128-bit' }),
    appearance: ui.input({ type: 'number', placeholder: 'e.g. 960', min: 0, max: 65535 }),
    interval_ms: ui.input({ type: 'number', placeholder: 'ms', min: 20 }),
    tx: ui.input({ type: 'number', placeholder: 'dBm' }),
    duration_ms: ui.input({ type: 'number', placeholder: '0 = until stop', min: 0 }),
    eddystone_url: ui.input({ placeholder: 'https://example.com' }),
    ibeacon: ui.input({ placeholder: 'UUID:major:minor' }),
    scan_resp: ui.input({ placeholder: 'scan-response hex', class: 'input mono' }),
    raw: ui.input({ placeholder: 'complete raw AD payload hex (overrides fields)', class: 'input mono' }),
    mac: ui.input({ placeholder: 'AA:BB:CC:DD:EE:FF' }),
  };
  const phy = ui.select([
    { value: '', label: 'Default (1M)' },
    { value: '1m', label: '1M' },
    { value: '2m', label: '2M (extended)' },
    { value: 'coded', label: 'Coded (long range)' },
  ]);
  let connectable = false, randomMac = false;

  const two = (a, b) => ui.el('div.grid.cols-2', { style: { gap: '10px' } }, a, b);

  const body = ui.el('div', {},
    ui.field('Device name', f.name),
    two(ui.field('Manufacturer data (hex)', f.mfg), ui.field('Service UUID', f.service_uuid)),
    two(ui.field('Appearance', f.appearance), ui.field('Interval (ms)', f.interval_ms)),
    two(ui.field('TX power (dBm)', f.tx), ui.field('Auto-stop (ms)', f.duration_ms)),
    ui.field('PHY', phy),
    ui.el('div.row', { style: { gap: '18px', margin: '8px 0 12px', flexWrap: 'wrap' } },
      ui.toggle('Connectable', connectable, (v) => connectable = v),
      ui.toggle('Random MAC', randomMac, (v) => randomMac = v),
    ),
    ui.field('MAC (spoof)', f.mac),
    ui.el('details', { style: { marginTop: '10px' } },
      ui.el('summary', { style: { cursor: 'pointer', color: 'var(--ink-2)', fontSize: '13px' } }, 'Beacons & advanced'),
      ui.el('div', { style: { paddingTop: '10px' } },
        ui.field('iBeacon (UUID:major:minor)', f.ibeacon),
        ui.field('Eddystone URL', f.eddystone_url),
        ui.field('Scan-response (hex)', f.scan_resp),
        ui.field('Raw AD payload (hex)', f.raw),
      ),
    ),
  );

  const actions = ui.el('div.row', { style: { marginTop: '12px', gap: '8px' } },
    ui.button(S.advRunning ? 'Restart' : 'Start advertising', { variant: 'primary', icon: ICON.play, onClick: () => startAdv(f, phy, () => connectable, () => randomMac) }),
    S.advRunning ? ui.button('Stop', { variant: 'danger', icon: ICON.stop, onClick: () => stopPeripheral('adv') }) : null,
    S.advRunning ? ui.badge('Advertising', 'good') : null,
  );

  return ui.card('Custom advertiser', { icon: ICON.broadcast, sub: 'build a raw or structured advert' }, body, actions);
}

function buildAdvSpec(f, phy, connectable, randomMac) {
  const spec = {};
  const s = (el) => (el.value || '').trim();
  if (s(f.raw)) spec.raw = s(f.raw);
  if (s(f.name)) spec.name = s(f.name);
  if (s(f.mfg)) spec.mfg = s(f.mfg).replace(/[^0-9a-fA-F]/g, '');
  if (s(f.service_uuid)) spec.service_uuid = s(f.service_uuid);
  if (connectable) spec.connectable = true;
  if (s(f.interval_ms)) spec.interval_ms = intOr(f.interval_ms.value, null);
  if (s(f.tx)) spec.tx = intOr(f.tx.value, null);
  if (s(f.ibeacon)) {
    const p = s(f.ibeacon).split(':');
    if (p.length !== 3) throw new Error('iBeacon must be UUID:major:minor');
    const major = intOr(p[1], NaN), minor = intOr(p[2], NaN);
    if (Number.isNaN(major) || Number.isNaN(minor)) throw new Error('bad iBeacon major/minor');
    spec.ibeacon = { uuid: p[0].replace(/-/g, ''), major, minor };
  }
  if (s(f.eddystone_url)) spec.eddystone_url = s(f.eddystone_url);
  if (phy.value) spec.phy = phy.value;
  if (s(f.mac)) spec.mac = s(f.mac);
  if (randomMac) spec.random_mac = true;
  if (s(f.scan_resp)) spec.scan_resp = s(f.scan_resp).replace(/[^0-9a-fA-F]/g, '');
  if (s(f.duration_ms)) spec.duration_ms = intOr(f.duration_ms.value, null);
  if (s(f.appearance)) spec.appearance = intOr(f.appearance.value, null);
  if (!Object.keys(spec).length) throw new Error('give the advert at least one payload field');
  return spec;
}

async function startAdv(f, phy, getConnectable, getRandomMac) {
  let spec;
  try { spec = buildAdvSpec(f, phy, getConnectable(), getRandomMac()); }
  catch (e) { return ui.toast(e.message, 'error'); }
  ctx.log('tx', `ble adv ${JSON.stringify(spec)}`);
  try {
    await ctx.device.bleAdv(spec);
    S.advRunning = true;
    ui.toast('Advertising', 'success');
    renderTab();
  } catch (e) { fail('Advertise', e); }
}

// ---- gatt server builder ----
function serveCard() {
  const model = S.serveModel;
  const nameIn = ui.input({ value: model.name, placeholder: 'device name' });
  nameIn.addEventListener('input', () => model.name = nameIn.value);
  const macIn = ui.input({ placeholder: 'AA:BB:CC:DD:EE:FF' });
  macIn.value = model.mac || '';
  macIn.addEventListener('input', () => model.mac = macIn.value);
  let randomMac = !!model.randomMac;

  const svcHost = ui.el('div');
  drawServeServices(svcHost);

  const logHost = ui.el('div.mono', { style: logBoxStyle() });
  S.serveLog.host = logHost;
  S.serveLog.lines.forEach((l) => logHost.append(logLine(l)));

  const actions = ui.el('div.row', { style: { marginTop: '12px', gap: '8px', flexWrap: 'wrap' } },
    ui.button(S.serveRunning ? 'Restart server' : 'Start server', { variant: 'primary', icon: ICON.play, onClick: () => startServe(() => randomMac) }),
    S.serveRunning ? ui.button('Stop', { variant: 'danger', icon: ICON.stop, onClick: () => stopPeripheral('serve') }) : null,
    S.serveRunning ? ui.badge('Serving', 'good') : null,
  );

  return ui.card('GATT server', { icon: ICON.chip, sub: 'define services & characteristics' },
    ui.field('Device name', nameIn),
    ui.el('div.grid.cols-2', { style: { gap: '10px' } },
      ui.field('MAC (spoof)', macIn),
      ui.el('div', { style: { display: 'flex', alignItems: 'flex-end', paddingBottom: '4px' } }, ui.toggle('Random MAC', randomMac, (v) => randomMac = v)),
    ),
    ui.el('div', { style: { height: '12px' } }),
    svcHost,
    ui.button('Add service', { variant: 'ghost', size: 'sm', icon: ICON.chip, onClick: () => { model.services.push(defaultSvcRow()); drawServeServices(svcHost); } }),
    actions,
    ui.el('div', { style: { height: '12px' } }),
    ui.el('div.card-sub', { style: { marginBottom: '6px' } }, 'Central activity'),
    logHost,
  );
}

function drawServeServices(host) {
  const model = S.serveModel;
  ui.clear(host);
  model.services.forEach((svc, si) => {
    const uuidIn = ui.input({ value: svc.uuid, placeholder: 'service UUID (e.g. 180f)', class: 'input mono' });
    uuidIn.addEventListener('input', () => svc.uuid = uuidIn.value);
    const block = ui.el('div', { style: { border: '1px solid var(--edge-soft)', borderRadius: '10px', padding: '11px', marginBottom: '10px', background: 'var(--bg-2)' } },
      ui.el('div.row', { style: { gap: '8px', alignItems: 'flex-end' } },
        ui.el('div', { style: { flex: '1' } }, ui.field(`Service ${si + 1}`, uuidIn)),
        model.services.length > 1 ? ui.button('', { variant: 'ghost', size: 'sm', icon: ICON.trash, title: 'Remove service', onClick: () => { model.services.splice(si, 1); drawServeServices(host); } }) : null,
      ),
    );
    svc.chars.forEach((ch, ci) => block.append(serveCharRow(svc, ch, ci, host)));
    block.append(ui.button('Add characteristic', { variant: 'ghost', size: 'sm', icon: ICON.chip, onClick: () => { svc.chars.push({ uuid: '', r: true, w: false, n: false, i: false, e: false, value: '' }); drawServeServices(host); } }));
    host.append(block);
  });
}

function serveCharRow(svc, ch, ci, host) {
  const uuidIn = ui.input({ value: ch.uuid, placeholder: 'char UUID', class: 'input mono' });
  uuidIn.addEventListener('input', () => ch.uuid = uuidIn.value);
  const valIn = ui.input({ value: ch.value, placeholder: 'initial value hex', class: 'input mono' });
  valIn.addEventListener('input', () => ch.value = valIn.value);

  const propBox = ui.el('div.row.gap-sm', { style: { flexWrap: 'wrap' } },
    ...[['r', 'read'], ['w', 'write'], ['n', 'notify'], ['i', 'indicate'], ['e', 'encrypt']].map(([k, lbl]) =>
      ui.el('label.row', { style: { gap: '4px', fontSize: '12px', alignItems: 'center' } },
        ui.el('input', { type: 'checkbox', checked: !!ch[k], onChange: (e) => ch[k] = e.target.checked }),
        ui.el('span', {}, lbl))),
  );

  const row = ui.el('div', { style: { padding: '9px 0', borderTop: '1px dashed var(--edge-soft)', marginTop: '8px' } },
    ui.el('div.row', { style: { gap: '8px', alignItems: 'flex-end' } },
      ui.el('div', { style: { flex: '1' } }, ui.field(`Characteristic ${ci + 1}`, uuidIn)),
      svc.chars.length > 1 ? ui.button('', { variant: 'ghost', size: 'sm', icon: ICON.trash, title: 'Remove', onClick: () => { svc.chars.splice(ci, 1); drawServeServices(host); } }) : null,
    ),
    ui.el('div', { style: { margin: '6px 0' } }, propBox),
    ui.field('Initial value (hex)', valIn),
  );

  // once serving, allow live set/notify of this characteristic
  if (S.serveRunning) {
    const setVal = ui.input({ placeholder: 'new value hex', class: 'input mono' });
    row.append(ui.el('div.row', { style: { gap: '8px', marginTop: '8px', alignItems: 'flex-end', flexWrap: 'wrap' } },
      ui.el('div', { style: { flex: '1', minWidth: '150px' } }, ui.field('Set value (notify)', setVal)),
      ui.button('Set', { variant: 'ghost', size: 'sm', icon: ICON.send, onClick: () => charSet(ch.uuid, setVal.value, true) }),
    ));
  }
  return row;
}

function buildServeSpec(randomMac) {
  const model = S.serveModel;
  const services = [];
  for (const svc of model.services) {
    const uuid = (svc.uuid || '').trim();
    if (!uuid) throw new Error('every service needs a UUID');
    const chars = [];
    for (const ch of svc.chars) {
      const cu = (ch.uuid || '').trim();
      if (!cu) throw new Error('every characteristic needs a UUID');
      let props = '';
      if (ch.r) props += 'r';
      if (ch.w) props += 'w';
      if (ch.n) props += 'n';
      if (ch.i) props += 'i';
      if (ch.e) props += 'e';
      if (!props) throw new Error(`characteristic ${cu} needs at least one property`);
      const cobj = { uuid: cu, props };
      const val = (ch.value || '').replace(/[^0-9a-fA-F]/g, '');
      if (val) cobj.value = val;
      chars.push(cobj);
    }
    services.push({ uuid, chars });
  }
  if (!services.length) throw new Error('add at least one service');
  const spec = { services };
  const adv = {};
  if ((model.name || '').trim()) adv.name = model.name.trim();
  if ((model.mac || '').trim()) adv.mac = model.mac.trim();
  if (randomMac) adv.random_mac = true;
  if (Object.keys(adv).length) spec.adv = adv;
  return spec;
}

async function startServe(getRandomMac) {
  let spec;
  try { spec = buildServeSpec(getRandomMac()); }
  catch (e) { return ui.toast(e.message, 'error'); }
  ctx.log('tx', `ble serve ${JSON.stringify(spec)}`);
  try {
    await ctx.device.bleServe(spec);
    S.serveRunning = true;
    // stream central write/subscribe/connect events into the log
    S.offBleEvent?.();
    S.offBleEvent = ctx.device.onBleEvent((ev) => onBleEvent(ev));
    ui.toast('GATT server started', 'success');
    pushLog(S.serveLog, 'info', 'server started');
    renderTab();
  } catch (e) { fail('Serve', e); }
}

async function charSet(uuid, valueHex, notify) {
  const val = (valueHex || '').replace(/[^0-9a-fA-F]/g, '');
  if (!val) return ui.toast('Enter hex value', 'warn');
  const spec = { char: uuid, value: val, notify: !!notify };
  ctx.log('tx', `ble set ${shortUuid(uuid)} = ${val}${notify ? ' (notify)' : ''}`);
  try {
    await ctx.device.bleCharSet(spec);
    ui.toast('Value set', 'success');
    pushLog(S.serveLog, 'evt', `set ${shortUuid(uuid)} = ${val}`);
  } catch (e) { fail('Set characteristic', e); }
}

function onBleEvent(ev) {
  // ev = { event: 'write'|'connect'|'subscribe'|'hid_output', ...fields }
  const parts = [ev.event.toUpperCase()];
  if (ev.char) parts.push(shortUuid(ev.char));
  if (ev.handle != null) parts.push(hx(ev.handle));
  if (ev.hex) parts.push(ev.hex);
  if (ev.address) parts.push(ev.address);
  // dump any remaining scalar fields
  for (const [k, v] of Object.entries(ev)) {
    if (['event', 'char', 'handle', 'hex', 'address'].includes(k)) continue;
    if (v != null && typeof v !== 'object') parts.push(`${k}=${v}`);
  }
  const text = parts.join('  ');
  pushLog(S.serveLog, 'evt', text);
  ctx.log('evt', `ble ${text}`);
}

async function stopPeripheral(which) {
  try {
    await ctx.device.stopTask();
    ctx.log('tx', 'ble stop');
  } catch (e) { fail('Stop', e); }
  if (which === 'adv') S.advRunning = false;
  if (which === 'serve') { S.serveRunning = false; try { S.offBleEvent?.(); } catch {} S.offBleEvent = null; }
  ui.toast('Stopped', 'warn');
  renderTab();
}

// ---------------- helpers ----------------
function logBoxStyle() {
  return { height: '150px', overflowY: 'auto', background: 'var(--bg)', border: '1px solid var(--edge)', borderRadius: '8px', padding: '8px 10px', fontSize: '11.5px', lineHeight: '1.5' };
}
function logLine(l) {
  const color = { evt: 'var(--accent-2)', tx: 'var(--good)', err: 'var(--bad)', info: 'var(--ink-2)' }[l.dir] || 'var(--ink-2)';
  return ui.el('div', { style: { whiteSpace: 'pre-wrap', wordBreak: 'break-all' } },
    ui.el('span', { style: { color: 'var(--ink-2)', opacity: '.6' } }, l.time + ' '),
    ui.el('span', { style: { color } }, l.text));
}
function pushLog(store, dir, text) {
  const time = new Date().toISOString().slice(11, 19);
  const line = { time, dir, text };
  store.lines.push(line);
  if (store.lines.length > 400) store.lines.shift();
  const host = store.host;
  if (host && host.isConnected) {
    const atBottom = host.scrollTop + host.clientHeight >= host.scrollHeight - 24;
    host.append(logLine(line));
    if (atBottom) host.scrollTop = host.scrollHeight;
  }
}
function propKind(p) {
  if (p.includes('read')) return 'info';
  if (p.includes('notify')) return 'good';
  if (p.includes('indicate')) return 'warn';
  if (p.includes('write')) return 'violet';
  return 'neutral';
}
function addrLabel(t) { return t == null ? '—' : (ADDR_TYPES[t] || `type ${t}`); }
function hx(n) { return n == null ? '—' : `0x${Number(n).toString(16).padStart(4, '0')}`; }
function shortUuid(u) {
  if (!u) return '?';
  const s = String(u).replace(/[{}]/g, '');
  if (s.length > 8) return s.slice(0, 8) + '…';
  return s;
}
function ascii(bytes) {
  if (!bytes || !bytes.length) return '';
  return [...bytes].map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join('');
}
function intOr(v, dflt) { const n = parseInt(v, 10); return Number.isNaN(n) ? dflt : n; }
function fail(what, e) {
  const msg = e?.message || String(e);
  ctx?.log?.('err', `${what}: ${msg}`);
  // Read/Write/Subscribe that come back forbidden/internal/not-found on a real
  // peripheral almost always mean the characteristic needs a paired, encrypted
  // link (cameras, locks, wearables lock theirs down). Turn the cryptic device
  // error into an actionable next step.
  let hint = '';
  if (['Read', 'Write', 'Subscribe'].includes(what) && [3, 6, 8].includes(e?.code)) {
    hint = ' — this characteristic likely needs a paired, encrypted link. Disconnect, enable Secure + Bond (add a passkey if the device shows one), then Connect again.';
  }
  ui.toast(`${what} failed: ${msg}${hint}`, 'error', hint ? 9000 : 5000);
}
