// Verify tracker classification + the "following you" persistence logic.
import assert from 'node:assert';
import { classifyTracker, isFollowing, gridKey, FINDMY_SVC, TILE_UUIDS, SMARTTAG_SVC, CHIPOLO_SVC, PEBBLEBEE_SVC, GOOGLE_SVC } from '../app/js/panels/tracker_lib.js';

let pass = 0, fail = 0;
const test = (n, fn) => { try { fn(); console.log(`  ok   ${n}`); pass++; } catch (e) { console.log(`  FAIL ${n}\n       ${e.message}`); fail++; } };

test('Apple Find My service UUID → confirmed', () => {
  const v = classifyTracker({ mac: 'x', svcUuids: [FINDMY_SVC] });
  assert.strictEqual(v.confidence, 'confirmed'); assert.match(v.brand, /Find My/);
});
test('Apple Find My manufacturer data (4c 00 12) → confirmed AirTag', () => {
  const v = classifyTracker({ mac: 'x', company_id: 0x004c, raw: Uint8Array.from([0x4c, 0x00, 0x12, 0x19, 0x00]) });
  assert.strictEqual(v.confidence, 'confirmed'); assert.match(v.brand, /AirTag|Find My/);
});
test('Tile service UUID → confirmed', () => {
  assert.strictEqual(classifyTracker({ mac: 'x', svcUuids: [TILE_UUIDS[0]] }).confidence, 'confirmed');
});
test('Samsung SmartTag service → confirmed', () => {
  assert.strictEqual(classifyTracker({ mac: 'x', svcUuids: [SMARTTAG_SVC] }).confidence, 'confirmed');
});
test('nameless Apple beacon → possible (weak, needs raw advert)', () => {
  const v = classifyTracker({ mac: 'x', company_id: 0x004c });
  assert.strictEqual(v.confidence, 'possible');
});
test('ordinary device → null', () => {
  assert.strictEqual(classifyTracker({ mac: 'x', company_id: 0x0059, name: 'Fitbit' }), null);
});
test('Chipolo service UUID → confirmed Chipolo, detect-only', () => {
  const v = classifyTracker({ mac: 'x', svcUuids: [CHIPOLO_SVC] });
  assert.strictEqual(v.brand, 'Chipolo'); assert.strictEqual(v.category, 'chipolo'); assert.strictEqual(v.ringable, false);
});
test('Pebblebee by name → confirmed Pebblebee', () => {
  const v = classifyTracker({ mac: 'x', name: 'Pebblebee Clip' });
  assert.strictEqual(v.category, 'pebblebee'); assert.strictEqual(v.confidence, 'confirmed');
});
test('Google Find My service (0xFEAA), no name → likely + ringable', () => {
  const v = classifyTracker({ mac: 'x', svcUuids: [GOOGLE_SVC] });
  assert.strictEqual(v.category, 'google'); assert.strictEqual(v.confidence, 'likely'); assert.strictEqual(v.ringable, true);
});
test('Google network by maker name (Moto Tag) → confirmed + model', () => {
  const v = classifyTracker({ mac: 'x', name: 'Moto Tag' });
  assert.strictEqual(v.category, 'google'); assert.strictEqual(v.confidence, 'confirmed'); assert.strictEqual(v.model, 'Moto Tag');
});
test('Samsung SmartTag 2 model parsed from name', () => {
  const v = classifyTracker({ mac: 'x', svcUuids: [SMARTTAG_SVC], name: 'Smart Tag2' });
  assert.strictEqual(v.model, 'SmartTag 2');
});
test('findable AirPods (status byte 0x18) → AirPods, NOT ringable', () => {
  // 4c 00 | 12 19 <status=0x18> ...
  const v = classifyTracker({ mac: 'x', company_id: 0x004c, raw: Uint8Array.from([0x4c, 0x00, 0x12, 0x19, 0x18, 0x00]) });
  assert.match(v.brand, /AirPods/); assert.strictEqual(v.ringable, false);
});
test('AirTag status byte (0x10) → ringable', () => {
  const v = classifyTracker({ mac: 'x', company_id: 0x004c, raw: Uint8Array.from([0x4c, 0x00, 0x12, 0x19, 0x10, 0x00]) });
  assert.match(v.brand, /AirTag|Find My/); assert.strictEqual(v.ringable, true);
});
test('Apple Find My service is ringable', () => {
  assert.strictEqual(classifyTracker({ mac: 'x', svcUuids: [FINDMY_SVC] }).ringable, true);
});
test('Tile is detect-only (not ringable)', () => {
  assert.strictEqual(classifyTracker({ mac: 'x', svcUuids: [TILE_UUIDS[0]] }).ringable, false);
});
test('isFollowing: 2 distinct places → following', () => {
  const rec = { first: 0, last: 60000, count: 4, places: new Set(['a', 'b']) };
  assert.ok(isFollowing(rec));
});
test('isFollowing: one place, short time → NOT following', () => {
  const rec = { first: 0, last: 30000, count: 3, places: new Set(['a']) };
  assert.ok(!isFollowing(rec));
});
test('gridKey buckets ~50m jitter to the same cell', () => {
  assert.strictEqual(gridKey(34.05000, -118.24000), gridKey(34.05010, -118.24010));
  assert.notStrictEqual(gridKey(34.0500, -118.2400), gridKey(34.0600, -118.2400));
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
