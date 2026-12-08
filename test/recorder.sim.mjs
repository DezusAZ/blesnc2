// Verify the session recorder: recording gate, dedup + severity escalation,
// summary counts, and exports.
import assert from 'node:assert';
const store = {};
globalThis.localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
const rec = await import('../app/js/recorder.js');

let pass = 0, fail = 0;
const test = (n, fn) => { try { fn(); console.log(`  ok   ${n}`); pass++; } catch (e) { console.log(`  FAIL ${n}\n       ${e.message}`); fail++; } };

test('record is a no-op until a session starts', () => {
  rec.stopSession();
  assert.strictEqual(rec.record({ source: 'flock', title: 'x', id: '1' }), false);
});

test('start + record two distinct events', () => {
  rec.startSession();
  assert.ok(rec.isRecording());
  assert.strictEqual(rec.record({ source: 'flock', kind: 'flock', severity: 'alert', title: 'Flock A', id: 'aa' }), true);
  assert.strictEqual(rec.record({ source: 'drone', kind: 'drone', severity: 'warn', title: 'Drone B', id: 'bb', lat: 34.05, lon: -118.24 }), true);
  assert.strictEqual(rec.events().length, 2);
});

test('dedup: same (source,id,severity) is dropped', () => {
  assert.strictEqual(rec.record({ source: 'flock', severity: 'alert', title: 'Flock A again', id: 'aa' }), false);
  assert.strictEqual(rec.events().length, 2);
});

test('severity escalation is recorded', () => {
  rec.record({ source: 'tracker', severity: 'info', title: 'seen', id: 'cc' });
  const before = rec.events().length;
  assert.strictEqual(rec.record({ source: 'tracker', severity: 'alert', title: 'following!', id: 'cc' }), true);
  assert.strictEqual(rec.events().length, before + 1);
});

test('summary counts by source', () => {
  const s = rec.summary();
  assert.strictEqual(s.by.flock, 1);
  assert.strictEqual(s.by.drone, 1);
  assert.ok(s.alerts >= 2);
});

test('exports produce valid JSON / GeoJSON / HTML', () => {
  JSON.parse(rec.exportJSON());
  const gj = JSON.parse(rec.exportGeoJSON());
  assert.strictEqual(gj.type, 'FeatureCollection');
  assert.ok(gj.features.length >= 1, 'geojson has the geotagged drone');
  const html = rec.exportHTML();
  assert.ok(html.includes('<table') && html.includes('Flock A'), 'html report has the timeline');
});

test('stop halts recording', () => { rec.stopSession(); assert.strictEqual(rec.record({ source: 'x', title: 'y', id: 'z' }), false); });

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
