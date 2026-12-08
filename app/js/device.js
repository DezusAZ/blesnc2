// High-level typed device client. Async port of core/src/client.rs.
// Every panel talks to the hardware through this object.

import {
  CMD, EVT, ERR, RESP_JSON, localArgs, jsonArgs, fleetArgs,
} from './protocol.js';
import { Transport, DeviceError, decode } from './transport.js';
import { irTxWire } from './ir_lib.js';

const te = new TextEncoder();

// ---- option -> wire-JSON helpers (mirror model.rs; emit only non-defaults) ----
export function wifiScanArgs(o = {}) {
  const m = {};
  if (o.active) m.active = true;
  if (o.dwellMs != null) m.dwell_ms = o.dwellMs;
  if (o.channel != null) m.channel = o.channel;
  if (o.hideHidden) m.show_hidden = false;
  if (o.ssid != null) m.ssid = o.ssid;
  if (o.bssid != null) m.bssid = o.bssid;
  return m;
}
export function bleScanArgs(o = {}) {
  const m = {};
  if (o.durationMs != null) m.duration_ms = o.durationMs;
  if (o.passive) m.active = false;
  if (o.interval != null) m.interval = o.interval;
  if (o.window != null) m.window = o.window;
  if (o.dedup) m.dedup = true;
  if (o.scanPhy != null) m.scan_phy = o.scanPhy;
  return m;
}
export function gattConnectArgs(address, o = {}) {
  const m = { address };
  if ((o.addrType ?? 0) !== 0) m.addr_type = o.addrType;
  if (o.timeoutMs != null) m.timeout_ms = o.timeoutMs;
  if (o.minInterval != null) m.min_interval = o.minInterval;
  if (o.maxInterval != null) m.max_interval = o.maxInterval;
  if (o.latency != null) m.latency = o.latency;
  if (o.supervisionTimeout != null) m.supervision_timeout = o.supervisionTimeout;
  if (o.secure) m.secure = true;
  if (o.bond) m.bond = true;
  if (o.mitm) m.mitm = true;
  if (o.sc) m.sc = true;
  if (o.ioCap != null) m.io_cap = o.ioCap;
  if (o.passkey != null) m.passkey = o.passkey;
  return m;
}

export function hexEncode(bytes) {
  let s = '';
  for (const b of bytes) s += b.toString(16).padStart(2, '0');
  return s;
}
export function hexDecode(str) {
  const clean = (str || '').replace(/[^0-9a-fA-F]/g, '');
  const n = clean.length >> 1;
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = parseInt(clean.substr(i * 2, 2), 16);
  return out;
}

export class Device {
  constructor(connection, opts = {}) {
    this.conn = connection;
    this.t = new Transport(connection, opts);
  }
  get isOpen() { return this.conn.isOpen; }
  async close() { await this.conn.close(); }

  // ---------------- System ----------------
  deviceInfo() { return this.t.jsonCommand(CMD.DEVICE_INFO, new Uint8Array(0)); }
  systemStatus() { return this.t.jsonCommand(CMD.SYSTEM_STATUS, new Uint8Array(0)); }
  meshStatus() { return this.t.jsonCommand(CMD.MESH_STATUS, new Uint8Array(0)); }
  stopTask() { return this.t.commandOk(CMD.STOP, localArgs({})); }

  // ---------------- System / control ----------------
  /** Associate the device to a network as a host Wi-Fi adapter. `target` is
   *  {index} (saved slot) or {ssid, pass}. Full host networking needs the local
   *  bridge's SLIP tunnel; this commands association and returns the up-event. */
  async wifiAdapterStart(target, config = {}) {
    const params = {};
    if (target.index != null) params.index = Number(target.index);
    else { params.ssid = target.ssid; params.pass = target.pass || ''; }
    if (config.randomizeMac) params.randomize_mac = true;
    if (config.hostname) params.hostname = config.hostname;
    await this.t.commandOk(CMD.WIFI_ADAPTER, localArgs(params), 25000);
    const { body } = await this.t.waitForEvent(EVT.ADAPTER_UP, 25000);
    const v = JSON.parse(decode(body));
    if (v.up !== true) throw new DeviceError(-1, 'adapter failed to associate');
    return v;
  }
  wifiAdapterStop() { return this.stopTask(); }

