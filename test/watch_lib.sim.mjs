// Verify the Watchlist matching + proximity + alert-debounce logic.
import assert from 'node:assert';
import {
  matchesEntry, firstMatch, isNear, shouldAlert, parseU16, normMac, ruleLabel,
  DEFAULT_THRESHOLD, ABSENT_MS, DEFAULT_COOLDOWN_MS,
} from '../app/js/panels/watch_lib.js';

let pass = 0, fail = 0;
const test = (n, fn) => { try { fn(); console.log(`  ok   ${n}`); pass++; } catch (e) { console.log(`  FAIL ${n}\n       ${e.message}`); fail++; } };

test('mac match is case/punctuation-insensitive', () => {
  assert.ok(matchesEntry({ address: 'AA:BB:CC:DD:EE:FF' }, { matchType: 'mac', matchValue: 'aabbccddeeff' }));
  assert.ok(!matchesEntry({ address: 'AA:BB:CC:DD:EE:01' }, { matchType: 'mac', matchValue: 'aa:bb:cc:dd:ee:ff' }));
});
test('name match is a case-insensitive substring', () => {
  assert.ok(matchesEntry({ name: 'My Tile Pro' }, { matchType: 'name', matchValue: 'tile' }));
  assert.ok(!matchesEntry({ name: 'Fitbit' }, { matchType: 'name', matchValue: 'tile' }));
  assert.ok(!matchesEntry({}, { matchType: 'name', matchValue: 'tile' })); // no name
});
test('company match parses hex', () => {
  assert.ok(matchesEntry({ company_id: 0x004c }, { matchType: 'company', matchValue: '0x004C' }));
  assert.ok(matchesEntry({ company_id: 0x0075 }, { matchType: 'company', matchValue: '75' }));
  assert.ok(!matchesEntry({ company_id: 0x004c }, { matchType: 'company', matchValue: '0x0075' }));
});
test('service match checks advertised 16-bit UUIDs', () => {
  assert.ok(matchesEntry({ svcUuids: [0xfd5a, 0x180f] }, { matchType: 'service', matchValue: '0xFD5A' }));
  assert.ok(!matchesEntry({ svcUuids: [0x180f] }, { matchType: 'service', matchValue: 'FD5A' }));
});
test('empty value never matches', () => {
  assert.ok(!matchesEntry({ address: 'AA:BB:CC:DD:EE:FF' }, { matchType: 'mac', matchValue: '' }));
});
test('firstMatch returns the first matching entry', () => {
  const entries = [{ id: 'a', matchType: 'name', matchValue: 'zzz' }, { id: 'b', matchType: 'mac', matchValue: 'aabbccddeeff' }];
  assert.strictEqual(firstMatch({ address: 'aa:bb:cc:dd:ee:ff' }, entries).id, 'b');
  assert.strictEqual(firstMatch({ address: '11:22:33:44:55:66' }, entries), null);
});
test('isNear: stronger-than-threshold is near', () => {
  assert.ok(isNear(-60, -75));
  assert.ok(!isNear(-80, -75));
  assert.ok(isNear(-90, DEFAULT_THRESHOLD)); // -100 default = any detection
  assert.ok(!isNear(null, -75));
});

const entry = (o = {}) => Object.assign({ id: 'w', alertOn: true, rssiThreshold: -75 }, o);

test('shouldAlert: first near sighting alerts', () => {
  assert.ok(shouldAlert(entry(), null, -60, 1000));
});
test('shouldAlert: too far → no alert', () => {
  assert.ok(!shouldAlert(entry(), null, -90, 1000));
});
test('shouldAlert: alertOff → never', () => {
  assert.ok(!shouldAlert(entry({ alertOn: false }), null, -50, 1000));
});
test('shouldAlert: within cooldown while still present → suppressed', () => {
  const now = 100000;
  const rt = { lastAlert: now - 5000, lastSeen: now - 1000 }; // seen recently, alerted 5s ago
  assert.ok(!shouldAlert(entry(), rt, -60, now, DEFAULT_COOLDOWN_MS));
});
test('shouldAlert: cooldown elapsed → alerts again', () => {
  const now = 100000;
  const rt = { lastAlert: now - (DEFAULT_COOLDOWN_MS + 1000), lastSeen: now - 1000 };
  assert.ok(shouldAlert(entry(), rt, -60, now, DEFAULT_COOLDOWN_MS));
});
test('shouldAlert: device left and came back (past ABSENT_MS) → re-alerts despite cooldown', () => {
  const now = 100000;
  const rt = { lastAlert: now - 2000, lastSeen: now - (ABSENT_MS + 5000) };
  assert.ok(shouldAlert(entry(), rt, -60, now, DEFAULT_COOLDOWN_MS));
});
test('parseU16 / normMac helpers', () => {
  assert.strictEqual(parseU16('0x004C'), 0x4c);
  assert.strictEqual(parseU16('zzz'), null);
  assert.strictEqual(normMac('AA:BB:cc'), 'aabbcc');
});
test('ruleLabel is human-readable per type', () => {
  assert.match(ruleLabel({ matchType: 'name', matchValue: 'Tile' }), /name/);
  assert.match(ruleLabel({ matchType: 'company', matchValue: '0x004c' }), /0x004c/);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
