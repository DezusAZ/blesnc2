// OpenDroneID / ASTM F3411 decoder — the "digital license plate" compliant drones
// broadcast over Wi-Fi Beacon, Wi-Fi NAN, and BLE. Each message is 25 bytes; a
// Message Pack (type 0xF) carries several. Byte layout verified against the
// opendroneid-core-c reference. We only decode; the panel handles transport.
//
// This is passive reception of a broadcast that is BY DESIGN public (it's meant
// to be received by anyone) — the same thing OpenDroneID phone apps do.

export const ODID_TYPE = { BASIC_ID: 0, LOCATION: 1, AUTH: 2, SELF_ID: 3, SYSTEM: 4, OPERATOR_ID: 5, PACK: 0xF };
export const MSG_LEN = 25;

// UA (aircraft) type → label (ASTM F3411 table).
export const UA_TYPE = ['None', 'Aeroplane', 'Helicopter/Multirotor', 'Gyroplane', 'Hybrid Lift',
  'Ornithopter', 'Glider', 'Kite', 'Free Balloon', 'Captive Balloon', 'Airship', 'Free Fall/Parachute',
  'Rocket', 'Tethered Powered', 'Ground Obstacle', 'Other'];

const i32le = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24));
const u16le = (b, o) => (b[o] | (b[o + 1] << 8));
const alt = (raw) => raw * 0.5 - 1000;
const ascii = (b, o, n) => { let s = ''; for (let i = o; i < o + n && i < b.length; i++) { const c = b[i]; if (c === 0) break; if (c >= 32 && c < 127) s += String.fromCharCode(c); } return s.trim(); };

export const msgType = (b, o = 0) => (b[o] >> 4) & 0xf;
export const msgVersion = (b, o = 0) => b[o] & 0xf;

// Decode one 25-byte message at offset o → typed object, or null.
export function decodeMessage(b, o = 0) {
  if (b.length - o < MSG_LEN) return null;
  const type = (b[o] >> 4) & 0xf;
  if ((b[o] & 0xf) > 2) return null; // protocol version sanity (0..2 in the wild)
  switch (type) {
    case ODID_TYPE.BASIC_ID:
      return { type, idType: (b[o + 1] >> 4) & 0xf, uaType: b[o + 1] & 0xf, id: ascii(b, o + 2, 20) };
    case ODID_TYPE.LOCATION: {
      const dir = b[o + 2];
      return {
        type,
        status: (b[o + 1] >> 4) & 0xf,
        heading: dir <= 179 ? dir : (dir >= 180 ? dir - 180 : dir), // 0..359 handled by EW flag; approx
        lat: i32le(b, o + 5) / 1e7,
        lon: i32le(b, o + 9) / 1e7,
        altGeo: alt(u16le(b, o + 15)),
        altBaro: alt(u16le(b, o + 13)),
        height: alt(u16le(b, o + 18)),
      };
    }
    case ODID_TYPE.SYSTEM:
      return { type, opLat: i32le(b, o + 2) / 1e7, opLon: i32le(b, o + 6) / 1e7 };
    case ODID_TYPE.OPERATOR_ID:
      return { type, operatorId: ascii(b, o + 2, 20) };
    case ODID_TYPE.SELF_ID:
      return { type, text: ascii(b, o + 2, 23) };
    default:
      return { type };
  }
}

// Decode a single message OR a Message Pack → array of messages.
export function decodeAny(b, o = 0) {
  if (((b[o] >> 4) & 0xf) === ODID_TYPE.PACK) {
    const size = b[o + 1] || MSG_LEN;
    const count = b[o + 2] || 0;
    const out = [];
    let p = o + 3;
    for (let i = 0; i < count && p + size <= b.length; i++) {
      const m = decodeMessage(b, p);
      if (m) out.push(m);
      p += size;
    }
    return out;
  }
  const m = decodeMessage(b, o);
  return m ? [m] : [];
}

// Merge messages into one consolidated drone record (latest wins per field).
export function foldMessages(msgs, into = {}) {
  for (const m of msgs) {
    if (m.type === ODID_TYPE.BASIC_ID && m.id) { into.id = m.id; into.uaType = m.uaType; }
    else if (m.type === ODID_TYPE.LOCATION) { into.lat = m.lat; into.lon = m.lon; into.altGeo = m.altGeo; into.height = m.height; into.heading = m.heading; }
    else if (m.type === ODID_TYPE.SYSTEM) { into.opLat = m.opLat; into.opLon = m.opLon; }
    else if (m.type === ODID_TYPE.OPERATOR_ID) { into.operatorId = m.operatorId; }
    else if (m.type === ODID_TYPE.SELF_ID) { into.selfId = m.text; }
  }
  return into;
}