  // Experimental — these opcodes exist in the protocol but are NOT wired into the
  // Rust SDK, so the firmware may not implement them. UI labels them as such.
  /** Experimental: enable/disable the device→host OLED display stream. The exact
   *  arg shape is undocumented; we send a few plausible keys so at least one hits. */
  oledStreamSet(on, opts = {}) {
    const args = { enabled: !!on, on: !!on, stream: !!on };
    if (opts.fps != null) args.fps = opts.fps;
    if (opts.intervalMs != null) args.interval_ms = opts.intervalMs;
    // System-group commands (device_info/system_status/…) are UNSCOPED, so send
    // this one unscoped too (opts.scoped forces the scoped form for A/B testing).
    return this.t.commandOk(CMD.OLED_STREAM_SET, opts.scoped ? localArgs(args) : jsonArgs(args), 4000);
  }
  /** Subscribe to raw serial bytes (where the AA:55:F0 pixel stream lands). */
  onRawBytes(handler) { return this.t.onLogBytes(handler); }

  reboot() { return this.t.commandOk(CMD.REBOOT, localArgs({}), 3000); }
  settingsGet() { return this.t.jsonCommand(CMD.SETTINGS_GET, new Uint8Array(0)); }
  settingsSet(obj) { return this.t.jsonCommand(CMD.SETTINGS_SET, jsonArgs(obj || {})); }
  meshNodes() { return this.t.jsonCommand(CMD.MESH_NODES, new Uint8Array(0)); }
  meshPing(target) { return this.t.jsonCommand(CMD.MESH_PING, jsonArgs(target != null ? { target } : {})); }

  // ---------------- Shiver mesh: fleet execution ----------------
  /** Run a scopable command across ALL paired Shiver nodes (SCOPE_FLEET=1).
   *  Grounded in the real protocol scope byte, though the SDK only ships LOCAL. */
  meshExec(opcode, args = {}) { return this.t.jsonCommand(opcode, fleetArgs(args), 20000); }

  // ---------------- Wi-Fi ----------------
  /** Run a scan; aggregate EVT_WIFI_DEVICE by BSSID until SCAN_DONE.
   *  `onNetwork(net, all)` fires live per beacon/probe response. */
  wifiScan(opts = {}, onNetwork) {
    const guard = (opts.dwellMs ? opts.dwellMs * 15 : 20000) + 15000;
    return this._scan(CMD.WIFI_SCAN, wifiScanArgs(opts), EVT.WIFI_DEVICE, 'bssid', guard, onNetwork);
  }
  async wifiSavedList() {
    const v = await this.t.jsonCommand(CMD.WIFI_SAVED_LIST, new Uint8Array(0));
    return v.networks || [];
  }
  async wifiSavedAdd(ssid, pass) {
    const v = await this.t.jsonCommand(CMD.WIFI_SAVED_ADD, jsonArgs({ ssid, pass }));
    return v.count ?? 0;
  }
  async wifiSavedDelete(index) {
    const v = await this.t.jsonCommand(CMD.WIFI_SAVED_DELETE, jsonArgs({ index }));
    return v.count ?? 0;
  }
  /** Start promiscuous capture. filter = raw params object (see monitor filter). */
  wifiMonitorStart(channel, filter = {}, associate = null) {
    const params = { ...filter, channel };
    if (associate) { params.ssid = associate.ssid; params.pass = associate.pass ?? ''; }
    return this.t.commandOk(CMD.WIFI_RAW_MONITOR, jsonArgs(params));
  }
  wifiMonitorStartSaved(channel, filter = {}, savedIndex) {
    return this.t.commandOk(CMD.WIFI_RAW_MONITOR, jsonArgs({ ...filter, channel, index: savedIndex }));
  }
  /** Inject one raw 802.11 MAC frame (no FCS) on channel (0 = current). */
  async wifiRawTx(frame, channel = 0) {
    const args = new Uint8Array(1 + frame.length);
    args[0] = channel & 0xff;
    args.set(frame, 1);
    const v = await this.t.jsonCommand(CMD.WIFI_RAW_TX, args);
    return v.tx_ok !== false;
  }
  /** Register a handler for each captured 802.11 frame (raw bytes). */
  onWifiFrame(handler) { return this.t.on(EVT.WIFI_FRAME, handler); }

