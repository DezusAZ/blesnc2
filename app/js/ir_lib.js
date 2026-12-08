// Shared, DOM-free IR helpers: the protocol table, the Flipper .ir parser/serializer
// (ported from the Rust core: core/src/ir.rs + core/src/ir_file.rs), and a check for
// whether a capture fits in one host->Nano frame. Used by the Infrared panel, the IR
// Remote DB panel, and the IRDB index builder (tools/irdb-build.mjs, under Node).
import { MAX_PAYLOAD } from './protocol.js';

// ---- protocol table (order + ids mirror ir.rs PROTOCOLS / Protocol enum) ----
export const PROTOCOLS = [
  ['nec', 3], ['sony', 4], ['rc5', 1], ['rc6', 2], ['samsung', 7], ['samsung36', 56],
  ['panasonic', 5], ['lg', 10], ['jvc', 6], ['whynter', 8], ['aiwa', 9], ['sanyo', 11],
  ['mitsubishi', 12], ['mitsubishi2', 39], ['dish', 13], ['sharp', 14], ['denon', 17],
  ['sherwood', 19], ['rcmm', 21], ['nikai', 29], ['magiquest', 35], ['lasertag', 36],
  ['gicable', 43], ['lutron', 47], ['pioneer', 50], ['legopf', 58], ['inax', 64],
  ['epson', 75], ['symphony', 76], ['doshisha', 81], ['multibrackets', 82], ['metz', 91],
  ['elitescreens', 95], ['milestag2', 97], ['xmp', 99], ['bose', 106], ['arris', 107],
  ['toto', 117],
];
export const PROTO_NAMES = PROTOCOLS.map(([n]) => n);
export const ID_TO_NAME = new Map(PROTOCOLS.map(([n, id]) => [id, n]));

export function describeCapture(cap) {
  return cap.kind === 'code'
    ? `${cap.protocol} 0x${cap.data} ${cap.bits}bit`
    : `raw ${cap.khz}kHz ${cap.timings.length} edges`;
}

// ======================= .ir file parser (port of ir_file.rs) =======================
// ---- does a capture fit in ONE host->Nano frame? ----
// A command frame's payload is [opcode u16][scope u8][JSON] and the Nano rejects
// payloads over MAX_PAYLOAD (512 B), so a long raw signal (typical of A/C remotes)
// can't be sent at all — the frame is dropped and the command times out. Build the
// exact JSON device.js sends (irTx / irRawTx) and measure it.
export const FRAME_JSON_BUDGET = MAX_PAYLOAD - 3;
export function txParams(cap, repeats = 0) {
  return cap.kind === 'code' ? irTxWire(cap, repeats) : { khz: cap.khz, timings: cap.timings };
}

// The exact IR_TX JSON the Nano accepts (client.rs ir_tx): protocol as its numeric
// IRremoteESP8266 id, data as uppercase hex with no 0x. Accepts a name or an id.
const NAME_TO_ID = new Map(PROTOCOLS);
export function irTxWire(code, repeats = 0) {
  const p = code.protocol;
  const id = typeof p === 'number' ? p : NAME_TO_ID.get(String(p).toLowerCase());
  if (!Number.isInteger(id)) throw new Error(`unknown IR protocol '${p}'`);
  const data = String(code.data ?? '0').trim().replace(/^0x/i, '').toUpperCase() || '0';
  return { protocol: id, data, bits: Number(code.bits) || 0, repeats: Number(repeats) || 0 };
}
export function checkSendable(cap, repeats = 0) {
  if (!cap) return { ok: false, reason: 'no signal' };
  const bytes = new TextEncoder().encode(JSON.stringify(txParams(cap, repeats))).length;
  if (bytes <= FRAME_JSON_BUDGET) return { ok: true, bytes };
  return { ok: false, bytes, reason: `too long for the Nano's link (${cap.kind === 'raw' ? cap.timings.length + ' edges, ' : ''}${bytes} of ${FRAME_JSON_BUDGET} bytes)` };
}

