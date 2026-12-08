# BLESNc2

**BLESNc2** (BLEShark Nano command & control) — a zero-install, browser-based command center for the **InfiShark BLEShark Nano**. (Project directory stays `bleshark-nano`; BLESNc2 is the display/website name.)

Host the app once (on your server). Open it on **any** computer, plug the Nano
into **that** computer over USB, and drive the hardware straight from the browser
— the page speaks the device's binary protocol directly to the radio in your hand.

> Built on the v1.1.0 host protocol / SDK (https://github.com/infishark/infishark).
> See [`DEVICE_REFERENCE.md`](DEVICE_REFERENCE.md) for the full device/firmware/protocol writeup.

## How it works

The Nano is a USB-CDC serial device with a documented framed protocol (magic
`B5 5A C1`, CRC16-CCITT, JSON args). This app reimplements that protocol in
JavaScript and talks to the device two ways:

- **Web Serial** (Chrome / Edge) — direct USB from the browser. Nothing to
  install. Needs an HTTPS *secure context* (the Tailscale HTTPS URL provides it).
- **Local bridge** — run [`bridge/ishark-bridge.py`](bridge/README.md) on the
  computer with the device; the app connects over a localhost WebSocket. Works in
  **any** browser (Firefox/Safari) and where Web Serial is blocked.

The JS protocol layer is a **byte-for-byte port** of the Rust SDK, verified against
its own test vectors: `node test/protocol.test.mjs` (25 tests).

## Panels

| Panel | What it does |
|-------|--------------|
| **Dashboard** | Device identity, live health (uptime/heap/battery), Shiver mesh status, quick jumps. |
| **Wi-Fi** | Scanner (vendor-enriched), promiscuous monitor → downloadable `.pcap`, deauth, WPA handshake/PMKID capture → `.hc22000`, host-streamed captive-portal designer. |
| **Bluetooth LE** | Live scanner, full GATT explorer (read/write/subscribe with live notifications), custom advertiser + GATT-server builder. |
| **Infrared** | TV-B-Gone, IR receiver/learn, transmit by protocol or raw timings, Flipper `.ir` library (import/export). |
| **HID** | Emulate a BLE keyboard/mouse/gamepad/consumer; type text, fire chords/media keys, trackpad, DuckyScript runner. |
| **Files** | Browse the on-device SPIFFS store; pull / push / delete. |

> The Wi-Fi/deauth/handshake and HID-injection features are for **authorized
> security testing** of devices and networks you own or have permission to test.

## Architecture

```
app/
  index.html
  css/app.css            design system (dark "RF lab")
  js/
    protocol.js          wire constants, CRC16, frame encode, response parse
    demux.js             streaming demuxer (resync on magic, CRC-checked)
    transport.js         async request/response correlation + event fan-out
    connection.js        WebSerialConnection + BridgeConnection (one interface)
    device.js            high-level Device client — the API every panel uses
    ui.js                dependency-free component kit (cards/tables/toasts/…)
    icons.js             inline SVG icon set
    app.js               shell, connect gate, panel router, device console
    panels/*.js          dashboard, wifi, ble, ir, hid, files
bridge/ishark-bridge.py  localhost WebSocket <-> raw serial (pure stdlib)
test/protocol.test.mjs   protocol byte-correctness tests
serve.py                 stdlib static server (correct ES-module MIME)
```

No build step, no framework, no npm dependencies — plain ES modules.

## Run it

Serve the static app over HTTP (Web Serial needs an HTTPS *secure context*, so for
Web Serial put it behind TLS — a reverse proxy, or a tunnel such as Tailscale/Cloudflare):
```sh
python3 serve.py 8791        # then open http://127.0.0.1:8791/
```
`127.0.0.1` counts as a secure context, so Web Serial works locally with no TLS.

**On the computer with the device:** open that URL in Chrome/Edge and click
**Connect → Web Serial**, or run `python3 bridge/ishark-bridge.py` and choose
**Local Bridge**.

## License

This app is a derivative work built on the upstream **infishark** SDK
(https://github.com/infishark/infishark), which is GPL-3.0-only, so this project is
likewise **GPL-3.0**. See [`LICENSE`](LICENSE).
