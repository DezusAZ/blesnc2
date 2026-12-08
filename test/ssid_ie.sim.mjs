// Regression test for the SSID-IE parser (ssidFromFrame). The evil-twin monitor
// was logging garbage "SSIDs" because the IE walk started at body offset 0 —
// but Beacon/Probe-Resp bodies begin with 12 FIXED bytes (timestamp 8 +
// interval 2 + capability 2) before the tagged IEs. This pins the correct
// offset per frame subtype, byte-for-byte against the frame builders.
import assert from 'node:assert';
globalThis.TextEncoder = TextEncoder;
const { buildBeacon, buildProbeReq, parseFrame, ssidFromFrame, parseMac } = await import('../app/js/panels/wifi_lib.js');

let pass = 0, fail = 0;
const test = (n, fn) => { try { fn(); console.log(`  ok   ${n}`); pass++; } catch (e) { console.log(`  FAIL ${n}\n       ${e.message}`); fail++; } };

test('beacon SSID parses from offset 12 (not garbage from offset 0)', () => {
  const fr = parseFrame(buildBeacon(parseMac('11:22:33:44:55:66'), 'HomeNet', 6));
  assert.strictEqual(fr.subtype, 8); // beacon
  assert.strictEqual(ssidFromFrame(fr), 'HomeNet');
});

test('beacon with punctuation-heavy SSID still exact', () => {
  const ssid = 'Cafe-Guest_2.4G';
  const fr = parseFrame(buildBeacon(parseMac('aa:bb:cc:dd:ee:ff'), ssid, 11));
  assert.strictEqual(ssidFromFrame(fr), ssid);
});

test('probe-request SSID parses from offset 0 (no fixed fields)', () => {
  const fr = parseFrame(buildProbeReq(parseMac('de:ad:be:ef:00:01'), 'MyNet'));
  assert.strictEqual(fr.subtype, 4); // probe-req
  assert.strictEqual(ssidFromFrame(fr), 'MyNet');
});

test('wildcard probe (len 0) → empty string, not undefined', () => {
  const fr = parseFrame(buildProbeReq(parseMac('de:ad:be:ef:00:02'), ''));
  assert.strictEqual(ssidFromFrame(fr), '');
});

test('non-printable SSID bytes → null (rejected, no partial garbage)', () => {
  // Hand-build a beacon body: 12 fixed bytes, then SSID IE (id 0) with binary.
  const body = new Uint8Array(12 + 2 + 4);
  body[12] = 0; body[13] = 4; body.set([0x01, 0x02, 0x1f, 0x7f], 14);
  const fr = { subtype: 8, body };
  assert.strictEqual(ssidFromFrame(fr), null);
});

test('absent SSID element → undefined', () => {
  const fr = { subtype: 8, body: new Uint8Array([...new Array(12).fill(0), 1, 2, 0x82, 0x84]) }; // only a rates IE
  assert.strictEqual(ssidFromFrame(fr), undefined);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
