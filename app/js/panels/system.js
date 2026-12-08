// System — device control center. Fills the gaps the feature panels don't cover:
// the USB Wi-Fi adapter, Shiver mesh nodes/ping, full identity/status, and
// maintenance (stop all, BLE reset, reboot). Commands not wired into the Rust
// SDK are fenced under "Experimental" and labelled — the firmware may not
// implement them.
import * as ui from '../ui.js';
import { ICON } from '../icons.js';

let ctx = null;

export default {
  id: 'system',
  title: 'System',
  icon: ICON.gear,
  subtitle: 'Device control center — Wi-Fi adapter, mesh, identity, and maintenance.',

  async mount(root, c) {
    ctx = c;
    root.append(
      ui.el('div.grid.cols-2', { style: { gap: '16px', alignItems: 'start' } }, adapterCard(), meshCard()),
      ui.el('div', { style: { height: '16px' } }),
      ui.el('div.grid.cols-2', { style: { gap: '16px', alignItems: 'start' } }, identityCard(), maintenanceCard()),
    );
  },
  unmount() { ctx = null; },
};

// ---------------- Wi-Fi adapter ----------------
function adapterCard() {
  const result = ui.el('div');
  const ssid = ui.input({ placeholder: 'network name' });
  const pass = ui.input({ type: 'password', placeholder: 'password' });
  const hostname = ui.input({ placeholder: 'bleshark (optional)' });
  const savedIdx = ui.input({ type: 'number', min: 0, value: 0, style: { width: '90px' } });
  let randomize = true, useSaved = false;

  const start = ui.button('Associate', {
    variant: 'primary', icon: ICON.wifi,
    onClick: async () => {
      const target = useSaved ? { index: Number(savedIdx.value) || 0 } : { ssid: ssid.value.trim(), pass: pass.value };
      if (!useSaved && !target.ssid) { ui.toast('Enter an SSID or switch to a saved slot.', 'warn'); return; }
      ui.clear(result).append(ui.spinner('Associating…'));
      ctx.log('tx', `wifi adapter → ${useSaved ? 'saved #' + target.index : target.ssid}`);
      try {
        const v = await ctx.device.wifiAdapterStart(target, { randomizeMac: randomize, hostname: hostname.value.trim() || undefined });
        ui.clear(result).append(
          ui.el('div.row', { style: { marginBottom: '10px' } }, ui.badge('Associated', 'good')),
          ui.kv(scalarRows(v)),
          ui.el('div.warn-note', { style: { marginTop: '12px' } },
            'Associated. Routing host traffic through the device (SLIP tunnel → a tun interface) needs the local bridge / native CLI — the browser can command association and read status, but can\'t create a network interface.'),
          ui.button('Stop adapter', { variant: 'danger', size: 'sm', icon: ICON.stop, style: { marginTop: '10px' }, onClick: () => act('Stop adapter', () => ctx.device.wifiAdapterStop(), () => ui.clear(result)) }),
        );
        ctx.log('evt', `adapter up: ${JSON.stringify(v)}`);
      } catch (e) { ui.clear(result).append(ui.empty(ICON.x, 'Adapter did not come up', e.message)); }
    },
  });

  return ui.card('Wi-Fi adapter', { icon: ICON.wifi, sub: 'use the Nano as a host adapter', actions: start },
    ui.el('div.row', { style: { marginBottom: '12px' } }, ui.toggle('Use a saved network slot', useSaved, (v) => { useSaved = v; })),
    two(ui.field('SSID', ssid), ui.field('Password', pass)),
    ui.el('div.row', { style: { gap: '16px', marginTop: '12px', flexWrap: 'wrap', alignItems: 'flex-end' } },
      ui.el('div', { style: { minWidth: '150px' } }, ui.field('Saved slot #', savedIdx, 'if using a slot')),
      ui.el('div', { style: { minWidth: '160px' } }, ui.field('Hostname', hostname)),
      ui.toggle('Randomize MAC', randomize, (v) => { randomize = v; }),
    ),
    result,
  );
}

// ---------------- Shiver mesh ----------------
function meshCard() {
  const host = ui.el('div', {}, ui.spinner('Reading mesh…'));
  async function load() {
    try {
      const m = await ctx.device.meshStatus();
      const enabled = m.enabled ?? m.on ?? false;
      ui.clear(host).append(
        ui.el('div.row', { style: { marginBottom: '10px' } },
          ui.badge(enabled ? 'Enabled' : 'Disabled', enabled ? 'good' : 'neutral'),
          (m.nodes ?? m.peers) != null ? ui.badge(`${m.nodes ?? m.peers} node(s)`, 'info') : null),
        ui.kv(scalarRows(m)),
        ui.el('details', { style: { marginTop: '12px' } },
          ui.el('summary', { style: { cursor: 'pointer', color: 'var(--ink-2)', fontSize: '13px' } }, 'Experimental — nodes & ping (not in SDK)'),
          ui.el('div.row', { style: { gap: '10px', marginTop: '10px', flexWrap: 'wrap' } },
            ui.button('List nodes', { variant: 'ghost', size: 'sm', onClick: () => expCall('Mesh nodes', () => ctx.device.meshNodes()) }),
            ui.button('Ping', { variant: 'ghost', size: 'sm', onClick: () => expCall('Mesh ping', () => ctx.device.meshPing()) }),
          )),
      );
    } catch { ui.clear(host).append(ui.el('p.muted', {}, 'Mesh status unavailable.')); }
  }
  load();
  return ui.card('Shiver mesh', { icon: ICON.broadcast, actions: ui.button('Refresh', { variant: 'ghost', size: 'sm', icon: ICON.refresh, onClick: () => load() }) }, host);
}