  /** Start captive portal; returns effective AP identity. */
  wifiPortalStart(opts = {}) {
    const m = { host_content: !!opts.hostContent };
    for (const [k, wire] of [
      ['ssid', 'ssid'], ['pass', 'pass'], ['channel', 'channel'], ['maxClients', 'max_clients'],
      ['mac', 'mac'], ['ip', 'ip'], ['netmask', 'netmask'], ['beaconMs', 'beacon_ms'],
      ['detailedCapture', 'detailed_capture'], ['hostTimeoutMs', 'host_timeout_ms'],
    ]) if (opts[k] != null) m[wire] = opts[k];
    if (opts.hidden) m.hidden = true;
    if (opts.randomMac) m.random_mac = true;
    return this.t.jsonCommand(CMD.WIFI_PORTAL, localArgs(m));
  }
  onPortalRequest(handler) {
    return this.t.on(EVT.PORTAL_REQUEST, (body) => { try { handler(JSON.parse(decode(body))); } catch {} });
  }
  /** Stream a whole HTTP response body to an outstanding portal request. */
  async portalRespBody(reqId, status, contentType, body) {
    const DATA_MAX = 384;
    const total = body.length;
    if (total === 0) return this._portalRespChunk(reqId, 0, 0, status, contentType, new Uint8Array(0));
    let offset = 0;
    while (offset < total) {
      const end = Math.min(offset + DATA_MAX, total);
      const chunk = body.subarray(offset, end);
      const ct = offset === 0 ? contentType : '';
      const st = offset === 0 ? status : 0;
      await this._portalRespChunk(reqId, offset, total, st, ct, chunk);
      offset = end;
    }
  }
  async _portalRespChunk(reqId, offset, total, status, contentType, data) {
    const ct = te.encode(contentType || '');
    const ctLen = Math.min(ct.length, 255);
    const head = 2 + 4 + 4 + 2 + 1;
    const args = new Uint8Array(head + ctLen + data.length);
    const dv = new DataView(args.buffer);
    dv.setUint16(0, reqId, true);
    dv.setUint32(2, offset, true);
    dv.setUint32(6, total, true);
    dv.setUint16(10, status, true);
    args[12] = ctLen;
    args.set(ct.subarray(0, ctLen), 13);
    args.set(data, 13 + ctLen);
    await this.t.commandOk(CMD.PORTAL_RESP, args);
  }

