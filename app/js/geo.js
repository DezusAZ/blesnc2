// Browser Geolocation + geo math for the detection panels. The web Geolocation
// API gives us the operator's position for free (phone/laptop GPS) in a secure
// context — no add-on module needed — which is what lets us plot a drone's
// broadcast coordinates relative to you and export geotagged detections.

let watchId = null;
let last = null;            // { lat, lon, acc, ts }
const subs = new Set();

export const geoSupported = () => typeof navigator !== 'undefined' && !!navigator.geolocation;
export const currentFix = () => last;

export function startGeo() {
  if (!geoSupported() || watchId != null) return;
  try {
    watchId = navigator.geolocation.watchPosition(
      (p) => { last = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, ts: Date.now() }; for (const s of subs) { try { s(last); } catch {} } },
      () => {}, // permission denied / unavailable — panels degrade gracefully
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 },
    );
  } catch {}
}
export function stopGeo() { if (watchId != null) { try { navigator.geolocation.clearWatch(watchId); } catch {} watchId = null; } }
export function onGeo(fn) { subs.add(fn); if (last) { try { fn(last); } catch {} } return () => subs.delete(fn); }

// Haversine great-circle distance (metres) + initial bearing (degrees) a→b.
export function distanceBearing(a, b) {
  const R = 6371000, rad = Math.PI / 180;
  const la1 = a.lat * rad, la2 = b.lat * rad;
  const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLon / 2) ** 2;
  const dist = 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  const y = Math.sin(dLon) * Math.cos(la2);
  const x = Math.cos(la1) * Math.sin(la2) - Math.sin(la1) * Math.cos(la2) * Math.cos(dLon);
  const bearing = (Math.atan2(y, x) / rad + 360) % 360;
  return { dist, bearing };
}

export const fmtDist = (m) => (m == null ? '—' : m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(2)} km`);
export const validCoord = (lat, lon) => Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0);

// GeoJSON FeatureCollection from points [{lat,lon,label,kind,...}] — for export
// to Google Earth / QGIS / any real map, keeping the app itself self-contained.
export function toGeoJSON(points) {
  return JSON.stringify({
    type: 'FeatureCollection',
    features: points.filter((p) => validCoord(p.lat, p.lon)).map((p) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [p.lon, p.lat] },
      properties: Object.fromEntries(Object.entries(p).filter(([k]) => k !== 'lat' && k !== 'lon')),
    })),
  }, null, 2);
}
