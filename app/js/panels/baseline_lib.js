// Pure logic for the RF Baseline ("flight recorder"). The panel owns scanning,
// persistence and UI; this holds the testable decisions: give a device a stable
// fingerprint, track how persistently it is seen, decide whether it belongs to
// the learned baseline, and decide when a *new persistent* emitter should alert.
//
// Why fingerprint instead of just MAC: BLE addresses rotate (random-resolvable),
// so a MAC alone can't tell "the same thing is still here". When a device carries
// a stable signature (name / company ID / advertised service UUIDs) we key on that
// — it survives MAC rotation, so a tag sitting next to you keeps accumulating
// sightings on ONE key. A device with no signature falls back to its MAC; such a
// device only trips the alert if its MAC is actually stable (a fixed bug/camera),
// while a rotating-MAC nuisance never piles up on one key and is naturally ignored.

export const normMac = (s) => String(s || '').toLowerCase().replace(/[^0-9a-f]/g, '');

// Sensitivity presets: how many sightings over how long before a new device
// counts as a *persistent* emitter (something that showed up and stuck around,
// not a passer-by). Stricter = fewer false alarms, slower to flag.
export const SENSITIVITY = [
  { value: 'fast', label: 'Fast — 2 sightings / 30s', minHits: 2, minSpanMs: 30000 },
  { value: 'normal', label: 'Normal — 3 sightings / 1 min', minHits: 3, minSpanMs: 60000 },
  { value: 'strict', label: 'Strict — 5 sightings / 3 min', minHits: 5, minSpanMs: 180000 },
];
export const DEFAULT_SENSITIVITY = 'normal';
export const sensitivityOf = (v) => SENSITIVITY.find((s) => s.value === v) || SENSITIVITY[1];

// obs: { address, name?, company_id?, svcUuids?: number[] }
// Returns { key, kind: 'sig'|'mac', label }.
export function fingerprint(obs) {
  const name = String(obs.name || '').trim();
  const comp = obs.company_id;
  const svc = Array.isArray(obs.svcUuids) && obs.svcUuids.length
    ? [...new Set(obs.svcUuids)].sort((a, b) => a - b) : null;
  const hasSig = !!name || comp != null || !!svc;
  if (hasSig) {
    const key = `sig|${name.toLowerCase()}|${comp != null ? comp : ''}|${svc ? svc.map((u) => u.toString(16)).join(',') : ''}`;
    const label = name
      || (comp != null ? `company 0x${comp.toString(16).padStart(4, '0')}` : '')
      || (svc ? `svc ${svc.map((u) => '0x' + u.toString(16).padStart(4, '0')).join(', ')}` : 'device');
    return { key, kind: 'sig', label };
  }
  return { key: `mac|${normMac(obs.address)}`, kind: 'mac', label: obs.address || '(unknown)' };
}

// Fold one sighting into a presence track. track: { firstSeen, lastSeen, hits,
// bestRssi, lastRssi }. Returns the (mutated-or-created) track.
export function updateTrack(track, rssi, now) {
  const t = track || { firstSeen: now, lastSeen: now, hits: 0, bestRssi: -999, lastRssi: null };
  t.hits++;
  t.lastSeen = now;
  t.lastRssi = rssi ?? t.lastRssi;
  if (rssi != null && rssi > t.bestRssi) t.bestRssi = rssi;
  return t;
}

// How long (ms) we have been observing this device.
export const trackSpan = (track) => (track ? Math.max(0, track.lastSeen - track.firstSeen) : 0);

// A device is "persistent" once it's been seen enough times AND across a long
// enough span (so a single burst of sightings doesn't qualify).
export function isPersistent(track, opts) {
  if (!track) return false;
  const o = opts || sensitivityOf(DEFAULT_SENSITIVITY);
  return track.hits >= o.minHits && trackSpan(track) >= o.minSpanMs;
}

// Display status for a live track against the baseline.
export function emitterStatus(track, inBaseline, opts) {
  if (inBaseline) return 'baseline';
  if (isPersistent(track, opts)) return 'persistent';
  return 'new';
}

// Should we raise an alert for this track right now? New (not baselined),
// persistent, and not already alerted this run.
export function shouldFlag(track, inBaseline, alerted, opts) {
  if (!track || inBaseline || alerted) return false;
  return isPersistent(track, opts);
}

// Count baselined keys.
export const baselineSize = (baseline) => (baseline && baseline.keys ? Object.keys(baseline.keys).length : 0);

export function emptyBaseline() { return { name: '', createdAt: Date.now(), keys: {} }; }

// Fold a sighting into a baseline entry (learn mode).
export function learn(baseline, fp, obs, rssi, now) {
  const e = baseline.keys[fp.key] || { key: fp.key, kind: fp.kind, label: fp.label, firstSeen: now, lastSeen: now, hits: 0, bestRssi: -999 };
  e.hits++;
  e.lastSeen = now;
  if (rssi != null && rssi > e.bestRssi) e.bestRssi = rssi;
  if (obs.name) e.name = obs.name;
  if (obs.company_id != null) e.company_id = obs.company_id;
  if (obs.svcUuids && obs.svcUuids.length) e.svcUuids = obs.svcUuids;
  baseline.keys[fp.key] = e;
  return e;
}
