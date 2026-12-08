// Shiver — control the BLEShark's mesh (paired Nanos sharing state, running
// commands in parallel, syncing files) from the web UI, over the host serial
// link. What the PROTOCOL exposes is: mesh status/About, node list, ping, and
// FLEET EXECUTE (run a scopable Wi-Fi/BLE/IR command across every paired node
// via the SCOPE_FLEET prefix byte). The interactive on-device flows (Chat,
// Sync, Pair, enable/name/mode menus) aren't wire opcodes — those stay on the
// device's own screen; we surface an experimental Settings path for config.
import * as ui from '../ui.js';
import { ICON } from '../icons.js';
import { CMD } from '../protocol.js';

let ctx = null;
let timer = null;

// Curated fleet-executable commands (the scopable opcodes the SDK runs locally).
const FLEET_OPS = [
  { label: 'Stop all', op: CMD.STOP, icon: ICON.stop, desc: 'Halt any running task on every paired node.' },
  { label: 'Wi-Fi scan', op: CMD.WIFI_SCAN, icon: ICON.wifi, desc: 'Every node runs a Wi-Fi scan.' },
  { label: 'BLE scan', op: CMD.BLE_SCAN, icon: ICON.bluetooth, desc: 'Every node runs a BLE scan.' },
  { label: 'IR TV-B-Gone', op: CMD.IR_TVBGONE, icon: ICON.ir, desc: 'Every node blasts the TV-B-Gone sequence.' },
];

export default {
  id: 'shiver',
  title: 'Shiver',
  icon: ICON.broadcast,
  subtitle: 'Control the Shiver mesh — status, nodes, and run commands across every paired Nano.',

  async mount(root, c) {
    ctx = c;
    const statusHost = ui.el('div', {}, ui.spinner('Reading mesh…'));
    root.append(
      ui.el('div.grid.cols-2', { style: { gap: '16px', alignItems: 'start' } },
        statusCard(statusHost), nodesCard()),
      ui.el('div', { style: { height: '16px' } }),
      fleetCard(),
      ui.el('div', { style: { height: '16px' } }),
      ui.el('div.grid.cols-2', { style: { gap: '16px', alignItems: 'start' } },
        configCard(), reachCard()),
    );
    loadStatus(statusHost);
    timer = setInterval(() => loadStatus(statusHost), 3000);
  },
  unmount() { if (timer) { clearInterval(timer); timer = null; } ctx = null; },
};

// ---------------- status / About ----------------
function statusCard(host) {
  return ui.card('Mesh status (About)', { icon: ICON.broadcast, sub: 'auto-refreshing',
    actions: ui.button('Refresh', { variant: 'ghost', size: 'sm', icon: ICON.refresh, onClick: () => loadStatus(host) }) }, host);
}
async function loadStatus(host) {
  try {
    const m = await ctx.device.meshStatus();
    const enabled = m.enabled ?? m.on ?? false;
    const nodes = m.nodes ?? m.peers ?? m.node_count;
    ui.clear(host).append(
      ui.el('div.row', { style: { marginBottom: '10px', gap: '8px', flexWrap: 'wrap' } },
        ui.badge(enabled ? 'Shiver enabled' : 'Shiver disabled', enabled ? 'good' : 'neutral'),
        m.paused ? ui.badge('paused', 'warn') : null,
        nodes != null ? ui.badge(`${nodes} node${Number(nodes) === 1 ? '' : 's'}`, 'info') : null),
      ui.kv(scalarRows(m, { name: 'Mesh name', channel: 'Channel', role: 'Role', rate: 'Rate', phy: 'PHY', id: 'Mesh ID', group: 'Group', uptime: 'Uptime' })),
    );
  } catch (e) { ui.clear(host).append(ui.el('p.muted', {}, 'Mesh status unavailable.')); }
}

