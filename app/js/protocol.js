// Wire protocol for the BLEShark Nano host link.
// Byte-for-byte port of core/src/{protocol,frame,response,crc}.rs.
// Pure functions + constants; no I/O here.

export const MAGIC = Uint8Array.from([0xb5, 0x5a, 0xc1]);
// The device's OLED "display stream" rides the same serial link on its own magic
// (device -> host). Non-control bytes; our demuxer surfaces them as log bytes.
export const PIXEL_MAGIC = Uint8Array.from([0xaa, 0x55, 0xf0]);
export const VERSION = 0x01;
export const MAX_PAYLOAD = 512;
export const HDR_LEN = 6; // version, type, seq_le(2), len_le(2)
export const BAUD = 921600;
export const ESPRESSIF_VID = 0x303a;

// Packet types
export const PKT_COMMAND = 0x10;
export const PKT_RESPONSE = 0x11;
export const PKT_EVENT = 0x12;
export const PKT_ERROR = 0x7f;

// Opcode groups (high byte): group<<8 | index
export const CMD = {
  DEVICE_INFO: 0x0001,
  SYSTEM_STATUS: 0x0002,
  OLED_STREAM_SET: 0x0004,  // experimental: enable device→host display stream
  REBOOT: 0x0005,
  OTA_UPDATE: 0x0006,
  SETTINGS_GET: 0x0007,
  SETTINGS_SET: 0x0008,
  // WiFi
  WIFI_SCAN: 0x0100,
  WIFI_SAVED_LIST: 0x0101,
  WIFI_SAVED_ADD: 0x0102,
  WIFI_SAVED_DELETE: 0x0103,
  WIFI_PORTAL: 0x0113,
  PORTAL_RESP: 0x0116,
  WIFI_RAW_TX: 0x0120,
  WIFI_RAW_MONITOR: 0x0121,
  WIFI_ADAPTER: 0x0122,
  // BLE
  BLE_SCAN: 0x0200,
  BLE_LIST: 0x0201,
  BLE_KEEPALIVE: 0x0202,
  BLE_RESET: 0x0203,
  BLE_HID: 0x0211,
  BLE_HID_SEND: 0x0212,
  BLE_ADV: 0x0213,
  BLE_SERVE: 0x0214,
  BLE_CHAR_SET: 0x0215,
  BLE_GATT_CONNECT: 0x0220,
  BLE_GATT_ENUM: 0x0221,
  BLE_GATT_READ: 0x0222,
  BLE_GATT_WRITE: 0x0223,
  BLE_GATT_SUBSCRIBE: 0x0224,
  BLE_GATT_UNSUBSCRIBE: 0x0225,
  // IR
  IR_RX: 0x0300,
  IR_TX: 0x0310,
  IR_TVBGONE: 0x0311,
  IR_RAW_TX: 0x0320,
  // Mesh
  MESH_STATUS: 0x0400,
  MESH_NODES: 0x0401,   // experimental: not wired in the Rust SDK
  MESH_PING: 0x0402,    // experimental: not wired in the Rust SDK
  // Files
  FILES_LIST: 0x0500,
  FILES_READ_CHUNK: 0x0501,
  FILES_WRITE: 0x0502,
  FILES_DELETE: 0x0503,
  // Control
  STOP: 0x7f00,
};

// Mesh scope prefix (scopable commands lead args with this byte)
export const SCOPE_LOCAL = 0;
export const SCOPE_FLEET = 1;
export const SCOPE_LIST = 2;

// Response flags
export const RESP_JSON = 1 << 0;
export const RESP_MORE = 1 << 1;
export const RESP_BINARY = 1 << 2;

// Error codes
export const ERR = {
  OK: 0,
  BAD_FRAME: 1,
  UNSUPPORTED_VERSION: 2,
  FORBIDDEN: 3,
  UNKNOWN_COMMAND: 4,
  BUSY: 5,
  INTERNAL: 6,
  BAD_ARGS: 7,
  NOT_FOUND: 8,
};
export const ERR_NAME = {
  0: 'ok',
  1: 'bad frame',
  2: 'unsupported version',
  3: 'forbidden',
  4: 'unknown command',
  5: 'busy',
  6: 'internal error',
  7: 'bad args',
  8: 'not found',
};

