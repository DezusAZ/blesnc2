// Verify the shared IR library: Flipper .ir parsing (strict + lenient), protocol
// packing against known real-world codes, and the one-frame size check.
import assert from 'node:assert';
import { parseIrText, writeIr, checkSendable, FRAME_JSON_BUDGET, describeCapture, trimRepeats, fitForNano } from '../app/js/ir_lib.js';

let pass = 0, fail = 0;
const test = (n, fn) => { try { fn(); console.log(`  ok   ${n}`); pass++; } catch (e) { console.log(`  FAIL ${n}\n       ${e.message}`); fail++; } };

const btn = (name, body) => `#\nname: ${name}\n${body}\n`;
const nec = (a, c, p = 'NEC') => `type: parsed\nprotocol: ${p}\naddress: ${a}\ncommand: ${c}`;
const raw = (t, f = 38000) => `type: raw\nfrequency: ${f}\nduty_cycle: 0.330000\ndata: ${t.join(' ')}`;
const file = (...b) => 'Filetype: IR signals file\nVersion: 1\n' + b.join('');

test('NEC 04/08 packs to the well-known LG TV power code 0x20DF10EF', () => {
  const r = parseIrText(file(btn('Power', nec('04 00 00 00', '08 00 00 00'))));
  assert.deepStrictEqual(r.buttons[0].capture, { kind: 'code', protocol: 'nec', data: '20DF10EF', bits: 32 });
});
test('NECext keeps a 16-bit address (no inverted-address byte)', () => {
  const c = parseIrText(file(btn('P', nec('00 7F 00 00', '15 00 00 00', 'NECext')))).buttons[0].capture;
  assert.strictEqual(c.protocol, 'nec'); assert.strictEqual(c.bits, 32);
  assert.strictEqual(c.data, 'FEA857'); // reverse16(0x7F00)=0x00FE, cmd 0x15 → A8 57
});
test('Samsung32 / SIRC / RC5 map to device protocols', () => {
  const r = parseIrText(file(
    btn('s', nec('07 00 00 00', '02 00 00 00', 'Samsung32')),
    btn('y', nec('01 00 00 00', '15 00 00 00', 'SIRC')),
    btn('r', nec('00 00 00 00', '0C 00 00 00', 'RC5'))));
  assert.deepStrictEqual(r.buttons.map((b) => [b.capture.protocol, b.capture.bits]), [['samsung', 32], ['sony', 12], ['rc5', 12]]);
});
test('Samsung32 07/02 packs to the canonical Samsung TV power code 0xE0E040BF', () => {
  const c = parseIrText(file(btn('Power', nec('07 00 00 00', '02 00 00 00', 'Samsung32')))).buttons[0].capture;
  assert.deepStrictEqual(c, { kind: 'code', protocol: 'samsung', data: 'E0E040BF', bits: 32 });
});
test('SIRC 01/15 packs to the canonical Sony TV power code 0xA90 (12-bit)', () => {
  const c = parseIrText(file(btn('Power', nec('01 00 00 00', '15 00 00 00', 'SIRC')))).buttons[0].capture;
  assert.deepStrictEqual(c, { kind: 'code', protocol: 'sony', data: 'A90', bits: 12 });
});
test('Samsung32 / SIRC15 / SIRC20 round-trip through writeIr', () => {
  const src = file(btn('s', nec('07 00 00 00', '02 00 00 00', 'Samsung32')),
    btn('y15', nec('1A 00 00 00', '2F 00 00 00', 'SIRC15')), btn('y20', nec('3A 05 00 00', '15 00 00 00', 'SIRC20')));
  const text = writeIr({ buttons: parseIrText(src).buttons });
  assert.match(text, /protocol: Samsung32\naddress: 07 00 00 00\ncommand: 02 00 00 00/);
  assert.match(text, /protocol: SIRC15\naddress: 1A 00 00 00\ncommand: 2F 00 00 00/);
  assert.match(text, /protocol: SIRC20\naddress: 3A 05 00 00\ncommand: 15 00 00 00/);
});
test('strict mode throws on an unsupported protocol (RCA)', () => {
  assert.throws(() => parseIrText(file(btn('a', nec('0F 00 00 00', '54 00 00 00', 'RCA')))), /unsupported IR protocol 'RCA'/);
});
test('lenient mode isolates a bad button and keeps the rest', () => {
  const r = parseIrText(file(
    btn('Good', nec('04 00 00 00', '08 00 00 00')),
    btn('Rca', nec('0F 00 00 00', '54 00 00 00', 'RCA')),
    btn('BadHex', nec('ZZ', '08 00 00 00')),
    btn('NoType', 'protocol: NEC'),
    btn('AlsoGood', raw([9000, 4500, 560, 560]))), { lenient: true });
  assert.deepStrictEqual(r.buttons.map((b) => [b.name, !!b.capture, !!b.error]),
    [['Good', true, false], ['Rca', false, true], ['BadHex', false, true], ['NoType', false, true], ['AlsoGood', true, false]]);
});
test('lenient mode tolerates junk lines and empty files', () => {
  assert.deepStrictEqual(parseIrText('garbage line\n\n', { lenient: true }).buttons, []);
  const r = parseIrText('Filetype: IR signals file\nnot a key value\n' + btn('P', nec('04 00 00 00', '08 00 00 00')), { lenient: true });
  assert.strictEqual(r.buttons.length, 1);
});
test('a new "name:" without a # separator still starts a new button', () => {
  const r = parseIrText('Filetype: IR signals file\nVersion: 1\nname: A\n' + nec('04 00 00 00', '08 00 00 00') + '\nname: B\n' + nec('04 00 00 00', '02 00 00 00') + '\n');
  assert.deepStrictEqual(r.buttons.map((b) => b.name), ['A', 'B']);
});
test('strict raw keeps the legacy 512-timing cap; lenient keeps the signal whole', () => {
  const long = Array.from({ length: 600 }, () => 500);
  assert.strictEqual(parseIrText(file(btn('L', raw(long)))).buttons[0].capture.timings.length, 512);
  assert.strictEqual(parseIrText(file(btn('L', raw(long))), { lenient: true }).buttons[0].capture.timings.length, 600);
});
test('an over-long SPACE (inter-frame gap) is clamped to u16; an over-long MARK is rejected', () => {
  const c = parseIrText(file(btn('G', raw([9000, 4500, 560, 96841, 9000, 2250])))).buttons[0].capture;
  assert.deepStrictEqual(c.timings, [9000, 4500, 560, 65535, 9000, 2250]);
  assert.throws(() => parseIrText(file(btn('M', raw([70000, 4500])))), /mark 70000 exceeds u16/);
  assert.match(parseIrText(file(btn('M', raw([70000, 4500]))), { lenient: true }).buttons[0].error, /mark/);
});
test('frequency becomes kHz for raw buttons', () => {
  assert.strictEqual(parseIrText(file(btn('R', raw([100, 200], 36000)))).buttons[0].capture.khz, 36);
});