// ---- make a capture fit, losslessly ----
// Many raw captures (especially Pronto/CSV conversions) hold one complete frame
// followed by its repeats — e.g. a 67-edge NEC frame + dozens of 3-edge repeat
// codes. A single button press only needs the first frame (IRremoteESP8266 sends
// exactly one with repeats=0), so when EVERY later frame is an exact repeat of the
// first or a short (≤5-edge, data-less) repeat code, sending frame 1 alone is
// lossless. Genuine multi-part messages (two-part A/C frames) are left untouched.
export const FRAME_GAP_US = 15000;
const REPEAT_CODE_MAX = 5;
function splitFrames(t) {
  const out = []; let s = 0;
  for (let i = 1; i < t.length; i += 2) if (t[i] >= FRAME_GAP_US) { out.push(t.slice(s, i)); s = i + 1; }
  if (s < t.length) out.push(t.slice(s));
  return out;
}
const sameFrame = (a, b) => a.length === b.length && a.every((x, i) => Math.abs(x - b[i]) <= Math.max(200, x * 0.25));
export function trimRepeats(cap) {
  if (!cap || cap.kind !== 'raw') return null;
  const fr = splitFrames(cap.timings);
  if (fr.length < 2 || fr[0].length <= REPEAT_CODE_MAX) return null;
  if (!fr.slice(1).every((f) => sameFrame(f, fr[0]) || f.length <= REPEAT_CODE_MAX)) return null;
  return { kind: 'raw', khz: cap.khz, timings: fr[0], droppedRepeats: fr.length - 1 };
}
// What to actually transmit: the capture itself if it fits one frame, else its
// lossless first-frame trim if THAT fits. → { ok, cap, trimmed, reason }
export function fitForNano(cap, repeats = 0) {
  const fit = checkSendable(cap, repeats);
  if (fit.ok) return { ok: true, cap, trimmed: 0 };
  const t = trimRepeats(cap);
  if (t && checkSendable(t).ok) return { ok: true, cap: t, trimmed: t.droppedRepeats };
  return { ok: false, cap, trimmed: 0, reason: fit.reason };
}

const SIGNALS_HEADER = 'IR signals file';
const LIBRARY_HEADER = 'IR library file';
export const MAX_RAW_TIMINGS = 512;

// Parse a Flipper .ir file into { filetype, version, buttons: [{ name, capture }] }.
// Strict (default): any malformed line/button throws — used for user imports,
// matching the Rust core. Lenient ({ lenient: true }): a bad button becomes
// { name, error }, junk lines are skipped, raw timings are kept whole (so the
// frame check can say "too long" instead of sending a truncated signal), and a
// file with no buttons returns an empty list — used for the community IR DB,
// where one odd entry must never hide an otherwise good remote.
export function parseIrText(text, { lenient = false } = {}) {
  let filetype = '', version = 1;
  const buttons = [];
  let cur = pendingNew();
  const flush = (lineno) => {
    if (!lenient) flushPending(cur, buttons, lineno);
    else if (cur.name != null) {
      try {
        if (cur.bad) throw new Error(cur.bad);
        flushPending(cur, buttons, lineno, true);
      } catch (e) { buttons.push({ name: cur.name, error: e.message }); }
    }
    cur = pendingNew();
  };
  const lines = String(text).split(/\r?\n/);
  lines.forEach((raw, idx) => {
    const line = raw.trim();
    if (!line) return;
    if (line.startsWith('#')) { flush(idx + 1); return; }
    const ci = line.indexOf(':');
    if (ci < 0) { if (lenient) return; throw new Error(`line ${idx + 1}: expected key: value`); }
    const key = line.slice(0, ci).trim();
    const val = line.slice(ci + 1).trim();
    try {
      switch (key) {
        case 'Filetype': filetype = val; break;
        case 'Version': { const n = parseInt(val, 10); if (!Number.isFinite(n)) throw new Error(`line ${idx + 1}: bad Version`); version = n; break; }
        case 'name': if (cur.name != null) flush(idx + 1); cur.name = val; break;
        case 'type': cur.typ = val; break;
        case 'protocol': cur.protocol = val; break;
        case 'address': cur.address = parseLeU32Bytes(val); break;
        case 'command': cur.command = parseLeU32Bytes(val); break;
        case 'frequency': { const n = parseInt(val, 10); if (!Number.isFinite(n)) throw new Error(`line ${idx + 1}: frequency`); cur.frequency = n; break; }
        case 'duty_cycle': break; // ignored
        case 'data': cur.timings = parseTimingsLine(val); break;
        default: break;
      }
    } catch (e) {
      if (!lenient) throw e;
      if (key === 'Version') version = 1; else cur.bad = e.message;
    }
  });
  flush(lines.length);

  if (lenient) return { filetype: filetype || SIGNALS_HEADER, version, buttons };
  if (filetype === '') filetype = SIGNALS_HEADER;
  else if (filetype !== SIGNALS_HEADER && filetype !== LIBRARY_HEADER) throw new Error(`unsupported Filetype '${filetype}'`);
  if (!buttons.length) throw new Error('no buttons in .ir file');
  return { filetype, version, buttons };
}

