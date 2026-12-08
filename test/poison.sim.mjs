// Verify the poisoner's wire primitives: probe-request frame layout, scramble
// keeps the OUI while randomizing the device half, and a phantom beacon carries
// the spoofed source. No hardware / no DOM.
import assert from 'node:assert';
import { parseMac, fmtMac, scrambleMac, buildProbeReq, buildBeacon, mgmtSubtype } from '../app/js/panels/wifi_lib.js';

let pass = 0, fail = 0;
const test = (n, fn) => { try { fn(); console.log(`  ok   ${n}`); pass++; } catch (e) { console.log(`  FAIL ${n}\n       ${e.message}`); fail++; } };

test('scrambleMac keeps the OUI, randomizes the last 3 octets', () => {
  const oui = parseMac('3c:15:c2:00:00:00').subarray(0, 3);
  // many draws: first 3 octets always equal the OUI; last 3 vary across draws
  const tails = new Set();
  for (let i = 0; i < 200; i++) {
    const m = scrambleMac(oui);
    assert.strictEqual(m[0], 0x3c); assert.strictEqual(m[1], 0x15); assert.strictEqual(m[2], 0xc2);
    tails.add([m[3], m[4], m[5]].join(','));
  }
  assert.ok(tails.size > 50, `expected varied tails, got ${tails.size}`);
});

test('scrambled MAC is a plausible unicast MAC (real vendor prefix, unicast bit)', () => {
  const oui = parseMac('a4:83:e7:11:22:33').subarray(0, 3);
  const m = scrambleMac(oui);
  assert.strictEqual(m[0] & 0x01, 0, 'unicast (I/G bit clear) — inherited from real OUI');
  assert.strictEqual(fmtMac(m).slice(0, 8), 'a4:83:e7');
});

test('buildProbeReq: subtype PROBE_REQ, source = spoofed MAC, dest broadcast', () => {
  const src = parseMac('de:ad:be:ef:00:11');
  const f = buildProbeReq(src);
  assert.strictEqual((f[0] >> 4) & 0xf, mgmtSubtype.PROBE_REQ, 'FC0 subtype');
  assert.strictEqual((f[0] >> 2) & 0x3, 0, 'type = mgmt');
  // addr1 (dest) broadcast
  for (let i = 4; i < 10; i++) assert.strictEqual(f[i], 0xff);
  // addr2 (source) = our spoofed MAC
  assert.strictEqual(fmtMac(f.subarray(10, 16)), 'de:ad:be:ef:00:11');
});

test('buildBeacon: subtype BEACON, addr2/addr3 = spoofed BSSID', () => {
  const bssid = parseMac('3c:5a:b4:aa:bb:cc');
  const f = buildBeacon(bssid, 'x', 6);
  assert.strictEqual((f[0] >> 4) & 0xf, mgmtSubtype.BEACON);
  assert.strictEqual(fmtMac(f.subarray(10, 16)), '3c:5a:b4:aa:bb:cc'); // addr2 = source
  assert.strictEqual(fmtMac(f.subarray(16, 22)), '3c:5a:b4:aa:bb:cc'); // addr3 = bssid
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
