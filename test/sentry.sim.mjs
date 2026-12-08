// Verify the Sentry detection logic: rate windows, evil-twin, BLE-spam brands,
// and threat thresholds.
import assert from 'node:assert';
import { RateWindow, EvilTwin, blePairingBrand, normCompanyId, deauthThreat, bleSpamThreat, bleChurnThreat, evilTwinThreat, THREAT } from '../app/js/panels/sentry_lib.js';

let pass = 0, fail = 0;
const test = (n, fn) => { try { fn(); console.log(`  ok   ${n}`); pass++; } catch (e) { console.log(`  FAIL ${n}\n       ${e.message}`); fail++; } };

test('RateWindow drops events outside the window', () => {
  const w = new RateWindow(1000);
  w.add(1000); w.add(1500); w.add(1900);
  assert.strictEqual(w.count(2000), 3);  // window [1000,2000] holds all three
  assert.strictEqual(w.count(2600), 1);  // window [1600,2600] holds only ts=1900
});

test('deauth threat: high rate → attack', () => {
  const w = new RateWindow(1000);
  for (let i = 0; i < 12; i++) w.add(i * 10);
  assert.strictEqual(deauthThreat(w.rate(120)), THREAT.ATTACK);
  assert.strictEqual(deauthThreat(1), THREAT.CLEAR);
  assert.strictEqual(deauthThreat(3), THREAT.WATCH);
});

test('EvilTwin flags a saved SSID cloned onto a new BSSID as attack-worthy', () => {
  const et = new EvilTwin(['HomeNet']);
  assert.strictEqual(et.add('HomeNet', 'aa:aa:aa:aa:aa:aa'), null); // first BSSID, fine
  const hit = et.add('HomeNet', 'bb:bb:bb:bb:bb:bb');             // second BSSID
  assert.ok(hit && hit.saved);
  assert.strictEqual(evilTwinThreat(et.suspects()), THREAT.ATTACK);
});

test('EvilTwin: unknown SSID with two BSSIDs → watch (not attack)', () => {
  const et = new EvilTwin([]);
  et.add('CoffeeShop', 'a'); et.add('CoffeeShop', 'b');
  assert.strictEqual(evilTwinThreat(et.suspects()), THREAT.WATCH);
});

test('blePairingBrand recognizes Fast Pair / Continuity / Swift Pair / Samsung / Google', () => {
  assert.strictEqual(blePairingBrand({ svcUuids: [0xfe2c] }), 'Google Fast Pair');
  assert.strictEqual(blePairingBrand({ company_id: 0x0006 }), 'Microsoft Swift Pair');
  assert.strictEqual(blePairingBrand({ company_id: 0x004c, raw: Uint8Array.from([0x4c, 0x00, 0x0f, 0x05]) }), 'Apple Continuity');
  assert.strictEqual(blePairingBrand({ company_id: 0x0075 }), 'Samsung');
  assert.strictEqual(blePairingBrand({ company_id: 0x00e0 }), 'Google');
  assert.strictEqual(blePairingBrand({ company_id: 0x0059, name: 'Fitbit' }), null);
});

test('company_id is normalized regardless of how the firmware reports it', () => {
  assert.strictEqual(normCompanyId(0x004c), 0x004c);
  assert.strictEqual(normCompanyId('76'), 0x004c);     // decimal string
  assert.strictEqual(normCompanyId('0x004c'), 0x004c); // hex-prefixed string
  assert.strictEqual(normCompanyId('004c'), 0x004c);   // bare 4-hex string
  assert.strictEqual(normCompanyId(null), null);
  // branding works through a string-typed company id too
  assert.strictEqual(blePairingBrand({ company_id: '0x004c' }), 'Apple Continuity');
});

test('BLE spam threat: many new addresses/sec → attack', () => {
  assert.strictEqual(bleSpamThreat(7), THREAT.ATTACK);
  assert.strictEqual(bleSpamThreat(3), THREAT.WATCH);
  assert.strictEqual(bleSpamThreat(0.5), THREAT.CLEAR);
});

test('BLE churn threat: raw address churn catches unbrandable floods', () => {
  assert.strictEqual(bleChurnThreat(25), THREAT.ATTACK); // fresh-MAC-per-advert flood
  assert.strictEqual(bleChurnThreat(10), THREAT.WATCH);
  assert.strictEqual(bleChurnThreat(3), THREAT.CLEAR);   // ambient dense area stays clear
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