function pendingNew() { return { name: null, typ: null, protocol: null, address: null, command: null, frequency: null, timings: null, bad: null }; }

function flushPending(p, buttons, lineno, keepWhole = false) {
  if (p.name == null) return;
  const typ = (p.typ || '').toLowerCase();
  let capture;
  if (typ === 'parsed') {
    if (p.protocol == null) throw new Error(`line ${lineno}: parsed button missing protocol`);
    if (p.address == null) throw new Error(`line ${lineno}: parsed button missing address`);
    if (p.command == null) throw new Error(`line ${lineno}: parsed button missing command`);
    capture = parsedToCode(p.protocol, p.address, p.command);
  } else if (typ === 'raw') {
    const freq = p.frequency == null ? 38000 : p.frequency;
    if (p.timings == null) throw new Error(`line ${lineno}: raw button missing data`);
    capture = rawFromFile(freq, p.timings, keepWhole);
  } else if (typ === '') {
    throw new Error(`button '${p.name}' missing type`);
  } else {
    throw new Error(`button '${p.name}': unknown type '${p.typ}'`);
  }
  buttons.push({ name: p.name, capture });
}

function parseLeU32Bytes(s) {
  const parts = s.trim().split(/\s+/).filter(Boolean);
  if (!parts.length || parts.length > 4) throw new Error(`expected 1-4 hex bytes, got '${s}'`);
  let v = 0;
  for (let i = 0; i < parts.length; i++) { const b = parseInt(parts[i], 16); if (!Number.isFinite(b)) throw new Error(`bad hex byte ${parts[i]}`); v |= (b & 0xFF) << (8 * i); }
  return v >>> 0;
}
function encodeLeU32Bytes(v) {
  const b = [v & 0xFF, (v >>> 8) & 0xFF, (v >>> 16) & 0xFF, (v >>> 24) & 0xFF];
  return b.map((x) => x.toString(16).padStart(2, '0').toUpperCase()).join(' ');
}
function parseTimingsLine(s) {
  const out = [];
  for (const p of s.split(/\s+/).filter(Boolean)) { const n = parseInt(p, 10); if (!Number.isFinite(n)) throw new Error(`bad timing '${p}'`); out.push(n); }
  if (!out.length) throw new Error('empty timing list');
  return out;
}
function rawFromFile(freqHz, timings, keepWhole = false) {
  if (!timings.length) throw new Error('empty raw timings');
  const khz = Math.max(1, Math.floor(freqHz / 1000));
  const out = [];
  const cap = keepWhole ? timings.length : MAX_RAW_TIMINGS;
  for (let i = 0; i < timings.length && i < cap; i++) {
    let t = timings[i];
    if (t > 65535) {
      // Timings alternate mark, space, mark… (index 0 = mark). An over-long SPACE is
      // just the silence between repeated frames — any gap past ~10 ms reads as a frame
      // break — so clamp it to the Nano's u16 limit. An over-long MARK is corrupt.
      if (i % 2 === 0) throw new Error(`mark ${t} exceeds u16`);
      t = 65535;
    }
    out.push(t);
  }
  return { kind: 'raw', khz, timings: out };
}

// ---- FILE_PROTOS table + pack/unpack (port of ir_file.rs) ----
// pack kinds: nec8 nec16 samsung32 sirc12 sirc15 sirc20 rc5 rc6 kaseikyo pioneer generic
const FILE_PROTOS = [
  { aliases: ['nec'], wire: 'NEC', device: 'nec', pack: 'nec8' },
  { aliases: ['necext'], wire: 'NECext', device: 'nec', pack: 'nec16' },
  { aliases: ['nec42', 'nec42ext'], wire: 'NEC', device: 'nec', pack: 'nec8' },
  { aliases: ['samsung32', 'samsung'], wire: 'Samsung32', device: 'samsung', pack: 'samsung32' },
  { aliases: ['rc5', 'rc5x'], wire: 'RC5', device: 'rc5', pack: 'rc5' },
  { aliases: ['rc6'], wire: 'RC6', device: 'rc6', pack: 'rc6' },
  { aliases: ['sirc', 'sony'], wire: 'SIRC', device: 'sony', pack: 'sirc12' },
  { aliases: ['sirc15'], wire: 'SIRC15', device: 'sony', pack: 'sirc15' },
  { aliases: ['sirc20'], wire: 'SIRC20', device: 'sony', pack: 'sirc20' },
  { aliases: ['kaseikyo', 'panasonic'], wire: 'Kaseikyo', device: 'panasonic', pack: 'kaseikyo' },
  { aliases: ['pioneer'], wire: 'Pioneer', device: 'pioneer', pack: 'pioneer' },
];
function lookupFileProto(name) { const n = name.toLowerCase(); return FILE_PROTOS.find((p) => p.aliases.includes(n)); }
function byPack(kind) { return FILE_PROTOS.find((p) => p.pack === kind); }

