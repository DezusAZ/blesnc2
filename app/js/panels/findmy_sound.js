// findmy_sound.js — force a *separated* AirTag / Find My / DULT tracker to play its
// locate ("play sound") tone, so you can physically find a tracker that is
// following you. The Nano acts as a BLE central: connect → enumerate → write the
// sound control-point opcode. Authorized counter-surveillance use only.
//
// A tracker only exposes its sound service while it is AWAY from its owner
// (separated / "offline" state). That is exactly the case that matters here: a
// tag travelling with you is, by definition, separated from whoever owns it. When
// the owner's own phone is nearby the service is hidden and the connection is
// dropped by Apple's auth — nothing to do about that, and not our use case.
//
// Three control-point protocols exist. Opcodes/UUIDs are from the DULT standard
// and the public AirGuard implementation (seemoo-lab, TU Darmstadt):
//   AIRTAG  1st-gen AirTag — write 0xAF to 7DFC9001; no notify; the tag then
//           drops the link itself (that disconnect == success).
//   FINDMY  Apple fd44 service (3rd-party / newer) — start 01 00 03, stop 01 01 03;
//           notifications on; stop after a few seconds.
//   DULT    Cross-vendor "Detecting Unwanted Location Trackers" standard —
//           start 00 03 (Sound_Start), stop 01 03 (Sound_Stop); notifications on.

export const SOUND = {
  AIRTAG: {
    name: 'AirTag',
    service: '7dfc9000-7d1c-4951-86aa-8d9728f8d66c',
    char:    '7dfc9001-7d1c-4951-86aa-8d9728f8d66c',
    start: [0xaf],     // single trigger byte
    stop:  null,       // no explicit stop; the tag times out + drops the link
    notify: false,
    expectDisconnect: true, // writing the trigger makes the tag close the link
  },
  FINDMY: {
    name: 'Find My',
    serviceContains: 'fd44', // 0000fd44-0000-1000-8000-00805f9b34fb
    char: '4f860003-943b-49ef-bed4-2f730304427a',
    start: [0x01, 0x00, 0x03],
    stop:  [0x01, 0x01, 0x03],
    notify: true,
    stopAfterMs: 5000,
  },
  DULT: {
    name: 'DULT',
    service: '15190001-12f4-c226-88ed-2ac5579f2a85',
    char:    '8e0c0001-1d68-fb92-bf61-48377421680e',
    start: [0x00, 0x03], // Sound_Start (0x0300 LE)
    stop:  [0x01, 0x03], // Sound_Stop  (0x0301 LE)
    notify: true,
    stopAfterMs: 5000,
  },
};

// Try AirTag first (the common consumer case the user asks about), then the
// standards-based ones. Only the protocol whose service+char are actually present
// is used, so order just breaks ties when a device exposes more than one.
export const DEFAULT_PRIORITY = ['AIRTAG', 'DULT', 'FINDMY'];

const norm = (u) => String(u || '').toLowerCase().replace(/[^0-9a-f]/g, '');

/**
 * Pure: pick the first protocol (by priority) whose sound service AND its
 * control-point characteristic are present in the enumerated GATT tree.
 * services: [{ uuid, characteristics: [{ uuid, properties? }] }]
 * → { key, proto, service, characteristic } or null.
 */
export function chooseProtocol(services, priority = DEFAULT_PRIORITY) {
  const svcs = services || [];
  for (const key of priority) {
    const p = SOUND[key];
    if (!p) continue;
    const svc = svcs.find((s) => {
      const su = norm(s.uuid);
      if (p.service) return su === norm(p.service);
      if (p.serviceContains) return su.includes(norm(p.serviceContains));
      return false;
    });
    if (!svc) continue;
    const ch = (svc.characteristics || []).find((c) => norm(c.uuid) === norm(p.char));
    if (!ch) continue;
    return { key, proto: p, service: svc, characteristic: ch };
  }
  return null;
}

function hasIndicateOnly(ch) {
  const props = (ch.properties || []).map((x) => String(x).toLowerCase());
  const indicate = props.some((x) => x.includes('indicate'));
  const notify = props.some((x) => x.includes('notify'));
  return indicate && !notify;
}

/**
 * Connect to `target`, find a sound service, and make it chirp.
 * @param device  the Device (ctx.device) — needs gattConnect/gattEnum/gattWrite/
 *                gattSubscribe/gattDisconnect.
 * @param target  BLE address string.
 * @param opts    { addrType?, priority?, holdMs?, onStage?({step,detail}) }
 * @returns { ok, protocol, note? } ; throws on failure.
 *
 * Stages emitted: connecting → enumerating → selected → playing → (stopping) → done.
 */
export async function playSound(device, target, opts = {}) {
  const { addrType = 0, priority = DEFAULT_PRIORITY, holdMs, onStage } = opts;
  const stage = (step, detail) => { try { onStage && onStage({ step, detail }); } catch {} };

  stage('connecting', target);
  // Non-owner locate: a plain, unauthenticated connection — no pairing/bonding.
  await device.gattConnect(target, { addrType, secure: false, bond: false, timeoutMs: 8000 });

  try {
    stage('enumerating');
    const services = await device.gattEnum();
    const pick = chooseProtocol(services, priority);
    if (!pick) {
      throw new Error(
        'No AirTag / Find My / DULT sound service found. Either it is not a locatable ' +
        'tracker, or it is still near its owner (which hides the sound service).');
    }
    const p = pick.proto;
    const charUuid = pick.characteristic.uuid;
    stage('selected', p.name);

    if (p.notify) {
      // DULT / Find My report start/stop over notifications (or indications).
      try { await device.gattSubscribe(charUuid, hasIndicateOnly(pick.characteristic)); } catch {}
    }

    stage('playing', p.name);
    try {
      await device.gattWrite(charUuid, Uint8Array.from(p.start), true);
    } catch (e) {
      // An AirTag accepts the trigger then immediately closes the link, which some
      // stacks surface as a write/disconnect error even though the tone DID fire.
      if (p.expectDisconnect) {
        stage('done', `${p.name} triggered (tag dropped the link, as AirTags do)`);
        return { ok: true, protocol: p.name, note: 'disconnect-after-write' };
      }
      throw e;
    }

    if (p.stop) {
      const wait = holdMs != null ? holdMs : (p.stopAfterMs || 5000);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      stage('stopping', p.name);
      try { await device.gattWrite(charUuid, Uint8Array.from(p.stop), true); } catch {}
    }

    stage('done', p.name);
    return { ok: true, protocol: p.name };
  } finally {
    try { await device.gattDisconnect(); } catch {}
  }
}
