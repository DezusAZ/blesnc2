// Byte-correctness tests for the JS protocol port, mirroring the Rust unit tests
// in core/src/{crc,frame,demux,response,transport}.rs. Run: node test/protocol.test.mjs
import assert from 'node:assert';
import {
  crc16, encodeCommand, encodeFrame, parseResponseHeader,
  PKT_COMMAND, PKT_RESPONSE, PKT_EVENT, CMD, ERR, RESP_JSON, RESP_MORE, EVT,
} from '../app/js/protocol.js';
import { Demuxer } from '../app/js/demux.js';
import { Transport, decode } from '../app/js/transport.js';

let pass = 0, fail = 0;
function test(name, fn) {
  try { fn(); console.log(`  ok   ${name}`); pass++; }
  catch (e) { console.log(`  FAIL ${name}\n       ${e.message}`); fail++; }
}
async function atest(name, fn) {
  try { await fn(); console.log(`  ok   ${name}`); pass++; }
  catch (e) { console.log(`  FAIL ${name}\n       ${e.message}`); fail++; }
}
const eqBytes = (a, b, m) => assert.deepStrictEqual(Array.from(a), Array.from(b), m);
const te = new TextEncoder();

console.log('crc16:');
test('ccitt-false check vector 0x29B1', () => assert.strictEqual(crc16(te.encode('123456789'), 0xffff), 0x29b1));
test('empty input returns init', () => assert.strictEqual(crc16(new Uint8Array(0), 0xffff), 0xffff));
test('single zero byte', () => assert.strictEqual(crc16(Uint8Array.from([0]), 0xffff), 0xe1f0));

console.log('frame encode:');
test('device-info no-args layout', () => {
  const f = encodeCommand(1, CMD.DEVICE_INFO, new Uint8Array(0));
  eqBytes(f.slice(0, 3), [0xb5, 0x5a, 0xc1], 'magic');
  assert.strictEqual(f[3], 0x01, 'version');
  assert.strictEqual(f[4], PKT_COMMAND, 'type');
  eqBytes(f.slice(5, 7), [0x01, 0x00], 'seq le');
  eqBytes(f.slice(7, 9), [0x02, 0x00], 'len le');
  eqBytes(f.slice(9, 11), [0x01, 0x00], 'opcode le');
  const crc = crc16(f.slice(3, 11), 0xffff);
  eqBytes(f.slice(11, 13), [crc & 0xff, (crc >> 8) & 0xff], 'crc le');
  assert.strictEqual(f.length, 13);
});
test('appends json args', () => {
  const f = encodeCommand(0x0102, 0x0401, te.encode('{"a":1}'));
  eqBytes(f.slice(5, 7), [0x02, 0x01], 'seq le');
  eqBytes(f.slice(7, 9), [0x09, 0x00], 'len le = 2 + 7');
  eqBytes(f.slice(9, 11), [0x01, 0x04], 'opcode le');
  eqBytes(f.slice(11, 18), Array.from(te.encode('{"a":1}')), 'json tail');
});

console.log('demux:');
function sampleFrame() {
  const payload = Uint8Array.from([0x01, 0x00, 0x00, 0x01, 0x6f, 0x6b]); // "ok"
  return { bytes: encodeFrame(PKT_RESPONSE, 7, payload), want: { typ: PKT_RESPONSE, seq: 7, payload } };
}
test('decodes a clean frame', () => {
  const { bytes, want } = sampleFrame();
  const evs = new Demuxer().feed(bytes);
  assert.strictEqual(evs.length, 1);
  assert.strictEqual(evs[0].type, 'frame');
  assert.strictEqual(evs[0].frame.typ, want.typ);
  assert.strictEqual(evs[0].frame.seq, 7);
  eqBytes(evs[0].frame.payload, want.payload);
});
test('flushes leading text then frame', () => {
  const { bytes } = sampleFrame();
  const input = new Uint8Array([...te.encode('booting...'), ...bytes]);
  const evs = new Demuxer().feed(input);
  assert.strictEqual(evs[0].type, 'log');
  eqBytes(evs[0].bytes, te.encode('booting...'));
  assert.strictEqual(evs[1].type, 'frame');
});
test('reassembles frame split across two feeds', () => {
  const { bytes } = sampleFrame();
  const d = new Demuxer();
  assert.strictEqual(d.feed(bytes.slice(0, 4)).length, 0, 'waits');
  const evs = d.feed(bytes.slice(4));
  assert.strictEqual(evs[0]?.type, 'frame');
});
test('keeps partial trailing magic for next feed', () => {
  const d = new Demuxer();
  const e1 = d.feed(Uint8Array.from([0x78, 0xb5])); // 'x' + first magic byte
  assert.strictEqual(e1.length, 1);
  assert.strictEqual(e1[0].type, 'log');
  eqBytes(e1[0].bytes, [0x78]);
  const { bytes } = sampleFrame();
  const e2 = d.feed(bytes.slice(1)); // supply rest; held 0xB5 completes magic
  assert.strictEqual(e2[0]?.type, 'frame');
});
test('resyncs past false magic with bad version', () => {
  const { bytes } = sampleFrame();
  const input = new Uint8Array([0xb5, 0x5a, 0xc1, 0x99, ...bytes]);
  const evs = new Demuxer().feed(input);
  assert.strictEqual(evs[0].type, 'log');
  eqBytes(evs[0].bytes, [0xb5, 0x5a, 0xc1, 0x99]);
  assert.strictEqual(evs[1].type, 'frame');
});
test('drops a crc-corrupted frame', () => {
  const { bytes } = sampleFrame();
  const b = bytes.slice();
  b[b.length - 3] ^= 0xff; // corrupt a payload byte
  const evs = new Demuxer().feed(b);
  assert.ok(!evs.some((e) => e.type === 'frame'), 'no frame surfaces');
});