export function parsedToCode(protocol, address, command) {
  const fp = lookupFileProto(protocol);
  if (fp) {
    const [data, bits] = pack(fp.pack, address, command);
    return { kind: 'code', protocol: fp.device, data: data.toString(16).toUpperCase(), bits };
  }
  const name = PROTO_NAMES.find((n) => n === protocol.toLowerCase());
  if (!name) throw new Error(`unsupported IR protocol '${protocol}'`);
  const [data, bits] = pack('generic', address, command);
  return { kind: 'code', protocol: name, data: data.toString(16).toUpperCase(), bits };
}

// determine pack kind + wire name for an existing code capture (pack_for_code)
function packForCode(cap) {
  const data = BigInt('0x' + (cap.data || '0'));
  switch (cap.protocol) {
    case 'nec': {
      const d = Number(data & 0xFFFFFFFFn);
      const b3 = (d >>> 24) & 0xFF, b2 = (d >>> 16) & 0xFF;
      const fp = b2 === (b3 ^ 0xFF) ? byPack('nec8') : byPack('nec16');
      return [fp.pack, fp.wire];
    }
    case 'sony': {
      if (cap.bits === 15) { const fp = byPack('sirc15'); return [fp.pack, fp.wire]; }
      if (cap.bits === 20) { const fp = byPack('sirc20'); return [fp.pack, fp.wire]; }
      const fp = byPack('sirc12'); return [fp.pack, fp.wire];
    }
    case 'samsung': { const fp = byPack('samsung32'); return [fp.pack, fp.wire]; }
    case 'rc5': { const fp = byPack('rc5'); return [fp.pack, fp.wire]; }
    case 'rc6': { const fp = byPack('rc6'); return [fp.pack, fp.wire]; }
    case 'panasonic': { const fp = byPack('kaseikyo'); return [fp.pack, fp.wire]; }
    case 'pioneer': { const fp = byPack('pioneer'); return [fp.pack, fp.wire]; }
    default: return ['generic', cap.protocol];
  }
}
function codeToFile(cap) {
  const [kind, wire] = packForCode(cap);
  const data = BigInt('0x' + (cap.data || '0'));
  const [address, command] = unpack(kind, data);
  return [wire, address, command];
}

function pack(kind, address, command) {
  const A = BigInt(address >>> 0), C = BigInt(command >>> 0);
  switch (kind) {
    case 'nec8': return [encodeNec(address & 0xFF, command & 0xFF), 32];
    case 'nec16': return [encodeNec(address & 0xFFFF, command & 0xFFFF), 32];
    case 'samsung32': return [BigInt(encodeSamsung(address & 0xFF, command & 0xFF)), 32];
    case 'sirc12': return [BigInt(encodeSony(address & 0x1F, command, 12)), 12];
    case 'sirc15': return [BigInt(encodeSony(address & 0xFF, command, 15)), 15];
    case 'sirc20': return [BigInt(encodeSony(address & 0x1FFF, command, 20)), 20];
    case 'rc5': return [((A & 0x1Fn) << 6n) | (C & 0x3Fn), 12];
    case 'rc6': return [((A & 0xFFn) << 8n) | (C & 0xFFn), 20];
    case 'kaseikyo': return [A | (C << 32n), 48];
    case 'pioneer': return [(A & 0xFFFFn) | ((C & 0xFFFFn) << 16n), 32];
    case 'generic': default: return [A | (C << 32n), 0];
  }
}
function unpack(kind, data) {
  switch (kind) {
    case 'nec8': case 'nec16': return decodeNec(data);
    case 'samsung32': { const d = Number(data & 0xFFFFFFFFn); return [reverseBits((d >>> 24) & 0xFF, 8), reverseBits((d >>> 8) & 0xFF, 8)]; }
    case 'sirc12': return decodeSony(data, 12, 0x1F);
    case 'sirc15': return decodeSony(data, 15, 0xFF);
    case 'sirc20': return decodeSony(data, 20, 0x1FFF);
    case 'rc5': return [Number((data >> 6n) & 0x1Fn), Number(data & 0x3Fn)];
    case 'rc6': return [Number((data >> 8n) & 0xFFn), Number(data & 0xFFn)];
    case 'kaseikyo': return [Number(data & 0xFFFFFFFFn), Number((data >> 32n) & 0xFFFFFFFFn)];
    case 'pioneer': return [Number(data & 0xFFFFn), Number((data >> 16n) & 0xFFFFn)];
    case 'generic': default: return [Number(data & 0xFFFFFFFFn), Number((data >> 32n) & 0xFFFFFFFFn)];
  }
}

