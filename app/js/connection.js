// Byte-stream connections that a Transport rides on.
// Two backends, one interface: onData(cb), onClose(cb), write(bytes), close().
//   - WebSerialConnection : Chrome/Edge navigator.serial, direct USB to the
//     device plugged into THIS computer (zero install; needs an HTTPS secure context).
//   - BridgeConnection    : a WebSocket to a local companion (ishark-bridge) that
//     pipes raw serial bytes — works in any browser and unlocks OS-level features.

import { BAUD, ESPRESSIF_VID } from './protocol.js';

export const webSerialSupported = () =>
  typeof navigator !== 'undefined' && 'serial' in navigator;

export class WebSerialConnection {
  constructor(port) {
    this.port = port;
    this._dataCb = () => {};
    this._closeCb = () => {};
    this._reader = null;
    this._writer = null;
    this._open = false;
  }

  /** Prompt the user to pick a device (filtered to Espressif VID). */
  static async request() {
    if (!webSerialSupported()) throw new Error('Web Serial is not supported in this browser (use Chrome/Edge, or the bridge).');
    const port = await navigator.serial.requestPort({
      filters: [{ usbVendorId: ESPRESSIF_VID }],
    });
    return new WebSerialConnection(port);
  }

  /** Reuse a previously granted port without a prompt, if any. */
  static async firstGranted() {
    if (!webSerialSupported()) return null;
    const ports = await navigator.serial.getPorts();
    const match = ports.find((p) => {
      const info = p.getInfo?.() || {};
      return info.usbVendorId === ESPRESSIF_VID;
    }) || ports[0];
    return match ? new WebSerialConnection(match) : null;
  }

  async open() {
    await this.port.open({ baudRate: BAUD, bufferSize: 16384 });
    this._writer = this.port.writable.getWriter();
    this._open = true;
    this._readLoop();
    return this;
  }

  async _readLoop() {
    try {
      this._reader = this.port.readable.getReader();
      for (;;) {
        const { value, done } = await this._reader.read();
        if (done) break;
        if (value && value.length) this._dataCb(value);
      }
    } catch (e) {
      // read cancelled/aborted on close
    } finally {
      try { this._reader?.releaseLock(); } catch {}
      if (this._open) { this._open = false; this._closeCb(); }
    }
  }

  onData(cb) { this._dataCb = cb; }
  onClose(cb) { this._closeCb = cb; }
  get isOpen() { return this._open; }

  async write(bytes) {
    if (!this._writer) throw new Error('port not open');
    await this._writer.write(bytes);
  }

  async close() {
    this._open = false;
    try { await this._reader?.cancel(); } catch {}
    try { this._writer?.releaseLock(); } catch {}
    try { await this.port.close(); } catch {}
    this._closeCb();
  }

  label() {
    const i = this.port.getInfo?.() || {};
    return i.usbVendorId ? `USB ${hex4(i.usbVendorId)}:${hex4(i.usbProductId || 0)}` : 'USB serial';
  }
}

export class BridgeConnection {
  constructor(url) {
    this.url = url;
    this._dataCb = () => {};
    this._closeCb = () => {};
    this.ws = null;
    this._open = false;
  }

  async open() {
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url);
      ws.binaryType = 'arraybuffer';
      const to = setTimeout(() => { try { ws.close(); } catch {}; reject(new Error('bridge connect timeout')); }, 5000);
      ws.onopen = () => { clearTimeout(to); this.ws = ws; this._open = true; resolve(); };
      ws.onerror = () => { clearTimeout(to); reject(new Error(`cannot reach bridge at ${this.url}`)); };
      ws.onmessage = (ev) => {
        if (ev.data instanceof ArrayBuffer) this._dataCb(new Uint8Array(ev.data));
      };
      ws.onclose = () => { if (this._open) { this._open = false; this._closeCb(); } };
    });
    return this;
  }

  onData(cb) { this._dataCb = cb; }
  onClose(cb) { this._closeCb = cb; }
  get isOpen() { return this._open; }

  async write(bytes) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) throw new Error('bridge not open');
    this.ws.send(bytes);
  }

  async close() {
    this._open = false;
    try { this.ws?.close(); } catch {}
  }

  label() { return `bridge ${this.url}`; }
}

function hex4(n) { return n.toString(16).padStart(4, '0'); }
