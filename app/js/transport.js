// Async request/response + event transport over a byte-stream connection.
// The browser analogue of core/src/transport.rs: a background reader feeds the
// demuxer; responses correlate by seq, events reassemble and fan out to waiters.

import { Demuxer } from './demux.js';
import {
  encodeCommand, parseResponseHeader, hasMore,
  PKT_RESPONSE, PKT_EVENT, PKT_ERROR, ERR, ERR_NAME,
} from './protocol.js';

const MAX_REASSEMBLY = 4 * 1024 * 1024;

export class DeviceError extends Error {
  constructor(code, message) {
    super(`device error ${code} (${ERR_NAME[code] || 'unknown'})${message ? ': ' + message : ''}`);
    this.name = 'DeviceError';
    this.code = code;
    this.deviceMessage = message;
  }
}

export class Transport {
  constructor(connection, { defaultTimeout = 12000, onLog = null } = {}) {
    this.conn = connection;
    this.demux = new Demuxer();
    this.seq = 0;
    this.defaultTimeout = defaultTimeout;
    this.onLog = onLog;
    this.pending = new Map();      // seq -> {resolve, reject, acc[], cmd, error, timer}
    this.eventWaiters = [];        // {ids:Set|null, resolve, timer}
    this.eventListeners = new Map(); // evtId -> Set<handler(body)>
    this.anyListeners = new Set(); // handler(id, body)
    this.logListeners = new Set(); // handler(bytes) — raw non-control bytes (e.g. the OLED pixel stream)
    this.partialEvent = null;      // {id, acc[]}
    this.closed = false;
    connection.onData((chunk) => this._feed(chunk));
    connection.onClose?.(() => this._fail(new Error('connection closed')));
  }

  _nextSeq() { const s = this.seq; this.seq = (this.seq + 1) & 0xffff; return s; }

  async _write(bytes) { await this.conn.write(bytes); }

  _feed(chunk) {
    let events;
    try { events = this.demux.feed(chunk); } catch (e) { return; }
    for (const ev of events) {
      if (ev.type === 'log') {
        this.onLog?.(ev.bytes);
        for (const h of this.logListeners) { try { h(ev.bytes); } catch {} }
        continue;
      }
      this._handleFrame(ev.frame);
    }
  }

  _handleFrame(f) {
    if ((f.typ === PKT_RESPONSE || f.typ === PKT_ERROR) && this.pending.has(f.seq)) {
      const p = this.pending.get(f.seq);
      const hdr = parseResponseHeader(f.payload);
      if (!hdr) { this._reject(f.seq, new Error('malformed response header')); return; }
      if (p.chunk) {
        // First correlated frame only; expose its flags (used by paged file reads
        // where RESP_MORE means "more of the file remains", not "more frames").
        clearTimeout(p.timer);
        this.pending.delete(f.seq);
        p.resolve({ cmd: hdr.cmd, error: hdr.error, flags: hdr.flags, body: hdr.data.slice() });
        return;
      }
      if (!p.haveHeader) { p.cmd = hdr.cmd; p.error = hdr.error; p.haveHeader = true; }
      p.acc.push(hdr.data);
      p.total += hdr.data.length;
      if (p.total > MAX_REASSEMBLY) { this._reject(f.seq, new Error('response too large')); return; }
      if (!hasMore(hdr.flags)) {
        clearTimeout(p.timer);
        this.pending.delete(f.seq);
        p.resolve({ cmd: p.cmd, error: p.error, body: concat(p.acc) });
      }
      return;
    }
    if (f.typ === PKT_EVENT) {
      if (f.payload.length < 3) return;
      const id = f.payload[0] | (f.payload[1] << 8);
      const flags = f.payload[2];
      const body = f.payload.subarray(3);
      if (!this.partialEvent) this.partialEvent = { id, acc: [] };
      this.partialEvent.acc.push(body);
      if (!hasMore(flags)) {
        const full = concat(this.partialEvent.acc);
        const evId = this.partialEvent.id;
        this.partialEvent = null;
        this._dispatchEvent(evId, full);
      }
      return;
    }
    // Unmatched response/error frame (stale seq) — ignore.
  }

