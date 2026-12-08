// Verify the RF Baseline fingerprint + persistence + new-emitter logic.
import assert from 'node:assert';
import {
  fingerprint, updateTrack, trackSpan, isPersistent, emitterStatus, shouldFlag,
  learn, emptyBaseline, baselineSize, sensitivityOf, SENSITIVITY, DEFAULT_SENSITIVITY,
} from '../app/js/panels/baseline_lib.js';

let pass = 0, fail = 0;
const test = (n, fn) => { try { fn(); console.log(`  ok   ${n}`); pass++; } catch (e) { console.log(`  FAIL ${n}\n       ${e.message}`); fail++; } };
const opts = sensitivityOf('normal'); // 3 hits / 60s

test('fingerprint prefers a stable signature over the (rotating) MAC', () => {
  const a = fingerprint({ address: 'AA:BB:CC:00:00:01', name: 'Tile', company_id: 0x004c, svcUuids: [0xfeed] });
  const b = fingerprint({ address: 'DD:EE:FF:00:00:99', name: 'Tile', company_id: 0x004c, svcUuids: [0xfeed] });
  assert.strictEqual(a.kind, 'sig');
  assert.strictEqual(a.key, b.key, 'same signature → same key despite different MAC');
});
test('fingerprint falls back to MAC when there is no signature', () => {
  const fp = fingerprint({ address: 'AA:BB:CC:DD:EE:FF' });
  assert.strictEqual(fp.kind, 'mac');
  assert.strictEqual(fp.key, 'mac|aabbccddeeff');
});
test('fingerprint is order-insensitive for service UUIDs', () => {
  const a = fingerprint({ address: 'x', svcUuids: [0xfd6f, 0x180f] });
  const b = fingerprint({ address: 'y', svcUuids: [0x180f, 0xfd6f, 0x180f] });
  assert.strictEqual(a.key, b.key);
});

test('updateTrack accumulates hits, span and best RSSI', () => {
  let t;
  t = updateTrack(t, -70, 1000);
  t = updateTrack(t, -55, 2000);
  t = updateTrack(t, -80, 3000);
  assert.strictEqual(t.hits, 3);
  assert.strictEqual(t.bestRssi, -55);
  assert.strictEqual(t.lastRssi, -80);
  assert.strictEqual(trackSpan(t), 2000);
});

test('isPersistent needs both enough hits AND enough span', () => {
  // 3 hits but only 10s span → not persistent (burst)
  let burst; for (let i = 0; i < 3; i++) burst = updateTrack(burst, -60, 1000 + i * 5000);
  assert.ok(!isPersistent(burst, opts), '3 hits over 10s is a burst, not persistent');
  // 3 hits across 70s → persistent
  let slow; [0, 35000, 70000].forEach((dt) => { slow = updateTrack(slow, -60, 1000 + dt); });
  assert.ok(isPersistent(slow, opts));
  // 2 hits across 2 min → still short of the 3-hit floor
  let few; [0, 120000].forEach((dt) => { few = updateTrack(few, -60, 1000 + dt); });
  assert.ok(!isPersistent(few, opts));
});

test('shouldFlag: new + persistent + not-yet-alerted fires once', () => {
  let t; [0, 35000, 70000].forEach((dt) => { t = updateTrack(t, -50, 1000 + dt); });
  assert.ok(shouldFlag(t, false, false, opts), 'first time: flag');
  assert.ok(!shouldFlag(t, false, true, opts), 'already alerted: no');
  assert.ok(!shouldFlag(t, true, false, opts), 'in baseline: no');
});

test('emitterStatus labels baseline / new / persistent', () => {
  let t; [0, 35000, 70000].forEach((dt) => { t = updateTrack(t, -50, 1000 + dt); });
  assert.strictEqual(emitterStatus(t, true, opts), 'baseline');
  assert.strictEqual(emitterStatus(t, false, opts), 'persistent');
  let fresh = updateTrack(null, -50, 1000);
  assert.strictEqual(emitterStatus(fresh, false, opts), 'new');
});

test('learn folds sightings into a baseline keyed by fingerprint', () => {
  const b = emptyBaseline();
  const obs1 = { address: 'AA:BB:CC:00:00:01', name: 'Tile', svcUuids: [0xfeed] };
  const obs2 = { address: 'ZZ:ZZ:ZZ:00:00:99', name: 'Tile', svcUuids: [0xfeed] }; // same thing, new MAC
  learn(b, fingerprint(obs1), obs1, -70, 1000);
  learn(b, fingerprint(obs2), obs2, -60, 2000);
  assert.strictEqual(baselineSize(b), 1, 'rotated MAC collapses to one baseline entry');
  const e = Object.values(b.keys)[0];
  assert.strictEqual(e.hits, 2);
  assert.strictEqual(e.bestRssi, -60);
});

test('a device learned into the baseline is not flagged on monitor', () => {
  const b = emptyBaseline();
  const obs = { address: 'AA:BB:CC:DD:EE:FF', name: 'Cam', company_id: 0x1234 };
  const fp = fingerprint(obs);
  learn(b, fp, obs, -40, 1000);
  let t; [0, 35000, 70000].forEach((dt) => { t = updateTrack(t, -40, 1000 + dt); });
  assert.ok(!shouldFlag(t, !!b.keys[fp.key], false, opts), 'baselined device never flags');
});

test('sensitivity presets are well-formed', () => {
  assert.ok(SENSITIVITY.length >= 3);
  assert.strictEqual(sensitivityOf(DEFAULT_SENSITIVITY).value, 'normal');
  assert.strictEqual(sensitivityOf('nope').value, 'normal', 'unknown → default');
  for (const s of SENSITIVITY) { assert.ok(s.minHits >= 1 && s.minSpanMs >= 0 && s.label); }
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
