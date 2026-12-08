// Verify the deauth/disassoc management frames used by active handshake capture:
// correct subtype, addressing (addr1=station, addr2/addr3=AP), and reason code.
import assert from 'node:assert';
import { buildDeauth, buildDisassoc, parseMac, fmtMac, parseFrame, mgmtSubtype, BROADCAST } from '../app/js/panels/wifi_lib.js';

let pass = 0, fail = 0;
const test = (n, fn) => { try { fn(); console.log(`  ok   ${n}`); pass++; } catch (e) { console.log(`  FAIL ${n}\n       ${e.message}`); fail++; } };

const AP = parseMac('aa:bb:cc:dd:ee:ff');
const STA = parseMac('11:22:33:44:55:66');

test('deauth: subtype DEAUTH, addr1=station addr2=addr3=AP, reason 7', () => {
  const f = buildDeauth(AP, STA, 7);
  assert.strictEqual((f[0] >> 4) & 0xf, mgmtSubtype.DEAUTH);
  assert.strictEqual((f[0] >> 2) & 0x3, 0, 'mgmt type');
  const fr = parseFrame(f);
  assert.strictEqual(fmtMac(fr.addr1), '11:22:33:44:55:66'); // receiver = station
  assert.strictEqual(fmtMac(fr.addr2), 'aa:bb:cc:dd:ee:ff'); // source = AP
  assert.strictEqual(fmtMac(fr.addr3), 'aa:bb:cc:dd:ee:ff'); // bssid = AP
  // reason code is the last 2 bytes, little-endian
  assert.strictEqual(f[f.length - 2] | (f[f.length - 1] << 8), 7);
});

test('disassoc: subtype DISASSOC', () => {
  const f = buildDisassoc(AP, STA, 7);
  assert.strictEqual((f[0] >> 4) & 0xf, mgmtSubtype.DISASSOC);
});

test('broadcast deauth targets all clients (addr1 = ff:ff:ff:ff:ff:ff)', () => {
  const f = buildDeauth(AP, BROADCAST, 7);
  const fr = parseFrame(f);
  assert.strictEqual(fmtMac(fr.addr1), 'ff:ff:ff:ff:ff:ff');
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
