// Verify the Fox-Hunt math: EMA smoothing, path-loss range, and — the important
// one — recovering a bearing to an emitter from RSSI sampled while moving.
import assert from 'node:assert';
import {
  ema, quality, rssiToMeters, metersToRssi, localXY,
  bearingToCompass, gradientBearing, estimateLocation,
} from '../app/js/panels/foxhunt_lib.js';

let pass = 0, fail = 0;
const test = (n, fn) => { try { fn(); console.log(`  ok   ${n}`); pass++; } catch (e) { console.log(`  FAIL ${n}\n       ${e.message}`); fail++; } };
const near = (a, b, tol, m = '') => assert.ok(Math.abs(a - b) <= tol, `${m} expected ~${b}, got ${a} (tol ${tol})`);

const M_PER_DEG_LAT = 110574;

test('ema seeds on first value then tracks toward input', () => {
  assert.strictEqual(ema(null, -50), -50);
  const a = ema(-50, -40, 0.5);
  near(a, -45, 1e-9, 'half step');
  assert.strictEqual(ema(-50, NaN), -50); // garbage ignored
});

test('quality maps dBm to 0..1 and clamps', () => {
  assert.strictEqual(quality(-35), 1);
  assert.strictEqual(quality(-95), 0);
  assert.strictEqual(quality(-200), 0);
  near(quality(-65), 0.5, 0.01);
});

test('rssiToMeters: refRssi anchors to refDist; weaker signal = farther', () => {
  near(rssiToMeters(-40, { refRssi: -40, refDist: 1, n: 2.5 }), 1, 1e-6, 'at ref');
  const d1 = rssiToMeters(-60, { refRssi: -40, n: 2.5 });
  const d2 = rssiToMeters(-70, { refRssi: -40, n: 2.5 });
  assert.ok(d2 > d1 && d1 > 1, 'monotonic increasing with weaker rssi');
});

test('metersToRssi is the inverse of rssiToMeters', () => {
  const cal = { refRssi: -45, refDist: 1, n: 3.0 };
  const d = rssiToMeters(-72, cal);
  near(metersToRssi(d, cal), -72, 1e-6, 'round trip');
});

test('localXY: +lat is +north(y), +lon is +east(x)', () => {
  const ref = { lat: 37, lon: -122 };
  const north = localXY(ref, { lat: 37 + 1 / M_PER_DEG_LAT, lon: -122 });
  near(north.y, 1, 1e-3, '1 m north'); near(north.x, 0, 1e-6, 'no east');
  const east = localXY(ref, { lat: 37, lon: -122 + 1 / (111320 * Math.cos(37 * Math.PI / 180)) });
  near(east.x, 1, 1e-3, '1 m east'); near(east.y, 0, 1e-6, 'no north');
});

test('bearingToCompass buckets cardinal/intercardinal', () => {
  assert.strictEqual(bearingToCompass(0), 'N');
  assert.strictEqual(bearingToCompass(90), 'E');
  assert.strictEqual(bearingToCompass(180), 'S');
  assert.strictEqual(bearingToCompass(270), 'W');
  assert.strictEqual(bearingToCompass(45), 'NE');
});

// --- the headline capability: bearing from a moving RSSI survey ---
// Put an emitter due NORTH of a small survey grid, synthesise clean path-loss
// RSSI at each grid point, and confirm the recovered bearing points ~north.
function surveyToward(srcLat, srcLon, cal = { refRssi: -40, refDist: 1, n: 2.5 }) {
  const ref = { lat: 37.0000, lon: -122.0000 };
  const mPerLon = 111320 * Math.cos(ref.lat * Math.PI / 180);
  const samples = [];
  for (let gx = -10; gx <= 10; gx += 10) {       // east offsets (m)
    for (let gy = -10; gy <= 10; gy += 10) {     // north offsets (m)
      const lat = ref.lat + gy / M_PER_DEG_LAT;
      const lon = ref.lon + gx / mPerLon;
      const dLat = (srcLat - lat) * M_PER_DEG_LAT;
      const dLon = (srcLon - lon) * mPerLon;
      const d = Math.hypot(dLat, dLon);
      samples.push({ lat, lon, rssi: metersToRssi(d, cal) });
    }
  }
  return samples;
}

test('gradientBearing points NORTH at an emitter due north', () => {
  const src = { lat: 37.0000 + 120 / M_PER_DEG_LAT, lon: -122.0000 };
  const r = gradientBearing(surveyToward(src.lat, src.lon));
  assert.ok(r, 'should resolve a bearing');
  const err = Math.min(Math.abs(r.bearing - 0), Math.abs(r.bearing - 360));
  assert.ok(err <= 20, `bearing ${r.bearing.toFixed(1)}° should be ~N (±20°)`);
  assert.ok(r.confidence > 0.3, `confidence ${r.confidence} should be decent on clean data`);
});

test('gradientBearing points EAST at an emitter due east', () => {
  const mPerLon = 111320 * Math.cos(37 * Math.PI / 180);
  const src = { lat: 37.0000, lon: -122.0000 + 120 / mPerLon };
  const r = gradientBearing(surveyToward(src.lat, src.lon));
  assert.ok(r, 'should resolve a bearing');
  near(r.bearing, 90, 20, 'bearing should be ~E');
});

test('gradientBearing returns null without movement or without signal variation', () => {
  // all samples at one spot → no spread
  const stuck = Array.from({ length: 8 }, () => ({ lat: 37, lon: -122, rssi: -60 + Math.random() }));
  assert.strictEqual(gradientBearing(stuck), null);
  // spread but flat RSSI → nothing to point at
  const flat = surveyToward(0, 0).map((s) => ({ ...s, rssi: -60 }));
  assert.strictEqual(gradientBearing(flat), null);
  // too few samples
  assert.strictEqual(gradientBearing([{ lat: 37, lon: -122, rssi: -50 }]), null);
});

test('estimateLocation is pulled toward the strongest samples', () => {
  const src = { lat: 37.0000 + 120 / M_PER_DEG_LAT, lon: -122.0000 };
  const samples = surveyToward(src.lat, src.lon);
  const est = estimateLocation(samples);
  assert.ok(est, 'should estimate');
  const plainLat = samples.reduce((a, s) => a + s.lat, 0) / samples.length;
  assert.ok(est.lat > plainLat, 'weighted estimate biased north toward the emitter');
  assert.strictEqual(estimateLocation([{ lat: 1, lon: 1, rssi: -50 }]), null); // <2 → null
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