// ---------------- Identity & status ----------------
function identityCard() {
  const host = ui.el('div', {}, ui.spinner('Reading…'));
  async function load() {
    try {
      const [info, status] = await Promise.all([ctx.device.deviceInfo(), ctx.device.systemStatus().catch(() => ({}))]);
      ui.clear(host).append(
        ui.kv(scalarRows(info)),
        Object.keys(status).length ? ui.el('div', { style: { marginTop: '10px' } },
          ui.el('div.muted', { style: { fontSize: '11px', textTransform: 'uppercase', letterSpacing: '.5px', margin: '4px 0 8px' } }, 'Live status'),
          ui.kv(scalarRows(status))) : null,
      );
    } catch (e) { ui.clear(host).append(ui.empty(ICON.x, 'Could not read device', e.message)); }
  }
  load();
  return ui.card('Identity & status', { icon: ICON.chip, actions: ui.button('Refresh', { variant: 'ghost', size: 'sm', icon: ICON.refresh, onClick: () => load() }) }, host);
}

// ---------------- Maintenance ----------------
function maintenanceCard() {
  return ui.card('Maintenance', { icon: ICON.gear },
    ui.el('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
      row('Stop all tasks', 'Halt any running scan / advert / monitor / stream.',
        ui.button('Stop', { variant: 'ghost', icon: ICON.stop, onClick: () => act('Stop all', () => ctx.device.stopTask()) })),
      row('Reset BLE stack', 'Force a clean reset of the Bluetooth stack.',
        ui.button('Reset BLE', { variant: 'ghost', icon: ICON.refresh, onClick: () => act('BLE reset', () => ctx.device.bleReset()) })),
      ui.el('div.warn-note', {}, 'Experimental below — these opcodes exist in the protocol but are not wired into the official SDK, so current firmware may not support them.'),
      row('Reboot device', 'Restart the Nano. It drops the USB link — reconnect after.',
        ui.button('Reboot', { variant: 'danger', icon: ICON.power, onClick: () => rebootFlow() })),
      row('Read settings', 'Dump the device settings object (experimental).',
        ui.button('Settings', { variant: 'ghost', icon: ICON.gear, onClick: () => expCall('Settings', () => ctx.device.settingsGet()) })),
    ),
  );
}

function rebootFlow() {
  const m = ui.modal({
    title: 'Reboot device?',
    body: ui.el('p', { style: { color: 'var(--ink-2)', lineHeight: '1.6' } }, 'The Nano will restart and the USB connection will drop. You\'ll need to reconnect afterwards.'),
    actions: [
      ui.button('Cancel', { variant: 'ghost', onClick: () => m.close() }),
      ui.button('Reboot', { variant: 'danger', icon: ICON.power, onClick: async () => {
        m.close();
        ctx.log('tx', 'reboot (experimental)');
        try { await ctx.device.reboot(); ui.toast('Reboot command sent.', 'success'); }
        catch (e) {
          const t = /timeout/i.test(e.message);
          ui.toast(t ? 'Reboot sent (no ack — expected if it rebooted).' : `Reboot failed: ${e.message}`, t ? 'success' : 'error', 7000);
        }
      } }),
    ],
  });
}

// ---------------- helpers ----------------
async function act(label, fn, after) {
  try { await fn(); ui.toast(`${label} ✓`, 'success'); ctx.log('tx', label); after?.(); }
  catch (e) { fail(label, e); }
}
async function expCall(label, fn) {
  ctx.log('tx', `${label} (experimental)`);
  try {
    const v = await fn();
    ui.toast(`${label} ✓`, 'success');
    jsonModal(label, v);
  } catch (e) {
    const unsupported = /unsupported|unknown|not.?found|forbidden|timeout/i.test(e.message);
    ui.toast(`${label}: ${unsupported ? 'not supported by this firmware' : e.message}`, 'error', 6000);
  }
}
function jsonModal(title, obj) {
  ui.modal({
    title,
    width: '520px',
    body: ui.el('pre', { style: { margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: '12.5px', color: 'var(--ink)' } }, JSON.stringify(obj, null, 2)),
  });
}
function scalarRows(obj) {
  return Object.entries(obj || {}).filter(([, v]) => v != null && typeof v !== 'object').map(([k, v]) => [humanize(k), fmt(v)]);
}
function fail(what, e) { ctx?.log?.('err', `${what}: ${e.message}`); ui.toast(`${what} failed: ${e.message}`, 'error', 5000); }
function row(title, desc, action) {
  return ui.el('div.row', { style: { justifyContent: 'space-between', gap: '12px', alignItems: 'center', flexWrap: 'wrap' } },
    ui.el('div', { style: { minWidth: '200px' } }, ui.el('div', { style: { fontWeight: '600', fontSize: '13.5px' } }, title), ui.el('div.muted', { style: { fontSize: '12px' } }, desc)),
    action);
}
function two(a, b) { return ui.el('div.grid.cols-2', { style: { gap: '12px' } }, a, b); }
function humanize(k) { return String(k).replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()); }
function fmt(v) { return typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v); }
