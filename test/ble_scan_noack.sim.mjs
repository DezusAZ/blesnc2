// Regression for the "detected but not displayed" bug: devices that streamed in
// must NOT be discarded when the scan command's ACK errors or never arrives.
// Reproduces the BLE-specific failure and asserts the devices survive.
import { encodeFrame, PKT_RESPONSE, PKT_ERROR, PKT_EVENT, CMD, EVT, RESP_JSON, ERR } from '../app/js/protocol.js';
import { Device } from '../app/js/device.js';

const te = new TextEncoder();

function fakeConn() {
  let onData = null;
  const writes = [];
  return {
    onData(fn) { onData = fn; }, onClose() {},
    async write(b) { writes.push(b); },
    push(b) { onData?.(b); },
    lastSeq() { const w = writes[writes.length - 1]; return w[5] | (w[6] << 8); },
  };
}
function event(id, bodyStr) {
  const body = te.encode(bodyStr || '');
  const p = new Uint8Array(3 + body.length);
  p[0] = id & 0xff; p[1] = (id >> 8) & 0xff; p[2] = 0; p.set(body, 3);
  return encodeFrame(PKT_EVENT, 0, p);
}
function errorFrame(seq, cmd, code) {
  const p = new Uint8Array(4);
  p[0] = cmd & 0xff; p[1] = (cmd >> 8) & 0xff; p[2] = code; p[3] = 0;
  return encodeFrame(PKT_ERROR, seq, p);
}

async function scenario(name, sendAck) {
  const conn = fakeConn();
  const dev = new Device(conn, {});
  const p = dev.bleScan({ durationMs: 300 });
  setTimeout(() => {
    const seq = conn.lastSeq();
    if (sendAck === 'error') conn.push(errorFrame(seq, CMD.BLE_SCAN, ERR.BUSY ?? 5));
    // if sendAck === 'none', we send NO response for the command at all.
    conn.push(event(EVT.BLE_DEVICE, JSON.stringify({ address: '00:1B:63:11:22:33', rssi: -50, name: 'A' })));
    conn.push(event(EVT.BLE_DEVICE, JSON.stringify({ address: 'AA:BB:CC:DD:EE:FF', rssi: -70, name: 'B' })));
    conn.push(event(EVT.SCAN_DONE, ''));
  }, 10);
  const found = await p;
  const ok = found.length === 2;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}: returned ${found.length} device(s)`);
  return ok;
}

let all = true;
all &= await scenario('command ACK errors (BUSY) but devices stream', 'error');
all &= await scenario('command ACK never arrives, devices stream', 'none');
console.log(all ? '\nPASS — devices survive a missing/errored scan ACK.' : '\nFAIL');
process.exit(all ? 0 : 1);
