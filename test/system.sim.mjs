// Verify the Wi-Fi adapter protocol flow (command_ok → wait EVT_ADAPTER_UP →
// return the up-event) and that the experimental commands are wired to the right
// opcodes. No hardware.
import assert from 'node:assert';
import { encodeFrame, PKT_RESPONSE, PKT_EVENT, CMD, EVT, RESP_JSON } from '../app/js/protocol.js';
import { Device } from '../app/js/device.js';

const te = new TextEncoder();
function fakeConn() {
  let onData = null; const writes = [];
  return {
    onData(fn) { onData = fn; }, onClose() {}, async write(b) { writes.push(b); },
    push(b) { onData?.(b); },
    last() { return writes[writes.length - 1]; },
    lastSeq() { const w = writes[writes.length - 1]; return w[5] | (w[6] << 8); },
    lastOpcode() { const w = writes[writes.length - 1]; return w[9] | (w[10] << 8); }, // MAGIC(3)+HDR(6) → payload[0..1] = opcode LE
  };
}
function response(seq, cmd, error, bodyStr) {
  const body = te.encode(bodyStr || '');
  const p = new Uint8Array(4 + body.length);
  p[0] = cmd & 0xff; p[1] = (cmd >> 8) & 0xff; p[2] = error; p[3] = RESP_JSON; p.set(body, 4);
  return encodeFrame(PKT_RESPONSE, seq, p);
}
function event(id, bodyStr) {
  const body = te.encode(bodyStr || '');
  const p = new Uint8Array(3 + body.length);
  p[0] = id & 0xff; p[1] = (id >> 8) & 0xff; p[2] = 0; p.set(body, 3);
  return encodeFrame(PKT_EVENT, 0, p);
}

let pass = 0, fail = 0;
const test = async (n, fn) => { try { await fn(); console.log(`  ok   ${n}`); pass++; } catch (e) { console.log(`  FAIL ${n}\n       ${e.message}`); fail++; } };

await test('wifiAdapterStart sends WIFI_ADAPTER then resolves on EVT_ADAPTER_UP', async () => {
  const conn = fakeConn();
  const dev = new Device(conn, {});
  const p = dev.wifiAdapterStart({ ssid: 'HomeNet', pass: 'secret' }, { randomizeMac: true, hostname: 'nano' });
  await new Promise((r) => setTimeout(r, 10));
  // command opcode should be WIFI_ADAPTER; note the 1-byte local scope precedes JSON,
  // so opcode is payload[0..1] = 0x0122.
  assert.strictEqual(conn.lastOpcode(), CMD.WIFI_ADAPTER, 'opcode is WIFI_ADAPTER');
  const seq = conn.lastSeq();
  conn.push(response(seq, CMD.WIFI_ADAPTER, 0, '{}'));       // ack
  await new Promise((r) => setTimeout(r, 10));               // let waitForEvent register
  conn.push(event(EVT.ADAPTER_UP, JSON.stringify({ up: true, ip: '192.168.1.77', mac: 'aa:bb:cc:dd:ee:ff' })));
  const v = await p;
  assert.strictEqual(v.up, true);
  assert.strictEqual(v.ip, '192.168.1.77');
});

await test('wifiAdapterStart rejects when adapter reports up:false', async () => {
  const conn = fakeConn();
  const dev = new Device(conn, {});
  const p = dev.wifiAdapterStart({ index: 0 });
  await new Promise((r) => setTimeout(r, 10));
  const seq = conn.lastSeq();
  conn.push(response(seq, CMD.WIFI_ADAPTER, 0, '{}'));
  await new Promise((r) => setTimeout(r, 10));
  conn.push(event(EVT.ADAPTER_UP, JSON.stringify({ up: false })));
  await assert.rejects(p, /associate/);
});

await test('experimental opcodes map correctly', async () => {
  const conn = fakeConn();
  const dev = new Device(conn, {});
  dev.meshNodes().catch(() => {}); await new Promise((r) => setTimeout(r, 5));
  assert.strictEqual(conn.lastOpcode(), CMD.MESH_NODES);
  dev.settingsGet().catch(() => {}); await new Promise((r) => setTimeout(r, 5));
  assert.strictEqual(conn.lastOpcode(), CMD.SETTINGS_GET);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
