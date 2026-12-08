// Streaming demuxer for device -> host bytes.
// Port of core/src/demux.rs. The USB-CDC stream carries framed control packets
// (magic B5 5A C1), a display/pixel stream, and bare debug text. This extracts
// validated control frames and emits everything else as log bytes.

import { MAGIC, VERSION, HDR_LEN, MAX_PAYLOAD, crc16 } from './protocol.js';

function findSubslice(hay, needle) {
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (hay[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

// How many trailing bytes match a prefix of magic (so a magic split across two
// feeds is not lost). 0 if the tail is not a magic prefix.
function tailKeepForMagic(buf) {
  const upper = Math.min(MAGIC.length - 1, buf.length);
  for (let k = upper; k >= 1; k--) {
    let ok = true;
    for (let j = 0; j < k; j++) {
      if (buf[buf.length - k + j] !== MAGIC[j]) { ok = false; break; }
    }
    if (ok) return k;
  }
  return 0;
}

export class Demuxer {
  constructor() {
    this.buf = new Uint8Array(0);
  }

  _concat(a, b) {
    const out = new Uint8Array(a.length + b.length);
    out.set(a, 0);
    out.set(b, a.length);
    return out;
  }

  /**
   * Feed received bytes. Returns an array of events:
   *   {type:'frame', frame:{typ, seq, payload}}  or  {type:'log', bytes}
   * Incomplete trailing data is retained for the next call.
   */
  feed(data) {
    this.buf = this._concat(this.buf, data instanceof Uint8Array ? data : Uint8Array.from(data));
    const events = [];
    const pushLog = (bytes) => {
      if (!bytes.length) return;
      const last = events[events.length - 1];
      if (last && last.type === 'log') last.bytes = this._concat(last.bytes, bytes);
      else events.push({ type: 'log', bytes });
    };

    for (;;) {
      const idx = findSubslice(this.buf, MAGIC);
      if (idx < 0) {
        const keep = tailKeepForMagic(this.buf);
        const flushLen = this.buf.length - keep;
        if (flushLen > 0) {
          pushLog(this.buf.subarray(0, flushLen).slice());
          this.buf = this.buf.subarray(flushLen).slice();
        }
        return events;
      }
      if (idx > 0) {
        pushLog(this.buf.subarray(0, idx).slice());
        this.buf = this.buf.subarray(idx).slice();
      }
      // buf now starts with MAGIC. Peek version cheaply.
      if (this.buf.length < MAGIC.length + 1) return events;
      if (this.buf[MAGIC.length] !== VERSION) {
        pushLog(this.buf.subarray(0, 1).slice());
        this.buf = this.buf.subarray(1).slice();
        continue;
      }
      const headerTotal = MAGIC.length + HDR_LEN;
      if (this.buf.length < headerTotal) return events;
      const typ = this.buf[MAGIC.length + 1];
      const seq = this.buf[MAGIC.length + 2] | (this.buf[MAGIC.length + 3] << 8);
      const plen = this.buf[MAGIC.length + 4] | (this.buf[MAGIC.length + 5] << 8);
      if (plen > MAX_PAYLOAD) {
        pushLog(this.buf.subarray(0, 1).slice());
        this.buf = this.buf.subarray(1).slice();
        continue;
      }
      const coveredEnd = headerTotal + plen;
      const total = coveredEnd + 2;
      if (this.buf.length < total) return events; // wait for the rest

      const crcCalc = crc16(this.buf.subarray(MAGIC.length, coveredEnd), 0xffff);
      const crcRx = this.buf[coveredEnd] | (this.buf[coveredEnd + 1] << 8);
      if (crcCalc !== crcRx) {
        pushLog(this.buf.subarray(0, 1).slice());
        this.buf = this.buf.subarray(1).slice();
        continue;
      }
      const payload = this.buf.subarray(headerTotal, coveredEnd).slice();
      this.buf = this.buf.subarray(total).slice();
      events.push({ type: 'frame', frame: { typ, seq, payload } });
    }
  }
}