console.log('response header:');
test('parses header and json tail', () => {
  const payload = new Uint8Array([...le16(CMD.WIFI_SCAN), ERR.OK, RESP_JSON | RESP_MORE, ...te.encode('{"count":2')]);
  const h = parseResponseHeader(payload);
  assert.strictEqual(h.cmd, CMD.WIFI_SCAN);
  assert.strictEqual(h.error, ERR.OK);
  eqBytes(h.data, te.encode('{"count":2'));
});
test('rejects truncated payload', () => assert.strictEqual(parseResponseHeader(Uint8Array.from([1, 0, 0])), null));

// ---- Transport (async) with a mock connection ----
function mockConn() {
  let cb = null;
  return {
    written: [],
    onData(fn) { cb = fn; },
    onClose() {},
    async write(bytes) { this.written.push(bytes); },
    inject(bytes) { cb(bytes); },
  };
}
function respFrame(seq, cmd, error, flags, body) {
  const payload = new Uint8Array([...le16(cmd), error, flags, ...(body || [])]);
  return encodeFrame(PKT_RESPONSE, seq, payload);
}
function evtFrame(seq, id, flags, body) {
  const payload = new Uint8Array([...le16(id), flags, ...(body || [])]);
  return encodeFrame(PKT_EVENT, seq, payload);
}
function le16(n) { return [n & 0xff, (n >> 8) & 0xff]; }

