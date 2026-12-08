// Flock / ALPR detection signatures + classifier. The BLEShark is only the RF
// sensor; all "what is a Flock camera" knowledge lives here, web-side.
//
// Signatures are from the open-source counter-surveillance projects:
//   • colonelpanichacks/flock-you  (passive 2.4 GHz promiscuous detector)
//   • 0xXyc/flock-you-wifi-recon   (Jon Gaines' research + colonelpanic OUI list)
//   • justcallmekoko/ESP32Marauder issue #1211 (Flock OUI detection)
// Method: watch for Flock MAC OUIs and the signature WILDCARD PROBE REQUEST
// (probe-req with an empty SSID IE) they spray phoning home, plus known SSIDs.
// Espressif-range OUIs are common on non-Flock gear, so OUI-only is weak.

// Lowercase "aa:bb:cc" → info. `assigned` = allocated to Flock Safety directly
// (strong); the rest are OUIs repeatedly observed in Flock deployments (many are
// Espressif ESP32 modules → higher false-positive rate on their own).
export const FLOCK_OUIS = {
  'b4:1e:52': { vendor: 'Flock Safety', assigned: true },
  'd0:39:57': { vendor: 'Flock (observed)' },
  '24:b2:b9': { vendor: 'Flock (observed)' },
  '00:f4:8d': { vendor: 'Flock (observed · Espressif)' },
  '14:5a:fc': { vendor: 'Flock (observed · Espressif)' },
  '80:30:49': { vendor: 'Flock (observed)' },
  'e0:0a:f6': { vendor: 'Flock (observed)' },
};

// Known Flock SSIDs / hotspot patterns.
export const FLOCK_SSID_PATTERNS = [
  { re: /^Flock-[A-Z0-9]+$/i, label: 'Flock hotspot (Flock-XXXX)' },
  { re: /^FS Ext Battery$/i, label: 'Flock external battery' },
  { re: /^Penguin/i, label: 'Flock (Penguin)' },
  { re: /^Pigvision$/i, label: 'Flock (Pigvision)' },
];

export function ouiOf(mac) { return String(mac || '').toLowerCase().slice(0, 8); }

export function matchSsid(ssid, patterns = FLOCK_SSID_PATTERNS) {
  if (!ssid) return null;
  for (const p of patterns) if (p.re.test(ssid)) return p.label;
  return null;
}

export const CONFIDENCE_RANK = { confirmed: 3, likely: 2, possible: 1 };

// Classify one observation.
//   obs = { mac, ssid?, kind: 'ap'|'probe'|'data'|'ble', wildcard?: bool }
// Returns null (not Flock) or { flock:true, confidence, method, why, vendor, oui }.
export function classify(obs, db = {}) {
  const ouis = db.ouis || FLOCK_OUIS;
  const patterns = db.patterns || FLOCK_SSID_PATTERNS;
  const oui = ouiOf(obs.mac);
  const ouiHit = ouis[oui];
  const ssidHit = obs.ssid ? matchSsid(obs.ssid, patterns) : null;

  // Strongest signal wins.
  if (ssidHit) return v('confirmed', 'ssid_match', `SSID matches ${ssidHit}`, ssidHit, oui, ouiHit);
  if (ouiHit?.assigned) return v('confirmed', 'assigned_oui', 'MAC OUI is assigned to Flock Safety (B4:1E:52)', ouiHit.vendor, oui, ouiHit);
  if (ouiHit && obs.kind === 'probe' && obs.wildcard) return v('likely', 'oui+wildcard_probe', 'Flock-observed OUI sending a wildcard probe request (the Flock phone-home signature)', ouiHit.vendor, oui, ouiHit);
  if (ouiHit) return v('possible', 'oui_only', 'MAC OUI seen in Flock deployments (also used by other Espressif gear — weak on its own)', ouiHit.vendor, oui, ouiHit);
  return null;
}

function v(confidence, method, why, vendor, oui, ouiHit) {
  return { flock: true, confidence, method, why, vendor: vendor || ouiHit?.vendor || 'Flock', oui };
}
