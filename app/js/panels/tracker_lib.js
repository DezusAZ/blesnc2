// Anti-stalking BLE tracker detection + identification. Covers the whole item-
// finder ecosystem: Apple AirTag / Find My (and findable AirPods), Samsung Galaxy
// SmartTag family, Tile, Chipolo, Pebblebee, and the Google "Find My Device"
// network (Chipolo / Pebblebee / Motorola / Eufy / Jio / Rolling Square / Hama
// tags), plus generic DULT trackers. Signatures (service UUIDs, company IDs,
// manufacturer-data layout) follow the public AirGuard implementation
// (seemoo-lab, TU Darmstadt) and the DULT standard.
//
// We classify on whatever a BLE scan exposes. The firmware ALWAYS gives company
// id, name, address and address type; it opportunistically gives advertised
// service UUIDs and raw advert bytes. Service UUIDs are the gold standard; where
// they aren't exposed we fall back to company id + name (lower confidence).

// ---- company IDs (BLE SIG manufacturer IDs, 16-bit) ----
export const APPLE = 0x004c, SAMSUNG = 0x0075;

// ---- advertised service UUIDs (16-bit) that identify each ecosystem ----
export const FINDMY_SVC = 0xfd6f;             // Apple Find My offline-finding
export const TILE_UUIDS = [0xfeed, 0xfeec, 0xfd84]; // Tile (incl. legacy)
export const SMARTTAG_SVC = 0xfd5a;           // Samsung SmartThings Find
export const CHIPOLO_SVC = 0xfe33;            // Chipolo (own network)
export const PEBBLEBEE_SVC = 0xfa25;          // Pebblebee (own network)
export const GOOGLE_SVC = 0xfeaa;             // Google Find My Device network (also Eddystone)
// DULT "play sound" service is 128-bit; it only shows when the firmware exposes
// full-length service UUIDs (obs.svcUuids128).
export const DULT_SVC_128 = '15190001-12f4-c226-88ed-2ac5579f2a85';

export const CONF_RANK = { confirmed: 3, likely: 2, possible: 1 };

// obs = { mac, company_id?, name?, svcUuids?: number[] (16-bit),
//         svcUuids128?: string[] (full UUIDs), raw?: Uint8Array (mfg/adv bytes) }
// → null, or a verdict:
//   { tracker, brand, model?, category, confidence, method, why, ringable }
// category ∈ apple | samsung | tile | chipolo | pebblebee | google | dult | other
// ringable = true when Tag Chirp (findmy_sound) can make it play a sound.
export function classifyTracker(obs) {
  const name = (obs.name || '').toLowerCase();
  const svc = obs.svcUuids || [];
  const svc128 = (obs.svcUuids128 || []).map((u) => String(u).toLowerCase());
  const raw = obs.raw;
  const has = (u) => svc.includes(u);

  // --- Tile ---
  if (name.includes('tile') || TILE_UUIDS.some(has))
    return v('confirmed', 'Tile', 'tile', { method: 'tile_sig', why: 'Tile service UUID / name', ringable: false });

  // --- Samsung Galaxy SmartTag family ---
  if (has(SMARTTAG_SVC) || (obs.company_id === SAMSUNG && (name.includes('smarttag') || name.includes('smart tag'))))
    return v('confirmed', 'Samsung SmartTag', 'samsung', { model: samsungModel(name), method: 'samsung_sig', why: 'SmartThings Find service / Samsung beacon', ringable: false });

  // --- Chipolo (own network; "Spot" models instead ride Apple/Google, caught below) ---
  if (name.includes('chipolo') || has(CHIPOLO_SVC))
    return v('confirmed', 'Chipolo', 'chipolo', { method: 'chipolo_sig', why: 'Chipolo service UUID / name', ringable: false });

  // --- Pebblebee (own network; also sold as Apple/Google variants) ---
  if (name.includes('pebblebee') || has(PEBBLEBEE_SVC))
    return v('confirmed', 'Pebblebee', 'pebblebee', { method: 'pebblebee_sig', why: 'Pebblebee service UUID / name', ringable: false });

  // --- Google Find My Device network (shares 0xFEAA with Eddystone beacons) ---
  if (has(GOOGLE_SVC) || isGoogleName(name)) {
    const known = isGoogleName(name);
    return v(known ? 'confirmed' : 'likely', 'Google Find My', 'google', {
      model: googleMaker(name),
      method: 'google_fmdn',
      why: known ? 'Google Find My network device (by name)' : 'Google Find My / Eddystone service UUID (0xFEAA)',
      ringable: true, // Google tags use the DULT sound service
    });
  }

  // --- Apple Find My (AirTag, third-party Find My, findable AirPods) ---
  if (has(FINDMY_SVC))
    return v('confirmed', 'Apple Find My', 'apple', { method: 'findmy_svc', why: 'Apple Find My offline-finding service UUID', ringable: true });
  if (obs.company_id === APPLE && raw && findMyTypeByte(raw)) {
    const airpods = appleIsAirPods(raw);
    return v('confirmed', airpods ? 'AirPods (findable)' : 'AirTag / Find My', 'apple', {
      model: airpods ? 'AirPods' : null,
      method: 'findmy_mfg',
      why: 'Apple Find My manufacturer data (type 0x12)',
      ringable: !airpods, // AirPods don't take the locate-sound write
    });
  }
  // --- DULT standard tracker (full-length service exposed) ---
  if (svc128.includes(DULT_SVC_128))
    return v('confirmed', 'DULT tracker', 'dult', { method: 'dult_svc', why: 'DULT unwanted-tracking service UUID', ringable: true });

  // --- weak: a nameless Apple beacon is very often an AirTag/Find My device ---
  if (obs.company_id === APPLE && !obs.name)
    return v('possible', 'Apple (nameless)', 'apple', { method: 'apple_nameless', why: 'Nameless Apple beacon — likely an AirTag/Find My device (raw advert needed to confirm)', ringable: true });

  return null;
}