  // ---------------- BLE ----------------
  /** Scan for BLE devices. `onDevice(dev, all)` fires live per advertisement. */
  bleScan(opts = {}, onDevice) {
    const guard = (opts.durationMs || 10000) + 15000;
    return this._scan(CMD.BLE_SCAN, bleScanArgs(opts), EVT.BLE_DEVICE, 'address', guard, onDevice);
  }
  async bleList() {
    const v = await this.t.jsonCommand(CMD.BLE_LIST, new Uint8Array(0));
    return v.devices || [];
  }
  bleKeepalive(on) { return this.t.commandOk(CMD.BLE_KEEPALIVE, jsonArgs({ enabled: !!on })); }
  bleReset() { return this.t.jsonCommand(CMD.BLE_RESET, new Uint8Array(0)); }
  bleAdv(spec) { return this.t.commandOk(CMD.BLE_ADV, jsonArgs(spec)); }
  bleServe(spec) { return this.t.commandOk(CMD.BLE_SERVE, jsonArgs(spec)); }
  bleCharSet(spec) { return this.t.commandOk(CMD.BLE_CHAR_SET, jsonArgs(spec)); }
  bleHidStart(spec) { return this.t.jsonCommand(CMD.BLE_HID, jsonArgs(spec)); }
  bleHidSend(spec) { return this.t.commandOk(CMD.BLE_HID_SEND, jsonArgs(spec)); }
  /** Register a handler for peripheral events (write/connect/subscribe/hid_output). */
  onBleEvent(handler) {
    const kinds = { [EVT.BLE_WRITE]: 'write', [EVT.BLE_CONNECT]: 'connect', [EVT.BLE_SUBSCRIBE]: 'subscribe', [EVT.BLE_HID_OUTPUT]: 'hid_output' };
    const offs = Object.entries(kinds).map(([id, kind]) =>
      this.t.on(Number(id), (body) => {
        let v = {}; try { v = JSON.parse(decode(body)); } catch {}
        handler({ ...v, event: kind });
      }));
    return () => offs.forEach((o) => o());
  }

  // GATT central
  gattConnect(address, opts = {}) {
    // Be generous: secure pairing with a locked-down peripheral can take a while,
    // so we wait well past any explicit connect timeout (and default to 25s when
    // none is given — matching the firmware default that connects reliably).
    // Too-short a wait cuts off a pairing that would otherwise succeed.
    const respTimeout = opts.timeoutMs ? Math.max(20000, opts.timeoutMs + 5000) : 25000;
    return this.t.commandOk(CMD.BLE_GATT_CONNECT, jsonArgs(gattConnectArgs(address, opts)), respTimeout);
  }
  async gattEnum() {
    const v = await this.t.jsonCommand(CMD.BLE_GATT_ENUM, new Uint8Array(0), 20000);
    return v.services || [];
  }
  async gattRead(charUuid) {
    const v = await this.t.jsonCommand(CMD.BLE_GATT_READ, jsonArgs({ char: charUuid }));
    return hexDecode(v.hex || '');
  }
  gattWrite(charUuid, data, withResponse = true) {
    return this.t.commandOk(CMD.BLE_GATT_WRITE, jsonArgs({ char: charUuid, data: hexEncode(data), response: withResponse }));
  }
  gattSubscribe(charUuid, indicate = false) { return this.t.commandOk(CMD.BLE_GATT_SUBSCRIBE, jsonArgs({ char: charUuid, indicate })); }
  gattUnsubscribe(charUuid) { return this.t.commandOk(CMD.BLE_GATT_UNSUBSCRIBE, jsonArgs({ char: charUuid })); }
  onNotification(handler) {
    return this.t.on(EVT.BLE_NOTIFY, (body) => { try { handler(JSON.parse(decode(body))); } catch {} });
  }
  gattDisconnect() { return this.stopTask(); }

  // ---------------- IR ----------------
  // Wire format mirrors client.rs ir_tx: NUMERIC protocol id + uppercase hex data.
  // (Sending the protocol name made the Nano reply "bad args: unsupported action".)
  async irTx(code, repeats = 0) {
    return this._noteCmd(CMD.IR_TX, irTxWire(code, repeats));
  }
  irRawTx(raw) { return this._noteCmd(CMD.IR_RAW_TX, { khz: raw.khz, timings: raw.timings }); }
  irTvbgone() { return this._noteCmd(CMD.IR_TVBGONE, {}); }
  irRxStart() { return this._noteCmd(CMD.IR_RX, {}); }
  onIr(handler) {
    return this.t.on(EVT.IR, (body) => { try { handler(JSON.parse(decode(body))); } catch {} });
  }
  async _noteCmd(opcode, params) {
    const r = await this.t.transact(opcode, localArgs(params));
    if (r.error !== ERR.OK) throw new DeviceError(r.error, decode(r.body));
    if (!r.body.length) return null;
    try { return JSON.parse(decode(r.body)).note || null; } catch { return null; }
  }