// ---- transport extraction ----
// Wi-Fi beacon body = 12 fixed bytes (timestamp/interval/cap) + IEs. Find the
// OpenDroneID vendor IE (OUI FA:0B:BC) and return its ODID bytes; fall back to a
// robust scan for the message-pack signature (0xFx, 0x19=25, count 1..9) inside
// any vendor IE so we still catch it if the OUI differs by vendor.
export const ODID_WIFI_OUI = [0xfa, 0x0b, 0xbc];

export function odidFromBeaconBody(body) {
  let i = 12;
  while (i + 2 <= body.length) {
    const id = body[i], len = body[i + 1];
    if (i + 2 + len > body.length) break;
    if (id === 0xdd && len >= 4) {
      const content = body.subarray(i + 2, i + 2 + len); // includes 3-byte OUI
      const odid = locateOdid(content);
      if (odid) return odid;
    }
    i += 2 + len;
  }
  return null;
}

// content = vendor IE payload (OUI + vendor bytes). Locate the ODID start.
export function locateOdid(content) {
  // Strong anchor: a message pack — high nibble 0xF, size 0x19, count 1..9.
  for (let k = 0; k + 3 <= content.length; k++) {
    if (((content[k] >> 4) & 0xf) === 0xf && content[k + 1] === MSG_LEN && content[k + 2] >= 1 && content[k + 2] <= 9) {
      return content.subarray(k);
    }
  }
  // Fallback: a single message with a plausible header near the OUI/type bytes.
  for (let k = 0; k < Math.min(7, content.length); k++) {
    const t = (content[k] >> 4) & 0xf, v = content[k] & 0xf;
    if (t <= 5 && v <= 2 && content.length - k >= MSG_LEN) return content.subarray(k);
  }
  return null;
}

// BLE service data for UUID 0xFFFA: [0x0D app-code][counter][25-byte message].
// `sd` = the service-data bytes AFTER the 16-bit UUID.
export function odidFromBleServiceData(sd) {
  if (!sd || sd.length < 2) return null;
  const start = sd[0] === 0x0d ? 2 : 0; // skip app-code + counter if present
  return sd.length - start >= 1 ? sd.subarray(start) : null;
}

// ---- encoder (inverse of the decoder — for the responsible decoy broadcaster) ----
function newMsg() { return new Uint8Array(MSG_LEN); }
function sI32(m, o, v) { m[o] = v & 0xff; m[o + 1] = (v >> 8) & 0xff; m[o + 2] = (v >> 16) & 0xff; m[o + 3] = (v >> 24) & 0xff; }
function sU16(m, o, v) { m[o] = v & 0xff; m[o + 1] = (v >> 8) & 0xff; }

export function encodeBasicId(id, uaType = 2) {
  const m = newMsg(); m[0] = 0x00; m[1] = (1 << 4) | (uaType & 0xf);
  for (let i = 0; i < Math.min((id || '').length, 20); i++) m[2 + i] = id.charCodeAt(i);
  return m;
}
export function encodeLocation(lat, lon, altGeoM = 100, headingDeg = 0) {
  const m = newMsg(); m[0] = 0x10; m[2] = headingDeg & 0xff;
  sI32(m, 5, Math.round(lat * 1e7)); sI32(m, 9, Math.round(lon * 1e7));
  const a = Math.round((altGeoM + 1000) / 0.5); sU16(m, 13, a); sU16(m, 15, a);
  return m;
}
export function encodeSystem(opLat, opLon) {
  const m = newMsg(); m[0] = 0x40; sI32(m, 2, Math.round(opLat * 1e7)); sI32(m, 6, Math.round(opLon * 1e7));
  return m;
}
export function encodePack(msgs) {
  const out = new Uint8Array(3 + msgs.length * MSG_LEN);
  out[0] = 0xf0; out[1] = MSG_LEN; out[2] = msgs.length;
  msgs.forEach((m, i) => out.set(m, 3 + i * MSG_LEN));
  return out;
}
// A Wi-Fi beacon vendor IE carrying an ODID pack: DD len | OUI FA:0B:BC | 0x0D | counter | pack.
export function odidVendorIE(pack, counter = 0) {
  const body = Uint8Array.from([...ODID_WIFI_OUI, 0x0d, counter & 0xff, ...pack]);
  return Uint8Array.from([0xdd, body.length, ...body]);
}
