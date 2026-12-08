// foxhunt_lib.js — pure, testable math for the Fox-Hunt panel.
//
// HONEST PHYSICS NOTE. The BLEShark Nano has a single omnidirectional antenna.
// One omni antenna gives you signal STRENGTH (RSSI), which is a noisy proxy for
// DISTANCE — it does NOT give you a bearing on its own. So:
//   * Range to the emitter is ESTIMATED from a path-loss model (rough; calibrate it).
//   * A true BEARING is recovered by MOVING: we sample RSSI at several GPS
//     positions and fit the spatial gradient of signal strength. The direction of
//     steepest increase points at the emitter. This "synthetic aperture" trick is
//     what lets a cheap omni device do direction finding at all — the work happens
//     in software from your motion, not in the antenna.
// Everything here is deterministic and framework-free so it can be unit-tested.

const DEG = Math.PI / 180;
const M_PER_DEG_LAT = 110574; // mean metres per degree of latitude

/** Exponential moving average. alpha in (0,1]; higher = snappier. */
export function ema(prev, x, alpha = 0.3) {
  if (!Number.isFinite(x)) return prev;
  if (prev == null || !Number.isFinite(prev)) return x;
  return prev + alpha * (x - prev);
}

/** Normalise an RSSI (dBm) to a 0..1 "how hot" value for meters/bars/audio. */
export function quality(rssi, lo = -95, hi = -35) {
  if (rssi == null || !Number.isFinite(rssi)) return 0;
  return Math.max(0, Math.min(1, (rssi - lo) / (hi - lo)));
}

/**
 * Log-distance path-loss range estimate.
 *   d = refDist * 10^((refRssi - rssi) / (10 * n))
 * refRssi = RSSI measured at refDist (1 m by default); n = path-loss exponent
 * (~2.0 free space, ~2.7–3.5 indoors/cluttered). Clamped to a sane range.
 */
export function rssiToMeters(rssi, cal = {}) {
  const { refRssi = -40, refDist = 1, n = 2.5 } = cal;
  if (rssi == null || !Number.isFinite(rssi)) return null;
  const d = refDist * Math.pow(10, (refRssi - rssi) / (10 * n));
  return Math.max(0.1, Math.min(2000, d));
}

/** Inverse of rssiToMeters — the RSSI you'd expect at distance d (for drawing). */
export function metersToRssi(d, cal = {}) {
  const { refRssi = -40, refDist = 1, n = 2.5 } = cal;
  if (!(d > 0)) return refRssi;
  return refRssi - 10 * n * Math.log10(d / refDist);
}

/** Project a lat/lon to local east/north metres around a reference point. */
export function localXY(ref, p) {
  const mPerLon = 111320 * Math.cos(ref.lat * DEG);
  return { x: (p.lon - ref.lon) * mPerLon, y: (p.lat - ref.lat) * M_PER_DEG_LAT };
}

/** Compass label for a bearing in degrees (0 = N, 90 = E). */
export function bearingToCompass(deg) {
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return dirs[Math.round(((deg % 360) + 360) % 360 / 45) % 8];
}

// Solve a 3x3 linear system A·x = b by Cramer's rule. Returns null if singular.
function solve3(A, b) {
  const det = (m) =>
    m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) -
    m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
    m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const D = det(A);
  if (Math.abs(D) < 1e-9) return null;
  const col = (m, i, v) => m.map((row, r) => row.map((val, c) => (c === i ? v[r] : val)));
  return [det(col(A, 0, b)) / D, det(col(A, 1, b)) / D, det(col(A, 2, b)) / D];
}

/**
 * Direction finding by spatial RSSI gradient ("synthetic aperture").
 * samples: [{lat, lon, rssi}] gathered as the operator moves around.
 * Fits rssi ≈ a·x + b·y + c (x=east, y=north, metres). The gradient (a,b)
 * points toward STRONGER signal = toward the emitter.
 * Returns { bearing(0..360, 0=N), confidence(0..1), gradMag(dB/m), spreadM } or
 * null when there isn't enough movement or signal variation to say anything.
 */
export function gradientBearing(samples, opts = {}) {
  const { minSamples = 6, minSpreadM = 4 } = opts;
  const pts = (samples || []).filter(
    (s) => s && Number.isFinite(s.lat) && Number.isFinite(s.lon) && Number.isFinite(s.rssi)
  );
  if (pts.length < minSamples) return null;

  const ref = {
    lat: pts.reduce((a, s) => a + s.lat, 0) / pts.length,
    lon: pts.reduce((a, s) => a + s.lon, 0) / pts.length,
  };
  const xy = pts.map((s) => ({ ...localXY(ref, s), r: s.rssi }));

  // need real spatial spread, else the fit is meaningless
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of xy) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y); }
  const spreadM = Math.hypot(maxX - minX, maxY - minY);
  if (spreadM < minSpreadM) return null;

  // weighted least-squares plane fit (uniform weights)
  let Sxx = 0, Sxy = 0, Syy = 0, Sx = 0, Sy = 0, Sxr = 0, Syr = 0, Sr = 0;
  const n = xy.length;
  for (const p of xy) {
    Sxx += p.x * p.x; Sxy += p.x * p.y; Syy += p.y * p.y;
    Sx += p.x; Sy += p.y; Sxr += p.x * p.r; Syr += p.y * p.r; Sr += p.r;
  }
  const sol = solve3([[Sxx, Sxy, Sx], [Sxy, Syy, Sy], [Sx, Sy, n]], [Sxr, Syr, Sr]);
  if (!sol) return null;
  const [a, b, c] = sol;
  const gradMag = Math.hypot(a, b);
  if (!(gradMag > 0)) return null;

  // goodness of fit (R²), used as the confidence spine
  const meanR = Sr / n;
  let ssTot = 0, ssRes = 0;
  for (const p of xy) {
    const pred = a * p.x + b * p.y + c;
    ssTot += (p.r - meanR) ** 2;
    ssRes += (p.r - pred) ** 2;
  }
  if (ssTot < 1e-6) return null; // no signal variation → nothing to point at
  const r2 = Math.max(0, 1 - ssRes / ssTot);

  // bearing: gradient points toward increasing RSSI (toward emitter)
  const bearing = (Math.atan2(a, b) / DEG + 360) % 360; // atan2(east, north)
  // confidence folds in fit quality and how far we actually moved
  const spreadFactor = Math.min(1, spreadM / 15);
  const confidence = Math.max(0, Math.min(1, r2 * spreadFactor));
  return { bearing, confidence, gradMag, spreadM, r2 };
}

/**
 * Rough emitter-location guess from strength-weighted sample positions.
 * stations: [{lat, lon, rssi}]. Weights by linear power so the estimate is
 * pulled toward wherever the signal was strongest. Not a precise fix — a hint
 * to draw once you've circled the target. Returns {lat, lon} or null.
 */
export function estimateLocation(stations) {
  const pts = (stations || []).filter(
    (s) => s && Number.isFinite(s.lat) && Number.isFinite(s.lon) && Number.isFinite(s.rssi)
  );
  if (pts.length < 2) return null;
  let wsum = 0, lat = 0, lon = 0;
  for (const s of pts) {
    const w = Math.pow(10, s.rssi / 10); // linear power
    wsum += w; lat += w * s.lat; lon += w * s.lon;
  }
  if (!(wsum > 0)) return null;
  return { lat: lat / wsum, lon: lon / wsum, weight: wsum };
}