  // ---------------- Files ----------------
  fileList() { return this.t.jsonCommand(CMD.FILES_LIST, new Uint8Array(0)); }
  fileDelete(path) { return this.t.jsonCommand(CMD.FILES_DELETE, jsonArgs({ path })); }
  async fileRead(path) {
    const MAX_FILE = 8 * 1024 * 1024;
    const RESP_MORE = 1 << 1;
    const chunks = [];
    let got = 0;
    for (;;) {
      const r = await this.t.transactChunk(CMD.FILES_READ_CHUNK, jsonArgs({ path, offset: got }));
      if (r.error !== ERR.OK) throw new DeviceError(r.error, decode(r.body));
      const d = r.body;
      if (d.length < 8) throw new Error('short file chunk');
      // Each chunk leads with an 8-byte [offset, total] header (le u32 each).
      const total = new DataView(d.buffer, d.byteOffset, 8).getUint32(4, true);
      if (total > MAX_FILE) throw new Error(`file size ${total} over ${MAX_FILE}-byte limit`);
      const payload = d.subarray(8);
      chunks.push(payload);
      got += payload.length;
      if (!(r.flags & RESP_MORE) || got >= total) break;
      if (payload.length === 0) break; // no-progress guard against a bogus stream
    }
    return concatU8(chunks);
  }
  async fileWrite(path, data) {
    if (!path || path.length > 47) throw new Error('device path must be 1..=47 bytes');
    const WRITE_CHUNK = 384;
    const pathBytes = te.encode(path);
    let offset = 0;
    do {
      const end = Math.min(offset + WRITE_CHUNK, data.length);
      const chunk = data.subarray(offset, end);
      const args = new Uint8Array(1 + pathBytes.length + 4 + chunk.length);
      args[0] = pathBytes.length;
      args.set(pathBytes, 1);
      new DataView(args.buffer).setUint32(1 + pathBytes.length, offset, true);
      args.set(chunk, 1 + pathBytes.length + 4);
      await this.t.commandOk(CMD.FILES_WRITE, args);
      offset = end;
    } while (offset < data.length);
  }

  // ---------------- internals ----------------
  async _scan(opcode, args, evtId, key, guardMs, onItem) {
    const map = new Map();
    let resolveDone;
    const done = new Promise((r) => (resolveDone = r));
    const offDev = this.t.on(evtId, (body) => {
      try {
        const o = JSON.parse(decode(body));
        if (o[key] != null) { map.set(o[key], o); try { onItem?.(o, map); } catch {} }
      } catch {}
    });
    const offDone = this.t.on(EVT.SCAN_DONE, () => resolveDone());
    const guard = new Promise((r) => setTimeout(r, guardMs));
    let startError = null;
    try {
      // Kick off the scan, but a slow or errored command ACK must NOT throw away
      // devices that already streamed in (some scans send their events before —
      // or instead of — a prompt ack). Capture the error rather than rejecting;
      // completion is driven by SCAN_DONE or the guard timeout.
      this.t.commandOk(opcode, localArgs(args)).catch((e) => { startError = e; });
      await Promise.race([done, guard]);
    } finally { offDev(); offDone(); }
    const items = [...map.values()];
    // Only surface a start error if the scan produced nothing — otherwise the
    // devices we captured are the meaningful result.
    if (!items.length && startError) throw startError;
    return items;
  }
}

function concatU8(chunks) {
  let n = 0; for (const c of chunks) n += c.length;
  const out = new Uint8Array(n); let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}
