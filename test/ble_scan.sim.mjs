// Simulate a real BLE scan end-to-end through the actual app modules, to prove
// whether device.bleScan() returns devices given the exact wire traffic the
// firmware emits (BLE_DEVICE events + SCAN_DONE). No hardware / no DOM.
import { encodeFrame, PKT_RESPONSE, PKT_EVENT, CMD, EVT, RESP_JSON } from '../app/js/protocol.js';
import { Device } from '../app/js/device.js';

const te = new TextEncoder();

// Fake byte-stream connection: captures writes, lets the test push inbound bytes.
function fakeConn() {
  let onData = null, onClose = null;
  const writes = [];
  return {
    onData(fn) { onData = fn; },
    onClose(fn) { onClose = fn; },
    async write(bytes) { writes.push(bytes); },
    push(bytes) { onData?.(bytes); },
    writes,
    lastSeq() {
      // MAGIC(3) then covered: [0]=VERSION [1]=type [2]=seqLo [3]=seqHi …
      // → seqLo at byte 5, seqHi at byte 6.
      const w = writes[writes.length - 1];
      return w[5] | (w[6] << 8);
    },
  };
}

function response(seq, cmd, error, flags, bodyStr) {
  const body = te.encode(bodyStr || '');
  const payload = new Uint8Array(4 + body.length);
  payload[0] = cmd & 0xff; payload[1] = (cmd >> 8) & 0xff;
  payload[2] = error; payload[3] = flags;
  payload.set(body, 4);
  return encodeFrame(PKT_RESPONSE, seq, payload);
}

function event(id, flags, bodyStr) {
  const body = te.encode(bodyStr || '');
  const payload = new Uint8Array(3 + body.length);
  payload[0] = id & 0xff; payload[1] = (id >> 8) & 0xff; payload[2] = flags;
  payload.set(body, 3);
  return encodeFrame(PKT_EVENT, 0, payload);
}

const conn = fakeConn();
const dev = new Device(conn, { onLog: null });

// Kick off the scan; then feed the traffic the device would send back.
const scanP = dev.bleScan({ durationMs: 500 });

// Give the command a tick to be written, then reply.
setTimeout(() => {
  const seq = conn.lastSeq();
  // 1) ok response to BLE_SCAN
  conn.push(response(seq, CMD.BLE_SCAN, 0, RESP_JSON, '{}'));
  // 2) two BLE_DEVICE events (exact shape from the Rust BleDevice tests)
  conn.push(event(EVT.BLE_DEVICE, 0, JSON.stringify({ address: '00:1B:63:11:22:33', addr_type: 0, rssi: -52, name: 'Test-Watch', company_id: 76 })));
  conn.push(event(EVT.BLE_DEVICE, 0, JSON.stringify({ address: 'AA:BB:CC:DD:EE:FF', addr_type: 1, rssi: -80 })));
  // 3) scan done
  conn.push(event(EVT.SCAN_DONE, 0, ''));
}, 10);

const found = await scanP;
console.log('bleScan returned', found.length, 'device(s):');
for (const d of found) console.log('  ', JSON.stringify(d));

let ok = true;
if (found.length !== 2) { console.log('FAIL: expected 2 devices'); ok = false; }
if (!found.find((d) => d.address === '00:1B:63:11:22:33' && d.name === 'Test-Watch')) { console.log('FAIL: named device missing/wrong'); ok = false; }
console.log(ok ? '\nPASS — protocol path returns devices correctly.' : '\nFAIL — protocol path is dropping devices.');
process.exit(ok ? 0 : 1);