// The Nano's protocol ids are IRremoteESP8266's decode_type_t, so IR_TX data must be
// in that library's MSB-first convention. The vendor port (ir_file.rs) gets this
// right for NEC but packed Sony and Samsung32 "logically", which sends the wrong
// bits; these follow IRremoteESP8266's encodeSony / encodeSAMSUNG instead (pinned
// by test/ir_lib.sim.mjs to the canonical Sony 0xA90 / Samsung 0xE0E040BF power codes).
// Samsung32: address byte is repeated (not inverted, unlike NEC), command + ~command.
function encodeSamsung(address, command) {
  const ra = reverseBits(address, 8), rc = reverseBits(command, 8);
  return (((ra << 24) >>> 0) | (ra << 16) | (rc << 8) | (rc ^ 0xFF)) >>> 0;
}
// SIRC: (address << 7 | command), sent LSB-first → bit-reversed over nbits.
function encodeSony(address, command, nbits) { return reverseBits(((address << 7) | (command & 0x7F)) >>> 0, nbits); }
function decodeSony(data, nbits, amask) {
  const logical = reverseBits(Number(data & 0xFFFFFn), nbits);
  return [(logical >>> 7) & amask, logical & 0x7F];
}

// NEC address/command packing (encode_nec / decode_nec / reverse_bits)
function encodeNec(address, command) {
  let cmd = command & 0xFF;
  cmd = reverseBits(cmd, 8);
  cmd = (cmd << 8) + (cmd ^ 0xFF); // fits in 16 bits
  const cmdB = BigInt(cmd >>> 0);
  if (address > 0xFF) {
    const a = BigInt(reverseBits(address, 16) >>> 0);
    return (a << 16n) + cmdB;
  }
  const a = BigInt(reverseBits(address, 8) >>> 0);
  return (a << 24n) + ((a ^ 0xFFn) << 16n) + cmdB;
}
function decodeNec(data) {
  const d = Number(data & 0xFFFFFFFFn);
  const b3 = (d >>> 24) & 0xFF, b2 = (d >>> 16) & 0xFF, b1 = (d >>> 8) & 0xFF;
  if (b2 === (b3 ^ 0xFF)) return [reverseBits(b3, 8), reverseBits(b1, 8)];
  const address = reverseBits((d >>> 16) & 0xFFFF, 16);
  return [address, reverseBits(b1, 8)];
}
function reverseBits(v, n) {
  let x = v & ((n >= 32 ? 0xFFFFFFFF : (1 << n) - 1));
  let r = 0;
  for (let i = 0; i < n; i++) { r = (r << 1) | (x & 1); x >>>= 1; }
  return r >>> 0;
}

// ---- .ir serializer (port of write_ir) ----
export function writeIr(remote) {
  let s = '';
  s += 'Filetype: ' + (remote.filetype || SIGNALS_HEADER) + '\n';
  s += 'Version: ' + (remote.version || 1) + '\n';
  for (const b of remote.buttons) {
    s += '#\n';
    s += 'name: ' + b.name + '\n';
    if (b.capture.kind === 'code') {
      const [protocol, address, command] = codeToFile(b.capture);
      s += 'type: parsed\n';
      s += 'protocol: ' + protocol + '\n';
      s += 'address: ' + encodeLeU32Bytes(address) + '\n';
      s += 'command: ' + encodeLeU32Bytes(command) + '\n';
    } else {
      s += 'type: raw\n';
      s += 'frequency: ' + (b.capture.khz * 1000) + '\n';
      s += 'duty_cycle: 0.330000\n';
      s += 'data:';
      for (const t of b.capture.timings) s += ' ' + t;
      s += '\n';
    }
  }
  return s;
}