// Event ids
export const EVT = {
  SCAN_DONE: 0x0002,
  BLE_DEVICE: 0x0004,
  BLE_NOTIFY: 0x0005,
  WIFI_FRAME: 0x0006,
  ADAPTER_UP: 0x0007,
  BLE_WRITE: 0x0008,
  BLE_CONNECT: 0x0009,
  BLE_SUBSCRIBE: 0x000a,
  BLE_HID_OUTPUT: 0x000b,
  WIFI_DEVICE: 0x000c,
  IR: 0x000d,
  PORTAL_REQUEST: 0x000e,
};

// CRC16-CCITT / CCITT-FALSE (init 0xFFFF, poly 0x1021, no reflection).
// Check: crc16(b"123456789", 0xFFFF) == 0x29B1.
export function crc16(data, init = 0xffff) {
  let crc = init & 0xffff;
  for (let i = 0; i < data.length; i++) {
    crc ^= (data[i] << 8) & 0xffff;
    for (let b = 0; b < 8; b++) {
      if (crc & 0x8000) crc = ((crc << 1) ^ 0x1021) & 0xffff;
      else crc = (crc << 1) & 0xffff;
    }
  }
  return crc & 0xffff;
}

const te = new TextEncoder();

/** Encode an arbitrary frame: magic, version, type, seq_le, len_le, payload, crc_le. */
export function encodeFrame(typ, seq, payload) {
  const covered = new Uint8Array(HDR_LEN + payload.length);
  covered[0] = VERSION;
  covered[1] = typ & 0xff;
  covered[2] = seq & 0xff;
  covered[3] = (seq >> 8) & 0xff;
  covered[4] = payload.length & 0xff;
  covered[5] = (payload.length >> 8) & 0xff;
  covered.set(payload, HDR_LEN);
  const crc = crc16(covered, 0xffff);
  const out = new Uint8Array(MAGIC.length + covered.length + 2);
  out.set(MAGIC, 0);
  out.set(covered, MAGIC.length);
  out[MAGIC.length + covered.length] = crc & 0xff;
  out[MAGIC.length + covered.length + 1] = (crc >> 8) & 0xff;
  return out;
}

/** Encode a PKT_COMMAND: u16 opcode (le) followed by raw arg bytes. */
export function encodeCommand(seq, opcode, args) {
  const a = args ?? new Uint8Array(0);
  const payload = new Uint8Array(2 + a.length);
  payload[0] = opcode & 0xff;
  payload[1] = (opcode >> 8) & 0xff;
  payload.set(a, 2);
  return encodeFrame(PKT_COMMAND, seq, payload);
}

/** Frame a scopable command's args as [scope] + json (json omitted when empty). */
export function scopedArgs(scope, obj) {
  const isEmpty = !obj || Object.keys(obj).length === 0;
  if (isEmpty) return Uint8Array.from([scope & 0xff]);
  const json = te.encode(JSON.stringify(obj));
  const out = new Uint8Array(1 + json.length);
  out[0] = scope & 0xff;
  out.set(json, 1);
  return out;
}

/** Frame a scopable command's args (JSON) for local execution: [0] + json. */
export function localArgs(obj) { return scopedArgs(SCOPE_LOCAL, obj); }

/** Frame args for FLEET execution across all paired Shiver nodes: [1] + json. */
export function fleetArgs(obj) { return scopedArgs(SCOPE_FLEET, obj); }

/** Encode a JSON object to arg bytes (no scope prefix). */
export function jsonArgs(obj) {
  if (!obj) return new Uint8Array(0);
  return te.encode(JSON.stringify(obj));
}

/** Parse a RESPONSE/EVENT header prefix -> {cmd, error, flags, data}. null if short. */
export function parseResponseHeader(payload) {
  if (payload.length < 4) return null;
  return {
    cmd: payload[0] | (payload[1] << 8),
    error: payload[2],
    flags: payload[3],
    data: payload.subarray(4),
  };
}

export const hasMore = (flags) => (flags & RESP_MORE) !== 0;
export const isJson = (flags) => (flags & RESP_JSON) !== 0;
export const isBinary = (flags) => (flags & RESP_BINARY) !== 0;
