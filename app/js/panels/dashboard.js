// Dashboard — device identity, live health, quick jump-offs. Reference panel.
//
// The firmware answers device_info / system_status / mesh_status with RAW JSON
// (the SDK passes serde_json::Value straight through), so we don't hard-code a
// guessed field list — we render whatever the device actually sends, giving the
// keys we DO know good labels + units and humanizing the rest. Known keys are
// grounded in the Rust CLI/SDK: device_info -> {serial, version, mode, ...};
// system_status -> {battery_pct, heap_free, uptime_s, mesh:{enabled,...}, ...};
// mesh_status -> {enabled, ...}.
import * as ui from '../ui.js';
import { ICON } from '../icons.js';

let timer = null;

// Nice labels + a sensible display order for well-known identity fields. Any
// field the firmware returns that isn't listed here is still shown (humanized).
const INFO_LABELS = {
  serial: 'Serial', version: 'Firmware', firmware: 'Firmware', fw: 'Firmware',
  mode: 'Mode', model: 'Model', name: 'Name', mac: 'MAC', bt_mac: 'BT MAC',
  wifi_mac: 'Wi-Fi MAC', chip: 'Chip', chip_model: 'Chip', cores: 'Cores',
  flash: 'Flash', flash_size: 'Flash', region: 'Region', hw: 'Hardware',
  hw_rev: 'HW rev', sdk: 'SDK', idf: 'ESP-IDF', build: 'Build',
};
const INFO_ORDER = ['model', 'name', 'serial', 'version', 'firmware', 'fw', 'mode',
  'chip', 'chip_model', 'cores', 'mac', 'wifi_mac', 'bt_mac', 'flash', 'flash_size',
  'region', 'hw', 'hw_rev', 'build', 'sdk', 'idf'];

const MESH_LABELS = {
  enabled: 'Enabled', paused: 'Paused', nodes: 'Nodes', peers: 'Peers',
  channel: 'Channel', phy: 'PHY', role: 'Role', rssi: 'RSSI', id: 'Mesh ID',
  name: 'Network', group: 'Group', tx_ok: 'TX ok', rx_ok: 'RX ok', queue: 'Queue',
};

const STATUS_LABELS = {
  temp: 'Temp', temperature: 'Temp', cpu: 'CPU', cpu_pct: 'CPU',
  flash_free: 'Flash free', flash_used: 'Flash used', min_heap: 'Min heap',
  heap_total: 'Heap total', rssi: 'RSSI', channel: 'Channel', ip: 'IP',
  sta_ip: 'STA IP', voltage: 'Voltage', charging: 'Charging',
};
// Keys already surfaced by the three primary tiles or by the mesh card.
const STATUS_PRIMARY = new Set(['uptime_s', 'uptime', 'uptime_ms', 'uptime_sec',
  'heap_free', 'free_heap', 'heap', 'battery_pct', 'battery', 'batt', 'mesh']);