// ---------------- nodes (experimental) ----------------
function nodesCard() {
  const host = ui.el('div', {}, ui.el('p.muted', { style: { fontSize: '12.5px' } }, 'Load the paired-node list (experimental — not in the SDK, may be unsupported).'));
  async function load() {
    ui.clear(host).append(ui.spinner('Listing nodes…'));
    try {
      const v = await ctx.device.meshNodes();
      const list = Array.isArray(v) ? v : (v.nodes || v.peers || []);
      if (!list.length) { ui.clear(host).append(ui.el('p.muted', {}, 'No nodes reported.')); return; }
      ui.clear(host).append(ui.table([
        { label: 'Node', cell: (n) => ui.el('span.mono', { style: { fontSize: '12px' } }, n.id || n.mac || n.name || '—') },
        { label: 'Role', width: '90px', cell: (n) => ui.el('span.muted', {}, n.role || '—') },
        { label: 'RSSI', align: 'right', width: '70px', cell: (n) => ui.el('span.muted', {}, n.rssi != null ? `${n.rssi}` : '—') },
      ], list, { empty: 'No nodes.' }));
    } catch (e) { expFail('Mesh nodes', e, host); }
  }
  return ui.card('Paired nodes', { icon: ICON.target, actions: ui.button('List nodes', { variant: 'ghost', size: 'sm', icon: ICON.refresh, onClick: load }) },
    host,
    ui.el('div.row', { style: { marginTop: '10px' } },
      ui.button('Ping mesh', { variant: 'ghost', size: 'sm', icon: ICON.broadcast, onClick: () => expCall('Mesh ping', () => ctx.device.meshPing()) })));
}

// ---------------- fleet execute ----------------
function fleetCard() {
  const out = ui.el('div#shiver-fleet-out');
  const btns = FLEET_OPS.map((f) => ui.el('button.btn.btn-ghost', {
    class: 'btn btn-ghost', style: { justifyContent: 'flex-start', padding: '12px 14px', height: 'auto', textAlign: 'left' },
    onClick: () => runFleet(f, out),
  },
    ui.el('span.btn-ico', { html: f.icon, style: { color: 'var(--accent)' } }),
    ui.el('span', {}, ui.el('div', { style: { fontWeight: '600' } }, `Fleet · ${f.label}`), ui.el('div.muted', { style: { fontSize: '11.5px' } }, f.desc))));
  return ui.card('Execute across the mesh', { icon: ICON.bolt, sub: 'SCOPE_FLEET — runs on every paired node' },
    ui.el('div.warn-note', { style: { marginBottom: '12px' } },
      'Uses the protocol\'s fleet scope byte to broadcast a command to all paired Nanos. Needs Shiver enabled with nodes paired; if the mesh is idle it just runs locally. Offensive fleet ops are your responsibility — authorized use only.'),
    ui.el('div.grid.cols-2', { style: { gap: '10px' } }, ...btns),
    out);
}
async function runFleet(f, out) {
  ui.clear(out).append(ui.el('div', { style: { marginTop: '12px' } }, ui.spinner(`Fleet: ${f.label}…`)));
  ctx.log('tx', `fleet ${f.label} (scope=fleet)`);
  try {
    const v = await ctx.device.meshExec(f.op, {});
    ui.clear(out).append(ui.el('div', { style: { marginTop: '12px' } },
      ui.el('div.row', {}, ui.badge('Sent to fleet', 'good'), ui.el('span.muted', { style: { fontSize: '12px' } }, f.label)),
      (v && Object.keys(v).length) ? ui.el('pre', { style: { margin: '8px 0 0', whiteSpace: 'pre-wrap', fontSize: '12px', color: 'var(--ink-2)' } }, JSON.stringify(v, null, 2)) : null));
    ctx.toast(`Fleet: ${f.label} sent`, 'success');
  } catch (e) {
    ui.clear(out).append(ui.el('div', { style: { marginTop: '12px' } }, ui.empty(ICON.x, `Fleet ${f.label} failed`, meshErr(e))));
  }
}