  _dispatchEvent(id, body) {
    // one-shot waiters
    for (let i = this.eventWaiters.length - 1; i >= 0; i--) {
      const w = this.eventWaiters[i];
      if (w.ids === null || w.ids.has(id)) {
        this.eventWaiters.splice(i, 1);
        clearTimeout(w.timer);
        w.resolve({ id, body });
      }
    }
    // persistent listeners
    const set = this.eventListeners.get(id);
    if (set) for (const h of set) { try { h(body); } catch {} }
    for (const h of this.anyListeners) { try { h(id, body); } catch {} }
  }

  _reject(seq, err) {
    const p = this.pending.get(seq);
    if (p) { clearTimeout(p.timer); this.pending.delete(seq); p.reject(err); }
  }

  _fail(err) {
    this.closed = true;
    for (const [seq, p] of this.pending) { clearTimeout(p.timer); p.reject(err); }
    this.pending.clear();
    for (const w of this.eventWaiters) { clearTimeout(w.timer); w.reject(err); }
    this.eventWaiters = [];
  }

  /** Send a command (opcode + raw arg bytes); resolve the correlated response. */
  transact(opcode, args, timeout = this.defaultTimeout) {
    if (this.closed) return Promise.reject(new Error('transport closed'));
    const seq = this._nextSeq();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(seq);
        reject(new Error(`timeout waiting for response to opcode 0x${opcode.toString(16)}`));
      }, timeout);
      this.pending.set(seq, { resolve, reject, acc: [], total: 0, cmd: opcode, error: 0, haveHeader: false, timer });
      this._write(encodeCommand(seq, opcode, args)).catch((e) => { this._reject(seq, e); });
    });
  }

  /** Send a command; resolve on the FIRST correlated frame with its flags. */
  transactChunk(opcode, args, timeout = this.defaultTimeout) {
    if (this.closed) return Promise.reject(new Error('transport closed'));
    const seq = this._nextSeq();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(seq);
        reject(new Error(`timeout waiting for response to opcode 0x${opcode.toString(16)}`));
      }, timeout);
      this.pending.set(seq, { resolve, reject, chunk: true, acc: [], total: 0, timer });
      this._write(encodeCommand(seq, opcode, args)).catch((e) => { this._reject(seq, e); });
    });
  }

  /** transact + throw on device error; return the parsed JSON body (or {}). */
  async jsonCommand(opcode, args, timeout) {
    const r = await this.transact(opcode, args, timeout);
    if (r.error !== ERR.OK) throw new DeviceError(r.error, decode(r.body));
    if (!r.body.length) return {};
    return JSON.parse(decode(r.body));
  }

  /** transact + throw on device error; ignore body. */
  async commandOk(opcode, args, timeout) {
    const r = await this.transact(opcode, args, timeout);
    if (r.error !== ERR.OK) throw new DeviceError(r.error, decode(r.body));
  }

  /** Wait for the next event whose id is in `ids` (null = any). */
  waitForEvent(ids, timeout = this.defaultTimeout) {
    const set = ids == null ? null : (ids instanceof Set ? ids : new Set(Array.isArray(ids) ? ids : [ids]));
    return new Promise((resolve, reject) => {
      const w = { ids: set, resolve, reject, timer: null };
      if (timeout > 0) {
        w.timer = setTimeout(() => {
          const i = this.eventWaiters.indexOf(w);
          if (i >= 0) this.eventWaiters.splice(i, 1);
          reject(new TimeoutError('event wait timed out'));
        }, timeout);
      }
      this.eventWaiters.push(w);
    });
  }

  on(evtId, handler) {
    if (!this.eventListeners.has(evtId)) this.eventListeners.set(evtId, new Set());
    this.eventListeners.get(evtId).add(handler);
    return () => this.eventListeners.get(evtId)?.delete(handler);
  }
  onAny(handler) { this.anyListeners.add(handler); return () => this.anyListeners.delete(handler); }
  /** Subscribe to raw non-control bytes (debug text + the OLED pixel stream). */
  onLogBytes(handler) { this.logListeners.add(handler); return () => this.logListeners.delete(handler); }
}

export class TimeoutError extends Error {
  constructor(m) { super(m); this.name = 'TimeoutError'; }
}

const _td = new TextDecoder();
export function decode(bytes) { return _td.decode(bytes); }

function concat(chunks) {
  let n = 0;
  for (const c of chunks) n += c.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}
export { concat };