export default {
  id: 'dashboard',
  title: 'Dashboard',
  icon: ICON.dashboard,
  subtitle: 'Device identity, live health, and quick actions.',

  async mount(root, ctx) {
    const { device } = ctx;
    const statHost = ui.el('div.grid.cols-3');
    const infoHost = ui.el('div');
    const meshHost = ui.el('div');
    let meshLoaded = false;

    root.append(
      ui.el('div.grid.cols-2', { style: { marginBottom: '16px' } },
        ui.card('Identity', { icon: ICON.chip, actions: ui.button('Refresh', { variant: 'ghost', size: 'sm', icon: ICON.refresh, onClick: () => loadInfo() }) }, infoHost),
        ui.card('Live status', { icon: ICON.bolt, sub: 'auto-refreshing' }, statHost),
      ),
      ui.el('div.grid.cols-2', {},
        ui.card('Shiver mesh', { icon: ICON.broadcast }, meshHost),
        ui.card('Jump to', { icon: ICON.target },
          ui.el('div.grid.cols-2', { style: { gap: '10px' } },
            jump(ctx, 'ble', 'Bluetooth LE', ICON.bluetooth),
            jump(ctx, 'wifi', 'Wi-Fi recon', ICON.wifi),
            jump(ctx, 'ir', 'Infrared', ICON.ir),
            jump(ctx, 'hid', 'HID inject', ICON.hid),
          )),
      ),
    );

    async function loadInfo() {
      try {
        const info = await device.deviceInfo();
        const rows = orderedEntries(info, INFO_ORDER)
          .filter(([, v]) => !isObject(v))
          .map(([k, v]) => [labelFor(k, INFO_LABELS), formatValue(k, v)]);
        ui.clear(infoHost).append(rows.length
          ? ui.kv(rows)
          : ui.empty(ICON.chip, 'No identity fields returned', 'The device answered but sent no data.'));
      } catch (e) {
        ui.clear(infoHost).append(ui.empty(ICON.x, 'Could not read identity', e.message));
      }
    }

    async function loadStatus() {
      try {
        const s = await device.systemStatus();
        const uptimeS = pick(s, ['uptime_s', 'uptime_sec', 'uptime']);
        const uptimeMs = uptimeS != null ? uptimeS * 1000 : (s.uptime_ms ?? null);
        const heap = pick(s, ['heap_free', 'free_heap', 'heap']);
        const batt = pick(s, ['battery_pct', 'battery', 'batt']);

        const tiles = [
          ui.stat('Uptime', uptimeMs != null ? ui.fmtDuration(uptimeMs) : '—', { kind: 'accent' }),
          ui.stat('Free heap', heap != null ? ui.fmtBytes(heap) : '—'),
          ui.stat('Battery', batt != null ? `${batt}%` : '—',
            { kind: batt != null && Number(batt) < 20 ? 'warn' : 'good' }),
        ];
        // Surface any other scalar the firmware reports (temp, cpu, flash, rssi…)
        // so nothing useful stays hidden behind a fixed field list.
        for (const [k, v] of Object.entries(s)) {
          if (isObject(v) || STATUS_PRIMARY.has(k)) continue;
          tiles.push(ui.stat(labelFor(k, STATUS_LABELS), formatValue(k, v), { sub: 'live' }));
        }
        ui.clear(statHost).append(...tiles);

        // If the dedicated mesh command isn't available, fall back to the mesh
        // block nested inside system_status.
        if (!meshLoaded && isObject(s.mesh)) renderMesh(s.mesh);
      } catch (e) { /* transient read failure — keep the last good tiles */ }
    }

    async function loadMesh() {
      try {
        const m = await device.meshStatus();
        renderMesh(m);
        meshLoaded = true;
      } catch (e) {
        if (!meshLoaded) ui.clear(meshHost).append(ui.el('p.muted', {}, 'Reading mesh from live status…'));
      }
    }

    function renderMesh(m) {
      const enabled = pick(m, ['enabled', 'on', 'active']) ?? false;
      const paused = pick(m, ['paused', 'suspended']);
      const nodes = pick(m, ['nodes', 'peers', 'node_count']);
      const rows = Object.entries(m)
        .filter(([k, v]) => !isObject(v) && !['enabled', 'on', 'active', 'paused', 'suspended'].includes(k))
        .map(([k, v]) => [labelFor(k, MESH_LABELS), formatValue(k, v)]);
      ui.clear(meshHost).append(ui.el('div', {},
        ui.el('div.row', { style: { marginBottom: '10px' } },
          ui.badge(enabled ? 'Enabled' : 'Disabled', enabled ? 'good' : 'neutral'),
          paused ? ui.badge('Paused', 'warn') : null,
          nodes != null ? ui.badge(`${nodes} node${Number(nodes) === 1 ? '' : 's'}`, 'info') : null),
        rows.length
          ? ui.kv(rows)
          : ui.el('p.muted', {}, enabled ? 'Mesh active — no extra details reported.' : 'Shiver mesh is off.')));
    }

    await loadInfo();
    await loadStatus();
    await loadMesh();
    timer = setInterval(loadStatus, 3000);
  },

  unmount() { if (timer) { clearInterval(timer); timer = null; } },
};

function jump(ctx, id, label, icon) {
  return ui.el('button.btn', { style: { justifyContent: 'flex-start', padding: '14px', height: 'auto' }, onClick: () => ctx.go(id) },
    ui.el('span.btn-ico', { html: icon, style: { color: 'var(--accent)' } }), ui.el('span', {}, label));
}

// ---- generic rendering helpers (schema-agnostic) ----
const isObject = (v) => v != null && typeof v === 'object' && !Array.isArray(v);

function pick(o, keys) {
  for (const k of keys) if (o && o[k] != null) return o[k];
  return null;
}

function labelFor(k, map) { return map[k] || humanize(k); }

function humanize(k) {
  return String(k).replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

// Entries in a preferred order first, then any remaining non-null keys as-is.
function orderedEntries(o, order) {
  const seen = new Set();
  const out = [];
  for (const k of order) if (o[k] != null) { out.push([k, o[k]]); seen.add(k); }
  for (const [k, v] of Object.entries(o)) if (!seen.has(k) && v != null) out.push([k, v]);
  return out;
}

// Format a scalar value using unit hints inferred from its key name.
function formatValue(k, v) {
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (Array.isArray(v)) return v.length ? v.join(', ') : '—';
  if (typeof v === 'number') {
    const key = k.toLowerCase();
    if (/(heap|flash|ram|_mem|bytes|_size|free_?space)/.test(key) && Math.abs(v) >= 1024) return ui.fmtBytes(v);
    if (/uptime/.test(key)) return ui.fmtDuration(/(_ms|millis)/.test(key) ? v : v * 1000);
    if (/(_ms$|millis)/.test(key)) return ui.fmtDuration(v);
    if (/(pct|percent|battery)/.test(key)) return `${v}%`;
    if (/rssi/.test(key)) return `${v} dBm`;
    if (/temp/.test(key)) return `${v}°C`;
    if (/voltage|_mv$/.test(key)) return /_mv$/.test(key) ? `${v} mV` : `${v} V`;
    if (/(freq|_mhz)/.test(key)) return `${v} MHz`;
    return v.toLocaleString();
  }
  return String(v);
}