// ---------------- config (experimental via settings) ----------------
function configCard() {
  const editor = ui.el('textarea', { style: { width: '100%', minHeight: '110px', fontFamily: 'var(--mono, monospace)', fontSize: '12px', background: 'var(--bg-2)', color: 'var(--ink)', border: '1px solid var(--edge)', borderRadius: '8px', padding: '8px' }, placeholder: '{ "shiver": { "enabled": true, "name": "mymesh" } }' });
  return ui.card('Shiver config', { icon: ICON.gear, sub: 'experimental — via device settings',
    actions: ui.button('Read settings', { variant: 'ghost', size: 'sm', icon: ICON.download, onClick: async () => {
      try { const v = await ctx.device.settingsGet(); editor.value = JSON.stringify(v, null, 2); ctx.toast('Settings read', 'success'); }
      catch (e) { ctx.toast(`Read settings: ${meshErr(e)}`, 'error', 6000); }
    } }) },
    ui.el('p.muted', { style: { fontSize: '12.5px', marginBottom: '10px' } },
      'Shiver enable / name / mode live under the device\'s Settings. Read the settings to discover the schema, edit the JSON, then Apply. Both are experimental (settings aren\'t wired in the SDK) — the firmware may reject them.'),
    editor,
    ui.el('div.row', { style: { marginTop: '10px' } },
      ui.button('Apply settings', { variant: 'primary', size: 'sm', icon: ICON.upload, onClick: async () => {
        let obj; try { obj = JSON.parse(editor.value || '{}'); } catch { ctx.toast('Invalid JSON', 'error'); return; }
        try { await ctx.device.settingsSet(obj); ctx.toast('Settings applied', 'success'); ctx.log('tx', 'settings set (experimental)'); }
        catch (e) { ctx.toast(`Apply: ${meshErr(e)}`, 'error', 6000); }
      } })));
}

// ---------------- reach (honest coverage) ----------------
function reachCard() {
  const yes = (t) => ui.el('li', { html: `<b style="color:var(--good,#5fd08a)">✓</b> ${t}` });
  const no = (t) => ui.el('li', { html: `<b style="color:var(--ink-3,#7a8aa0)">—</b> ${t}` });
  return ui.card('What the host link can reach', { icon: ICON.info },
    ui.el('ul', { style: { margin: 0, paddingLeft: '18px', lineHeight: '1.8', fontSize: '13px', color: 'var(--ink-2)', listStyle: 'none' } },
      yes('Status / About (name, channel, role, rate, nodes)'),
      yes('Node list &amp; ping (experimental opcodes)'),
      yes('Execute Wi-Fi / BLE / IR across the whole mesh (fleet scope)'),
      ui.el('li', { html: '<b style="color:var(--warn,#e0a03e)">~</b> Enable / name / mode — experimental via Settings above' }),
      no('Chat, Sync, Pair — interactive on-device flows; no serial opcode exists, so these stay on the Nano\'s own screen'),
    ));
}

// ---------------- helpers ----------------
async function expCall(label, fn) {
  ctx.log('tx', `${label} (experimental)`);
  try { const v = await fn(); ctx.toast(`${label} ✓`, 'success'); jsonModal(label, v); }
  catch (e) { ctx.toast(`${label}: ${meshErr(e)}`, 'error', 6000); }
}
function expFail(label, e, host) { ui.clear(host).append(ui.el('p.muted', {}, `${label}: ${meshErr(e)}`)); }
function meshErr(e) {
  const m = e?.message || String(e);
  if (/unknown|not.?found|forbidden|unsupported/i.test(m)) return 'not supported by this firmware';
  return m;
}
function jsonModal(title, obj) {
  ui.modal({ title, width: '520px', body: ui.el('pre', { style: { margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: '12.5px', color: 'var(--ink)' } }, JSON.stringify(obj, null, 2)) });
}
function scalarRows(obj, labels = {}) {
  return Object.entries(obj || {}).filter(([, v]) => v != null && typeof v !== 'object')
    .map(([k, v]) => [labels[k] || humanize(k), typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v)]);
}
function humanize(k) { return String(k).replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()); }