console.log('transport:');
await atest('single-frame json response + sends command', async () => {
  const c = mockConn();
  const t = new Transport(c);
  const p = t.transact(CMD.DEVICE_INFO, new Uint8Array(0));
  eqBytes(c.written[0], encodeCommand(0, CMD.DEVICE_INFO, new Uint8Array(0)), 'sent frame');
  c.inject(respFrame(0, CMD.DEVICE_INFO, ERR.OK, RESP_JSON, te.encode('{"a":1}')));
  const r = await p;
  assert.strictEqual(decode(r.body), '{"a":1}');
  assert.strictEqual(r.error, ERR.OK);
});
await atest('reassembles RESP_MORE chunks', async () => {
  const c = mockConn();
  const t = new Transport(c);
  const p = t.transact(CMD.WIFI_SCAN, new Uint8Array(0));
  c.inject(respFrame(0, CMD.WIFI_SCAN, ERR.OK, RESP_JSON | RESP_MORE, te.encode('{"count"')));
  c.inject(respFrame(0, CMD.WIFI_SCAN, ERR.OK, RESP_JSON, te.encode(':2}')));
  assert.strictEqual(decode((await p).body), '{"count":2}');
});
await atest('buffers interleaved event and still correlates', async () => {
  const c = mockConn();
  const t = new Transport(c);
  let gotEvt = null;
  t.on(EVT.SCAN_DONE, (b) => { gotEvt = decode(b); });
  const p = t.transact(CMD.WIFI_SCAN, new Uint8Array(0));
  c.inject(evtFrame(99, EVT.SCAN_DONE, RESP_JSON, te.encode('{"kind":"wifi"}')));
  c.inject(respFrame(0, CMD.WIFI_SCAN, ERR.OK, RESP_JSON, te.encode('{"count":0}')));
  assert.strictEqual(decode((await p).body), '{"count":0}');
  assert.strictEqual(gotEvt, '{"kind":"wifi"}');
});
await atest('surfaces device error code', async () => {
  const c = mockConn();
  const t = new Transport(c);
  const p = t.transact(CMD.WIFI_SCAN, new Uint8Array(0));
  c.inject(respFrame(0, CMD.WIFI_SCAN, ERR.BUSY, RESP_JSON, te.encode('{"error":"busy"}')));
  const r = await p;
  assert.strictEqual(r.error, ERR.BUSY);
});
await atest('seq increments across transactions', async () => {
  const c = mockConn();
  const t = new Transport(c);
  const p1 = t.transact(CMD.DEVICE_INFO, new Uint8Array(0));
  c.inject(respFrame(0, CMD.DEVICE_INFO, ERR.OK, RESP_JSON, te.encode('{}')));
  await p1;
  const p2 = t.transact(CMD.DEVICE_INFO, new Uint8Array(0));
  c.inject(respFrame(1, CMD.DEVICE_INFO, ERR.OK, RESP_JSON, te.encode('{}')));
  await p2;
  eqBytes(c.written[0], encodeCommand(0, CMD.DEVICE_INFO, new Uint8Array(0)));
  eqBytes(c.written[1], encodeCommand(1, CMD.DEVICE_INFO, new Uint8Array(0)));
});
await atest('waitForEvent resolves on matching id', async () => {
  const c = mockConn();
  const t = new Transport(c);
  const p = t.waitForEvent(EVT.BLE_DEVICE, 1000);
  c.inject(evtFrame(5, EVT.BLE_DEVICE, RESP_JSON, te.encode('{"address":"AA"}')));
  const { body } = await p;
  assert.strictEqual(decode(body), '{"address":"AA"}');
});
await atest('multi-frame event reassembly', async () => {
  const c = mockConn();
  const t = new Transport(c);
  const p = t.waitForEvent(EVT.WIFI_DEVICE, 1000);
  c.inject(evtFrame(1, EVT.WIFI_DEVICE, RESP_JSON | RESP_MORE, te.encode('{"bss')));
  c.inject(evtFrame(1, EVT.WIFI_DEVICE, RESP_JSON, te.encode('id":"x"}')));
  assert.strictEqual(decode((await p).body), '{"bssid":"x"}');
});

await atest('transactChunk resolves on first frame + exposes RESP_MORE', async () => {
  const c = mockConn();
  const t = new Transport(c);
  const p = t.transactChunk(CMD.FILES_READ_CHUNK, new Uint8Array(0));
  // header [off=0,total=3] + 3 payload bytes, RESP_MORE set
  const body = new Uint8Array([0, 0, 0, 0, 3, 0, 0, 0, 0x61, 0x62, 0x63]);
  c.inject(respFrame(0, CMD.FILES_READ_CHUNK, ERR.OK, RESP_JSON | RESP_MORE, body));
  const r = await p;
  assert.strictEqual(r.flags & RESP_MORE, RESP_MORE, 'more flag exposed, not reassembled');
  assert.strictEqual(r.body.length, 11);
});

console.log('device client (import + arg encoders):');
const dev = await import('../app/js/device.js');
test('wifiScanArgs emits only non-defaults', () => {
  assert.deepStrictEqual(dev.wifiScanArgs({ active: true, channel: 6 }), { active: true, channel: 6 });
  assert.deepStrictEqual(dev.wifiScanArgs({}), {});
});
test('bleScanArgs passive -> active:false', () => {
  assert.deepStrictEqual(dev.bleScanArgs({ passive: true, scanPhy: 2 }), { active: false, scan_phy: 2 });
});
test('gattConnectArgs requires address, omits defaults', () => {
  const j = dev.gattConnectArgs('AA:BB:CC:DD:EE:FF', { addrType: 1, passkey: 123456 });
  assert.strictEqual(j.address, 'AA:BB:CC:DD:EE:FF');
  assert.strictEqual(j.addr_type, 1);
  assert.strictEqual(j.passkey, 123456);
  assert.strictEqual(j.bond, undefined);
});
test('hex round-trips', () => {
  const b = Uint8Array.from([0x00, 0xff, 0x1a, 0xb2]);
  assert.strictEqual(dev.hexEncode(b), '00ff1ab2');
  assert.deepStrictEqual(Array.from(dev.hexDecode('00:ff 1a-b2')), Array.from(b));
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
