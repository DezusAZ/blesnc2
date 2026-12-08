// Verify mesh scope encoding (local=0, fleet=1) and that device.meshExec sends
// a scopable command with the FLEET scope byte.
import assert from 'node:assert';
import { scopedArgs, localArgs, fleetArgs, SCOPE_LOCAL, SCOPE_FLEET, CMD } from '../app/js/protocol.js';
import { Device } from '../app/js/device.js';

let pass = 0, fail = 0;
const test = async (n, fn) => { try { await fn(); console.log(`  ok   ${n}`); pass++; } catch (e) { console.log(`  FAIL ${n}\n       ${e.message}`); fail++; } };

await test('scopedArgs: empty → just the scope byte', () => {
  assert.deepStrictEqual([...scopedArgs(SCOPE_FLEET, {})], [1]);
  assert.deepStrictEqual([...localArgs({})], [0]);
  assert.deepStrictEqual([...fleetArgs({})], [1]);
});

await test('scopedArgs: scope byte then JSON', () => {
  const a = fleetArgs({ x: 1 });
  assert.strictEqual(a[0], SCOPE_FLEET);
  assert.strictEqual(new TextDecoder().decode(a.subarray(1)), '{"x":1}');
  assert.strictEqual(localArgs({ x: 1 })[0], SCOPE_LOCAL);
});

async function scopeByteOf(opcode) {
  const writes = [];
  const conn = { onData() {}, onClose() {}, async write(b) { writes.push(b); } };
  const dev = new Device(conn, {});
  dev.meshExec(opcode, {}).catch(() => {}); // times out; we only inspect the write
  await new Promise((r) => setTimeout(r, 10));
  const w = writes[writes.length - 1];
  // MAGIC(3)+HDR(6) → payload[0..1]=opcode LE, payload[2]=scope byte
  return { opcode: w[9] | (w[10] << 8), scope: w[11] };
}

await test('meshExec(STOP) sends STOP with FLEET scope', async () => {
  const r = await scopeByteOf(CMD.STOP);
  assert.strictEqual(r.opcode, CMD.STOP);
  assert.strictEqual(r.scope, SCOPE_FLEET);
});

await test('meshExec(WIFI_SCAN) sends WIFI_SCAN with FLEET scope', async () => {
  const r = await scopeByteOf(CMD.WIFI_SCAN);
  assert.strictEqual(r.opcode, CMD.WIFI_SCAN);
  assert.strictEqual(r.scope, SCOPE_FLEET);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
