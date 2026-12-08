// Detection helpers for the "Under Attack" monitor — pure logic, unit-tested.
// The panel feeds it Wi-Fi frames + BLE devices; this decides what's an attack.

// Sliding-window event-rate counter (deauth frames, BLE-spam new-address churn).
export class RateWindow {
  constructor(windowMs = 3000) { this.windowMs = windowMs; this.events = []; }
  add(ts) { this.events.push(ts); this._trim(ts); return this.events.length; }
  count(now) { this._trim(now); return this.events.length; }
  rate(now) { this._trim(now); return this.events.length / (this.windowMs / 1000); } // per second
  _trim(now) { const cut = now - this.windowMs; while (this.events.length && this.events[0] < cut) this.events.shift(); }
}

// Same SSID advertised from multiple BSSIDs → possible evil twin (also true of
// legit mesh/enterprise, so it's a "watch", elevated if a saved SSID gains a new
// BSSID). Track SSID → set of BSSIDs.
export class EvilTwin {
  constructor(savedSsids = []) { this.map = new Map(); this.saved = new Set(savedSsids); }
  add(ssid, bssid) {
    if (!ssid || !bssid) return null;
    let s = this.map.get(ssid);
    if (!s) { s = new Set(); this.map.set(ssid, s); }
    const before = s.size;
    s.add(bssid);
    if (s.size >= 2) return { ssid, bssids: [...s], saved: this.saved.has(ssid), grew: s.size > before };
    return null;
  }
  suspects() { return [...this.map.entries()].filter(([, s]) => s.size >= 2).map(([ssid, s]) => ({ ssid, bssids: [...s], saved: this.saved.has(ssid) })); }
}

// Normalize a BLE company id into a number, whatever shape the firmware reports:
//   76, "76", "0x004c", "004c", "4c00" (byte-swapped). Returns null if unusable.
export function normCompanyId(v) {
  if (v == null) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? (v & 0xffff) : null;
  const s = String(v).trim().toLowerCase();
  if (/^0x[0-9a-f]+$/.test(s)) return parseInt(s, 16) & 0xffff;
  if (/^[0-9]+$/.test(s)) return parseInt(s, 10) & 0xffff;         // decimal
  if (/^[0-9a-f]{4}$/.test(s)) return parseInt(s, 16) & 0xffff;    // "004c"
  if (/^[0-9a-f]{1,3}$/.test(s)) return parseInt(s, 16) & 0xffff;
  return null;
}

// Company ids of vendors whose adverts pop up pairing/proximity prompts — the
// ones BLE-spam tools impersonate.
const PAIRING_COMPANY = {
  0x004c: 'Apple Continuity',
  0x0006: 'Microsoft Swift Pair',
  0x0075: 'Samsung',
  0x00e0: 'Google',
};
// Service (data) UUIDs used by pairing/fast-pair flows.
const PAIRING_SVC = {
  0xfe2c: 'Google Fast Pair',
  0xfd5a: 'Samsung SmartThings',
  0xfd82: 'Samsung',
};

// A BLE advert that can trigger a pairing/proximity popup — the payload BLE-spam
// tools flood. Brand only; the ATTACK is the rate of fresh addresses doing this.
export function blePairingBrand(obs) {
  const svc = obs.svcUuids || [];
  for (const u of svc) if (PAIRING_SVC[u]) return PAIRING_SVC[u];
  const cid = normCompanyId(obs.company_id);
  if (cid != null && PAIRING_COMPANY[cid]) return PAIRING_COMPANY[cid];
  return null;
}

// Threat levels from measured signals.
export const THREAT = { CLEAR: 'clear', WATCH: 'watch', ATTACK: 'attack' };
export function deauthThreat(perSec) { return perSec >= 8 ? THREAT.ATTACK : perSec >= 2 ? THREAT.WATCH : THREAT.CLEAR; }
export function bleSpamThreat(newPerSec) { return newPerSec >= 6 ? THREAT.ATTACK : newPerSec >= 2 ? THREAT.WATCH : THREAT.CLEAR; }
// Raw new-address churn (any BLE advert), used when payloads can't be branded.
// Higher thresholds than branded spam: real dense areas produce a few new
// addresses/sec, but a spam flood emits a fresh random MAC per advert (dozens/s).
export function bleChurnThreat(newPerSec) { return newPerSec >= 20 ? THREAT.ATTACK : newPerSec >= 8 ? THREAT.WATCH : THREAT.CLEAR; }
export function evilTwinThreat(suspects) {
  if (suspects.some((s) => s.saved)) return THREAT.ATTACK; // a network you trust cloned
  return suspects.length ? THREAT.WATCH : THREAT.CLEAR;
}
