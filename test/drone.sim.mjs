// Verify the OpenDroneID decoder against synthetic messages with known values:
// Basic ID (drone id), Location (lat/lon/alt), System (operator lat/lon), packed
// into a Message Pack, wrapped in a Wi-Fi beacon vendor IE, then decoded.
import assert from 'node:assert';
import { decodeMessage, decodeAny, foldMessages, odidFromBeaconBody, ODID_WIFI_OUI, MSG_LEN, msgType,
  encodeBasicId, encodeLocation, encodeSystem, encodePack, odidVendorIE } from '../app/js/panels/drone_lib.js';

let pass = 0, fail = 0;
const test = (n, fn) => { try { fn(); console.log(`  ok   ${n}`); pass++; } catch (e) { console.log(`  FAIL ${n}\n       ${e.message}`); fail++; } };

function msg(bytes) { const m = new Uint8Array(MSG_LEN); m.set(bytes.slice(0, MSG_LEN)); return m; }
function setI32(m, o, v) { new DataView(m.buffer).setInt32(o, v, true); }
function setU16(m, o, v) { new DataView(m.buffer).setUint16(o, v, true); }

// Basic ID: type 0, version 0; idType=1, uaType=2; id "TEST-DRONE-1"
function basicId(id, uaType) {
  const m = msg([0x00, (1 << 4) | uaType]);
  for (let i = 0; i < id.length && i < 20; i++) m[2 + i] = id.charCodeAt(i);
  return m;
}
// Location: type 1; lat/lon degrees; altGeo meters
function location(lat, lon, altGeoM, heading) {
  const m = msg([0x10, 0x00, heading & 0xff]);
  setI32(m, 5, Math.round(lat * 1e7));
  setI32(m, 9, Math.round(lon * 1e7));
  setU16(m, 15, Math.round((altGeoM + 1000) / 0.5));
  return m;
}
// System: type 4; operator lat/lon
function system(opLat, opLon) {
  const m = msg([0x40, 0x00]);
  setI32(m, 2, Math.round(opLat * 1e7));
  setI32(m, 6, Math.round(opLon * 1e7));
  return m;
}
function pack(msgs) {
  const out = new Uint8Array(3 + msgs.length * MSG_LEN);
  out[0] = 0xf0; out[1] = MSG_LEN; out[2] = msgs.length;
  msgs.forEach((m, i) => out.set(m, 3 + i * MSG_LEN));
  return out;
}

test('Location message decodes lat/lon/alt', () => {
  const m = location(40.7128, -74.0060, 120, 90);
  const d = decodeMessage(m, 0);
  assert.strictEqual(d.type, 1);
  assert.ok(Math.abs(d.lat - 40.7128) < 1e-5, `lat ${d.lat}`);
  assert.ok(Math.abs(d.lon - -74.0060) < 1e-5, `lon ${d.lon}`);
  assert.ok(Math.abs(d.altGeo - 120) < 1, `alt ${d.altGeo}`);
});

test('Basic ID decodes id + uaType', () => {
  const d = decodeMessage(basicId('TEST-DRONE-1', 2), 0);
  assert.strictEqual(d.id, 'TEST-DRONE-1');
  assert.strictEqual(d.uaType, 2);
});

test('System decodes operator lat/lon', () => {
  const d = decodeMessage(system(40.7130, -74.0055), 0);
  assert.ok(Math.abs(d.opLat - 40.7130) < 1e-5);
  assert.ok(Math.abs(d.opLon - -74.0055) < 1e-5);
});

test('Message Pack decodes all three, fold builds full record', () => {
  const p = pack([basicId('DRONE-XYZ', 2), location(51.5074, -0.1278, 80, 45), system(51.5070, -0.1280)]);
  const msgs = decodeAny(p, 0);
  assert.strictEqual(msgs.length, 3);
  const rec = foldMessages(msgs);
  assert.strictEqual(rec.id, 'DRONE-XYZ');
  assert.ok(Math.abs(rec.lat - 51.5074) < 1e-5);
  assert.ok(Math.abs(rec.opLat - 51.5070) < 1e-5);
});

test('Extract ODID from a Wi-Fi beacon vendor IE', () => {
  const p = pack([basicId('BEACON-DRONE', 2), location(34.05, -118.24, 60, 270), system(34.051, -118.241)]);
  // vendor IE: DD len | OUI(3) | type 0x0D | counter | pack
  const vendor = Uint8Array.from([...ODID_WIFI_OUI, 0x0d, 0x00, ...p]);
  const ie = Uint8Array.from([0xdd, vendor.length, ...vendor]);
  const fixed = new Uint8Array(12); // timestamp/interval/cap
  const body = Uint8Array.from([...fixed, ...ie]);
  const odid = odidFromBeaconBody(body);
  assert.ok(odid, 'found ODID in beacon');
  assert.strictEqual(msgType(odid, 0), 0xf, 'starts at the message pack');
  const rec = foldMessages(decodeAny(odid, 0));
  assert.strictEqual(rec.id, 'BEACON-DRONE');
  assert.ok(Math.abs(rec.lat - 34.05) < 1e-5);
  assert.ok(Math.abs(rec.opLat - 34.051) < 1e-5);
});

test('non-drone beacon yields null', () => {
  const fixed = new Uint8Array(12);
  const ssid = Uint8Array.from([0x00, 0x04, 0x48, 0x6f, 0x6d, 0x65]); // SSID "Home"
  assert.strictEqual(odidFromBeaconBody(Uint8Array.from([...fixed, ...ssid])), null);
});

test('ENCODER round-trip: encode → vendor IE → decode recovers values', () => {
  const pack = encodePack([encodeBasicId('GHOST-A1B2', 2), encodeLocation(48.8566, 2.3522, 75, 120), encodeSystem(48.8560, 2.3520)]);
  const ie = odidVendorIE(pack, 3);
  const body = Uint8Array.from([...new Uint8Array(12), ...ie]); // 12-byte beacon fixed params + IE
  const odid = odidFromBeaconBody(body);
  assert.ok(odid, 'extracted encoded ODID');
  const rec = foldMessages(decodeAny(odid, 0));
  assert.strictEqual(rec.id, 'GHOST-A1B2');
  assert.ok(Math.abs(rec.lat - 48.8566) < 1e-5, `lat ${rec.lat}`);
  assert.ok(Math.abs(rec.lon - 2.3522) < 1e-5, `lon ${rec.lon}`);
  assert.ok(Math.abs(rec.opLat - 48.8560) < 1e-5);
  assert.ok(Math.abs(rec.altGeo - 75) < 1);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
