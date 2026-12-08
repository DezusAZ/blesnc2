// Verify the exact IR TX wire format against the Rust SDK (core/src/client.rs):
//   IR_TX     {"protocol": <numeric IRremoteESP8266 id>, "data": "<HEX>", "bits": n, "repeats": n}
//   IR_RAW_TX {"khz": n, "timings": [...]}
// Regression: the browser sent the protocol NAME ("nec"), which the Nano rejects with
// "device error 7 (bad args): unsupported action" — raw buttons worked, codes didn't.
import assert from 'node:assert';
import { encodeFrame, PKT_RESPONSE, CMD, RESP_JSON } from '../app/js/protocol.js';
import { Device } from '../app/js/device.js';
import { txParams, checkSendable } from '../app/js/ir_lib.js';

const te = new TextEncoder(), td = new TextDecoder();
function fakeConn() {
  let onData = null; const writes = [];
  return {
    onData(fn) { onData = fn; }, onClose() {}, async write(b) { writes.push(b); },
    push(b) { onData?.(b); }, writes,
    lastSeq() { const w = writes.at(-1); return w[5] | (w[6] << 8); },
    lastOpcode() { const w = writes.at(-1); return w[9] | (w[10] << 8); },
    // MAGIC(3) + HDR(6) + [opcode u16][scope u8] + JSON + CRC(2)
    lastJson() { const w = writes.at(-1); return { scope: w[11], json: JSON.parse(td.decode(w.slice(12, w.length - 2))), payloadLen: w[7] | (w[8] << 8) }; },
  };
}
function ok(seq, cmd) { const p = new Uint8Array(4); p[0] = cmd & 0xff; p[1] = cmd >> 8; p[2] = 0; p[3] = RESP_JSON; return encodeFrame(PKT_RESPONSE, seq, p); }
async function send(fn) {
  const conn = fakeConn(); const dev = new Device(conn, {});
  const p = fn(dev); await new Promise((r) => setTimeout(r, 5));
  const out = { op: conn.lastOpcode(), ...conn.lastJson() };
  conn.push(ok(conn.lastSeq(), out.op)); await p;
  return out;
}

let pass = 0, fail = 0;
const test = async (n, fn) => { try { await fn(); console.log(`  ok   ${n}`); pass++; } catch (e) { console.log(`  FAIL ${n}\n       ${e.message}`); fail++; } };

await test('irTx sends the NUMERIC protocol id like the SDK (nec → 3)', async () => {
  const w = await send((d) => d.irTx({ protocol: 'nec', data: '20DF10EF', bits: 32 }, 0));
  assert.strictEqual(w.op, CMD.IR_TX);
  assert.strictEqual(w.scope, 0, 'local scope byte');
  assert.deepStrictEqual(w.json, { protocol: 3, data: '20DF10EF', bits: 32, repeats: 0 });
});
await test('every table protocol maps to its id (sony 4, samsung 7, rc5 1, rc6 2, panasonic 5)', async () => {
  for (const [name, id] of [['sony', 4], ['samsung', 7], ['rc5', 1], ['rc6', 2], ['panasonic', 5], ['pioneer', 50]]) {
    const w = await send((d) => d.irTx({ protocol: name, data: 'A90', bits: 12 }, 2));
    assert.strictEqual(w.json.protocol, id, name); assert.strictEqual(w.json.repeats, 2);
  }
});
await test('data is normalised to uppercase hex without 0x (SDK uses {:X})', async () => {
  const w = await send((d) => d.irTx({ protocol: 'nec', data: '0x20df10ef', bits: 32 }));
  assert.strictEqual(w.json.data, '20DF10EF');
});
await test('a numeric protocol id passes through; unknown names fail BEFORE touching the device', async () => {
  const w = await send((d) => d.irTx({ protocol: 7, data: 'E0E040BF', bits: 32 }));
  assert.strictEqual(w.json.protocol, 7);
  const conn = fakeConn(); const dev = new Device(conn, {});
  await assert.rejects(() => dev.irTx({ protocol: 'rca', data: '1', bits: 12 }), /unknown IR protocol 'rca'/);
  assert.strictEqual(conn.writes.length, 0, 'nothing sent');
});
await test('irRawTx is unchanged: {khz, timings}', async () => {
  const w = await send((d) => d.irRawTx({ khz: 38, timings: [9000, 4500, 560] }));
  assert.strictEqual(w.op, CMD.IR_RAW_TX);
  assert.deepStrictEqual(w.json, { khz: 38, timings: [9000, 4500, 560] });
});
await test('the frame-size check measures exactly the bytes irTx sends', async () => {
  const cap = { kind: 'code', protocol: 'samsung', data: 'E0E040BF', bits: 32 };
  const w = await send((d) => d.irTx(cap, 0));
  assert.deepStrictEqual(txParams(cap), w.json);
  assert.strictEqual(checkSendable(cap).bytes, w.payloadLen - 3);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
