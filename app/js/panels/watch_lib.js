// Pure matching + proximity logic for the device Watchlist. The panel owns
// scanning, persistence and UI; this holds the testable decisions: does a scanned
// device match a watch rule, is it "near" enough, and should an alert fire now.

export const MATCH_TYPES = ['mac', 'name', 'company', 'service'];

// Proximity presets: alert when RSSI (dBm) is at or above the threshold. Closer
// to 0 = stronger signal = physically nearer.
export const PROXIMITY = [
  { value: -100, label: 'Any detection' },
  { value: -75, label: 'Near (~room)' },
  { value: -60, label: 'Very near (~same area)' },
  { value: -48, label: 'Right here (~arm’s reach)' },
];
export const DEFAULT_THRESHOLD = -100;
export const DEFAULT_COOLDOWN_MS = 30000;
// How long without a sighting before a watched device is considered "gone" (so a
// later re-arrival alerts again rather than being swallowed by the cooldown).
export const ABSENT_MS = 20000;

export const normMac = (s) => String(s || '').toLowerCase().replace(/[^0-9a-f]/g, '');
export function parseU16(v) {
  if (v == null) return null;
  const s = String(v).toLowerCase().replace(/^0x/, '').replace(/[^0-9a-f]/g, '');
  if (!s) return null;
  const n = parseInt(s, 16);
  return Number.isFinite(n) ? n & 0xffff : null;
}

// device: { address, name?, company_id?, svcUuids?: number[] }
// entry:  { matchType, matchValue }
export function matchesEntry(device, entry) {
  const val = String(entry.matchValue || '').trim();
  if (!val) return false;
  switch (entry.matchType) {
    case 'mac': return !!device.address && normMac(device.address) === normMac(val);
    case 'name': return !!device.name && device.name.toLowerCase().includes(val.toLowerCase());
    case 'company': { const c = parseU16(val); return c != null && device.company_id === c; }
    case 'service': { const u = parseU16(val); return u != null && (device.svcUuids || []).includes(u); }
    default: return false;
  }
}

// First watch entry a device matches (used to label a scan hit).
export function firstMatch(device, entries) {
  for (const e of entries || []) if (matchesEntry(device, e)) return e;
  return null;
}

// Is this signal "near" per the entry's threshold?
export function isNear(rssi, threshold) {
  if (rssi == null || !Number.isFinite(rssi)) return false;
  return rssi >= (threshold == null ? DEFAULT_THRESHOLD : threshold);
}

// Should we raise an alert for this sighting right now?
// rt = per-entry runtime { lastAlert?, lastSeen? }. Fires when the device is
// near, alerts are on, and either it's newly (re)arrived or the cooldown lapsed.
export function shouldAlert(entry, rt, rssi, now, cooldownMs = DEFAULT_COOLDOWN_MS) {
  if (!entry || entry.alertOn === false) return false;
  if (!isNear(rssi, entry.rssiThreshold)) return false;
  const reArrived = !rt || !rt.lastSeen || (now - rt.lastSeen) > ABSENT_MS;
  if (!rt || rt.lastAlert == null) return true;
  if (reArrived) return true;
  return (now - rt.lastAlert) >= cooldownMs;
}

// A compact id for a new entry.
export function newId() { return 'w' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

// Human label for a rule, e.g. "name ~ Tile" / "mac AA:BB…".
export function ruleLabel(entry) {
  const v = entry.matchValue || '';
  switch (entry.matchType) {
    case 'mac': return `addr ${v}`;
    case 'name': return `name ~ “${v}”`;
    case 'company': return `company 0x${(parseU16(v) ?? 0).toString(16).padStart(4, '0')}`;
    case 'service': return `service 0x${(parseU16(v) ?? 0).toString(16).padStart(4, '0')}`;
    default: return v;
  }
}
