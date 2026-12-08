// Verify the Find My / AirTag / DULT "play sound" orchestration: protocol
// selection from an enumerated GATT tree, and that playSound writes the correct
// control-point opcodes in the correct order for each protocol.
import assert from 'node:assert';
import { SOUND, DEFAULT_PRIORITY, chooseProtocol, playSound } from '../app/js/panels/findmy_sound.js';

let pass = 0, fail = 0;
const test = (n, fn) => Promise.resolve().then(fn).then(() => { console.log(`  ok   ${n}`); pass++; }, (e) => { console.log(`  FAIL ${n}\n       ${e.message}`); fail++; });

const svc = (uuid, chars) => ({ uuid, characteristics: chars.map((u) => (typeof u === 'string' ? { uuid: u, properties: ['write'] } : u)) });
const airtagTree = () => [svc(SOUND.AIRTAG.service, [SOUND.AIRTAG.char])];
const findmyTree = () => [svc('0000fd44-0000-1000-8000-00805f9b34fb', [{ uuid: SOUND.FINDMY.char, properties: ['write', 'notify'] }])];
const dultTree = () => [svc(SOUND.DULT.service, [{ uuid: SOUND.DULT.char, properties: ['write', 'indicate'] }])];
const hex = (arr) => Array.from(arr).map((b) => b.toString(16).padStart(2, '0')).join('');

// A fake Device that records every GATT call.
function mockDevice(tree, { writeThrows = false } = {}) {
  const calls = [];
  return {
    calls,
    async gattConnect(addr, opts) { calls.push(['connect', addr, opts]); },
    async gattEnum() { calls.push(['enum']); return tree; },
    async gattSubscribe(uuid, indicate) { calls.push(['subscribe', uuid.toLowerCase(), indicate]); },
    async gattWrite(uuid, data, withResp) { calls.push(['write', uuid.toLowerCase(), hex(data), withResp]); if (writeThrows) throw new Error('disconnected'); },
    async gattDisconnect() { calls.push(['disconnect']); },
  };
}

await test('chooseProtocol picks AirTag when its service+char present', () => {
  const pick = chooseProtocol(airtagTree());
  assert.strictEqual(pick.key, 'AIRTAG');
});

await test('chooseProtocol matches Find My by the fd44 substring in a full UUID', () => {
  const pick = chooseProtocol(findmyTree());
  assert.strictEqual(pick.key, 'FINDMY');
});

await test('chooseProtocol picks DULT by its 128-bit service UUID', () => {
  const pick = chooseProtocol(dultTree());
  assert.strictEqual(pick.key, 'DULT');
});

await test('chooseProtocol returns null when the service is there but the char is not', () => {
  assert.strictEqual(chooseProtocol([svc(SOUND.AIRTAG.service, ['0000dead-0000-1000-8000-00805f9b34fb'])]), null);
});

await test('chooseProtocol returns null for a device with no sound service', () => {
  assert.strictEqual(chooseProtocol([svc('0000180f-0000-1000-8000-00805f9b34fb', ['00002a19-0000-1000-8000-00805f9b34fb'])]), null);
});

await test('priority breaks ties: AirTag wins when both AirTag and DULT present', () => {
  const both = [...airtagTree(), ...dultTree()];
  assert.strictEqual(chooseProtocol(both, DEFAULT_PRIORITY).key, 'AIRTAG');
  assert.strictEqual(chooseProtocol(both, ['DULT', 'AIRTAG', 'FINDMY']).key, 'DULT');
});

await test('AirTag: writes 0xAF once, no subscribe, no stop, then disconnects', async () => {
  const dev = mockDevice(airtagTree());
  const res = await playSound(dev, 'aa:bb:cc:dd:ee:ff', { addrType: 1 });
  assert.strictEqual(res.protocol, 'AirTag');
  const writes = dev.calls.filter((c) => c[0] === 'write');
  assert.strictEqual(writes.length, 1, 'exactly one write');
  assert.strictEqual(writes[0][1], SOUND.AIRTAG.char);
  assert.strictEqual(writes[0][2], 'af', 'trigger byte is 0xAF');
  assert.ok(!dev.calls.some((c) => c[0] === 'subscribe'), 'no CCCD subscribe for AirTag');
  assert.ok(dev.calls.some((c) => c[0] === 'disconnect'), 'disconnects at the end');
});

await test('AirTag: a disconnect-on-write still counts as success', async () => {
  const dev = mockDevice(airtagTree(), { writeThrows: true });
  const res = await playSound(dev, 'aa:bb:cc:dd:ee:ff', {});
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.note, 'disconnect-after-write');
});

await test('AirTag connect is unauthenticated (no secure/bond) and honors addrType', async () => {
  const dev = mockDevice(airtagTree());
  await playSound(dev, 'aa:bb:cc:dd:ee:ff', { addrType: 1 });
  const [, , opts] = dev.calls.find((c) => c[0] === 'connect');
  assert.strictEqual(opts.addrType, 1);
  assert.ok(!opts.secure && !opts.bond, 'no pairing for a non-owner locate');
});

await test('Find My: subscribes, writes start 01 00 03 then stop 01 01 03', async () => {
  const dev = mockDevice(findmyTree());
  const res = await playSound(dev, 'aa:bb:cc:dd:ee:ff', { holdMs: 0 });
  assert.strictEqual(res.protocol, 'Find My');
  assert.ok(dev.calls.some((c) => c[0] === 'subscribe'), 'subscribed to notifications');
  const writes = dev.calls.filter((c) => c[0] === 'write').map((c) => c[2]);
  assert.deepStrictEqual(writes, ['010003', '010103'], 'start then stop opcodes');
});

await test('DULT: start 00 03 then stop 01 03, indicate chosen (indicate-only char)', async () => {
  const dev = mockDevice(dultTree());
  const res = await playSound(dev, 'aa:bb:cc:dd:ee:ff', { holdMs: 0 });
  assert.strictEqual(res.protocol, 'DULT');
  const sub = dev.calls.find((c) => c[0] === 'subscribe');
  assert.strictEqual(sub[2], true, 'indicate=true for an indicate-only characteristic');
  const writes = dev.calls.filter((c) => c[0] === 'write').map((c) => c[2]);
  assert.deepStrictEqual(writes, ['0003', '0103'], 'Sound_Start then Sound_Stop');
});

await test('no sound service → throws a helpful error and still disconnects', async () => {
  const dev = mockDevice([svc('0000180f-0000-1000-8000-00805f9b34fb', ['00002a19-0000-1000-8000-00805f9b34fb'])]);
  await assert.rejects(() => playSound(dev, 'aa:bb:cc:dd:ee:ff', {}), /no .*sound service/i);
  assert.ok(dev.calls.some((c) => c[0] === 'disconnect'), 'disconnects even on failure');
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