test('checkSendable: codes and typical raw signals fit one frame', () => {
  assert.ok(checkSendable({ kind: 'code', protocol: 'nec', data: '20DF10EF', bits: 32 }).ok);
  const necRaw = [9000, 4500, ...Array.from({ length: 64 }, (_, i) => (i % 2 ? 1690 : 560)), 560];
  assert.ok(checkSendable({ kind: 'raw', khz: 38, timings: necRaw }).ok, 'a 67-edge NEC raw fits');
});
test('checkSendable: a long A/C-style raw is rejected with a reason', () => {
  const ac = Array.from({ length: 300 }, (_, i) => (i % 2 ? 1300 : 420));
  const r = checkSendable({ kind: 'raw', khz: 38, timings: ac });
  assert.ok(!r.ok); assert.match(r.reason, /too long/); assert.match(r.reason, /300 edges/);
});
test('checkSendable boundary is exact: budget bytes fits, budget+1 does not', () => {
  const mk = (n) => ({ kind: 'raw', khz: 38, timings: Array.from({ length: n }, () => 1) });
  // {"khz":38,"timings":[1,1,...]} = 21 + 2n bytes  (n ones, n-1 commas, closing "]}")
  const len = (n) => JSON.stringify({ khz: 38, timings: Array(n).fill(1) }).length;
  let n = 1; while (len(n + 1) <= FRAME_JSON_BUDGET) n++;
  assert.ok(checkSendable(mk(n)).ok, `n=${n} (${len(n)} B) fits`);
  assert.ok(!checkSendable(mk(n + 1)).ok, `n=${n + 1} (${len(n + 1)} B) does not`);
  assert.strictEqual(FRAME_JSON_BUDGET, 509);
});
// NEC-ish data frame: header + 32 bits + stop = 67 edges
const FRAME = [9000, 4500, ...Array.from({ length: 64 }, (_, i) => (i % 2 ? (i % 4 === 1 ? 1690 : 560) : 560)), 560];
const REP = [9000, 2250, 560];
const rawCap = (t) => ({ kind: 'raw', khz: 38, timings: t });
test('trimRepeats: full frame + NEC repeat codes → first frame only', () => {
  const t = [...FRAME, 40000]; for (let i = 0; i < 20; i++) t.push(...REP, 96000);
  t.pop();
  const r = trimRepeats(rawCap(t));
  assert.deepStrictEqual(r.timings, FRAME); assert.strictEqual(r.droppedRepeats, 20);
  const f = fitForNano(rawCap(t));
  assert.ok(!checkSendable(rawCap(t)).ok && f.ok && f.trimmed === 20 && f.cap.timings.length === 67);
});
test('trimRepeats: exact repeated frames → first frame', () => {
  const jittered = FRAME.map((x, i) => (i % 3 ? x + 40 : x));
  const r = trimRepeats(rawCap([...FRAME, 30000, ...jittered, 30000, ...FRAME]));
  assert.deepStrictEqual(r.timings, FRAME); assert.strictEqual(r.droppedRepeats, 2);
});
test('trimRepeats: a genuine two-part message is NOT trimmed', () => {
  const partB = FRAME.map((x, i) => (i > 1 && i % 4 === 1 ? 1690 : x)); // flip the 560-µs (0) bits to 1s
  assert.notDeepStrictEqual(partB, FRAME);
  assert.strictEqual(trimRepeats(rawCap([...FRAME, 30000, ...partB])), null);
  assert.strictEqual(trimRepeats(rawCap([...FRAME, 30000, ...partB, 30000, ...FRAME])), null);
});
test('trimRepeats: single frames, codes, and short leading pulses are left alone', () => {
  assert.strictEqual(trimRepeats(rawCap(FRAME)), null);
  assert.strictEqual(trimRepeats({ kind: 'code', protocol: 'nec', data: '1', bits: 32 }), null);
  assert.strictEqual(trimRepeats(rawCap([...REP, 30000, ...FRAME])), null, 'first frame too short to be the data');
});
test('fitForNano: already-fitting captures pass through untouched; hopeless ones explain', () => {
  const c = rawCap(FRAME); const f = fitForNano(c);
  assert.ok(f.ok && f.cap === c && f.trimmed === 0);
  const ac = rawCap(Array.from({ length: 300 }, (_, i) => (i % 2 ? 1300 : 420)));
  const g = fitForNano(ac); assert.ok(!g.ok); assert.match(g.reason, /too long/);
});
test('writeIr → parseIrText round-trips parsed codes', () => {
  const remote = { name: 'X', buttons: parseIrText(file(btn('Power', nec('04 00 00 00', '08 00 00 00')), btn('Vol', nec('00 7F 00 00', '15 00 00 00', 'NECext')))).buttons };
  const again = parseIrText(writeIr(remote)).buttons;
  assert.deepStrictEqual(again.map((b) => b.capture), remote.buttons.map((b) => b.capture));
});
test('describeCapture is human-readable', () => {
  assert.strictEqual(describeCapture({ kind: 'code', protocol: 'nec', data: '20DF10EF', bits: 32 }), 'nec 0x20DF10EF 32bit');
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