function samsungModel(name) {
  if (/tag\s*2/.test(name)) return 'SmartTag 2';
  if (name.includes('+') || name.includes('plus')) return 'SmartTag+';
  if (name.includes('smarttag') || name.includes('smart tag')) return 'SmartTag';
  return null;
}
function isGoogleName(name) {
  return /pebblebee|chipolo|motorola|moto tag|eufy|\bjio\b|rolling square|hama/.test(name);
}
function googleMaker(name) {
  if (/motorola|moto tag/.test(name)) return 'Moto Tag';
  if (name.includes('eufy')) return 'eufy SmartTrack';
  if (/\bjio\b/.test(name)) return 'Jio';
  if (name.includes('rolling square')) return 'Rolling Square';
  if (name.includes('hama')) return 'Hama';
  if (name.includes('chipolo')) return 'Chipolo (Google)';
  if (name.includes('pebblebee')) return 'Pebblebee (Google)';
  return null;
}

// Apple Find My manufacturer data: company id 4C 00 then type 0x12 (Find My) or
// 0x07 (pairing). Accept either the full mfg blob or a bare payload.
function findMyTypeByte(raw) {
  for (let i = 0; i + 2 < raw.length; i++) {
    if (raw[i] === 0x4c && raw[i + 1] === 0x00 && (raw[i + 2] === 0x12 || raw[i + 2] === 0x07)) return true;
  }
  return raw.length > 0 && (raw[0] === 0x12 || raw[0] === 0x07);
}
// Status byte distinguishes findable AirPods (bits 3-4 both set) from an AirTag.
function appleIsAirPods(raw) {
  for (let i = 0; i + 2 < raw.length; i++) {
    if (raw[i] === 0x4c && raw[i + 1] === 0x00 && raw[i + 2] === 0x12) return (raw[i + 4] & 0x18) === 0x18;
  }
  if (raw.length > 2 && raw[0] === 0x12) return (raw[2] & 0x18) === 0x18;
  return false;
}
function v(confidence, brand, category, extra) {
  return { tracker: true, brand, category, confidence, model: null, ringable: false, ...extra };
}

// A tracker seen at ≥2 distinct places (or persisting a long time) while you move
// is the "following me" signal. Grid coords to ~50 m so tiny GPS jitter isn't a
// new place; return true once it has appeared at 2+ distinct cells.
export function isFollowing(rec, minPlaces = 2, minMs = 4 * 60 * 1000) {
  const places = rec.places ? rec.places.size : 0;
  const dur = (rec.last || 0) - (rec.first || 0);
  return places >= minPlaces || (places >= 1 && dur >= minMs) || (dur >= minMs && rec.count >= 8);
}
export function gridKey(lat, lon) { return `${(lat * 2000 | 0)},${(lon * 2000 | 0)}`; } // ~50 m cells

// Short, static field-guide of the trackers we identify (for the Tag ID panel).
export const TRACKER_GUIDE = [
  { category: 'apple', brand: 'Apple AirTag / Find My', blurb: 'Apple’s tag + any third-party Find My accessory. Nameless; Apple company ID 0x004C, Find My service 0xFD6F.', ringable: true },
  { category: 'samsung', brand: 'Samsung Galaxy SmartTag', blurb: 'SmartTag, SmartTag+, SmartTag 2. SmartThings Find service 0xFD5A, Samsung company ID 0x0075.', ringable: false },
  { category: 'tile', brand: 'Tile', blurb: 'Mate / Pro / Slim / Sticker. Service 0xFEED (older 0xFEEC / 0xFD84); usually names itself “Tile”.', ringable: false },
  { category: 'google', brand: 'Google Find My Device', blurb: 'Chipolo, Pebblebee, Moto Tag, eufy, Jio, Rolling Square, Hama tags on Google’s network. Service 0xFEAA.', ringable: true },
  { category: 'chipolo', brand: 'Chipolo', blurb: 'ONE / CARD on Chipolo’s own network (service 0xFE33). “Spot” models ride Apple/Google instead.', ringable: false },
  { category: 'pebblebee', brand: 'Pebblebee', blurb: 'Clip / Card / Tag (service 0xFA25). Also sold in Apple and Google network variants.', ringable: false },
  { category: 'dult', brand: 'DULT tracker', blurb: 'Any tracker speaking the cross-vendor “Detecting Unwanted Location Trackers” standard.', ringable: true },
];
