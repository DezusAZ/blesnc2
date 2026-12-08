// Verify the Flock classifier matches the documented signatures and ranks
// confidence correctly (SSID / assigned-OUI = confirmed; OUI+wildcard = likely;
// bare OUI = possible; unrelated = null).
import assert from 'node:assert';
import { classify, matchSsid, ouiOf } from '../app/js/panels/flock_lib.js';

let pass = 0, fail = 0;
const test = (n, fn) => { try { fn(); console.log(`  ok   ${n}`); pass++; } catch (e) { console.log(`  FAIL ${n}\n       ${e.message}`); fail++; } };

test('SSID "Flock-A1B2" → confirmed via ssid_match', () => {
  const v = classify({ mac: '12:34:56:78:9a:bc', ssid: 'Flock-A1B2', kind: 'ap' });
  assert.ok(v && v.flock); assert.strictEqual(v.confidence, 'confirmed'); assert.strictEqual(v.method, 'ssid_match');
});

test('assigned OUI B4:1E:52 → confirmed even with no SSID', () => {
  const v = classify({ mac: 'b4:1e:52:11:22:33', kind: 'data' });
  assert.strictEqual(v.confidence, 'confirmed'); assert.strictEqual(v.method, 'assigned_oui');
});

test('Flock-observed OUI + wildcard probe → likely', () => {
  const v = classify({ mac: 'd0:39:57:aa:bb:cc', kind: 'probe', wildcard: true, ssid: '' });
  assert.strictEqual(v.confidence, 'likely'); assert.strictEqual(v.method, 'oui+wildcard_probe');
});

test('Flock-observed OUI, ordinary frame → possible (weak)', () => {
  const v = classify({ mac: '80:30:49:aa:bb:cc', kind: 'data' });
  assert.strictEqual(v.confidence, 'possible'); assert.strictEqual(v.method, 'oui_only');
});

test('unrelated device → null (not Flock)', () => {
  assert.strictEqual(classify({ mac: '3c:15:c2:00:11:22', ssid: 'HomeWiFi', kind: 'ap' }), null);
  assert.strictEqual(classify({ mac: 'aa:bb:cc:dd:ee:ff', kind: 'probe', wildcard: true }), null); // wildcard alone is not Flock
});

test('SSID patterns: Pigvision, FS Ext Battery, Penguin', () => {
  assert.ok(matchSsid('Pigvision')); assert.ok(matchSsid('FS Ext Battery')); assert.ok(matchSsid('Penguin-77'));
  assert.strictEqual(matchSsid('Starbucks WiFi'), null);
});

test('ouiOf normalizes to lowercase 8-char prefix', () => {
  assert.strictEqual(ouiOf('B4:1E:52:AA:BB:CC'), 'b4:1e:52');
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
