# BLEShark Nano — Full Device / Firmware / SDK Reference

> Compiled 2026-07-14 from the v1.1.0 changelog, the `infishark/infishark` GitHub
> repo (cloned to `./repo`), and docs.infishark.com. This is the ground truth for
> building a control tool.

## 1. What the device is

The **BLEShark Nano** is a pocket RF multitool built on an **ESP32-C3**. On-device
it has an OLED + buttons and menus for: BLE/AP spam, deauth, WPA handshake capture,
evil/captive portals, BLE HID, IR capture/replay, DuckyScript (Bad-BT), games,
**Shiver mesh** networking (LoRa/Long-Range PHY), OTA updates, settings.

- **MCU:** ESP32-C3 (no USB-OTG → shares the Espressif USB VID `0x303A`, no custom PID).
- **Host link:** USB-CDC **serial @ 921600 baud**. Identified by probing device-info
  (a bare ESP shares the VID but won't answer the probe).
- **Radios:** 2.4 GHz Wi-Fi (station/AP/promisc/raw-inject), BLE 5 (incl. extended
  advertising & coded PHY), IR TX/RX LED, sub-GHz mesh ("Shiver").
- **Storage:** SPIFFS flash file store (small; `.ir` remotes, ducky scripts, portals).

## 2. What v1.1.0 added — the headline

v1.1.0 turns the Nano from a fixed-function gadget into a **host-driven RF platform**:
a stable framed protocol over USB serial, plus an **open-source Rust SDK + CLI**
(`infishark`, GPL-3.0). The host becomes the compute; the Nano is the radio. Every
on-device menu feature is retained.

New host-controllable surface: device discovery/status, SPIFFS file management, and
**event streaming** (scans, 802.11 frames, GATT notifications, portal requests, IR
captures). Highlights:

- **Wi-Fi:** USB Wi-Fi adapter (Linux tun/SLIP tunnel), promiscuous monitor streaming
  **radiotap pcap to the host** (pipe to Wireshark), associated/on-BSS monitor,
  handshake + PMKID capture → per-AP `hs_*.pcap` + **hashcat mode 22000** output,
  host-driven deauth & raw 802.11 injection, scan with OUI enrichment, saved-network
  store, **captive portal with host-streamed multi-file HTML** + rich request metadata.
- **BLE:** GATT central (connect/enumerate/read/write/subscribe, pairing/bond/MITM/SC
  options), custom advertising, user-defined GATT server, **HID** (keyboard/mouse/
  gamepad/consumer/raw report maps) incl. host-driven text input + a **Linux HID bridge**
  that clones host input devices, BLE5 extended adv, on-demand stack w/ keepalive/reset.
- **IR:** receive w/ noise filtering, transmit (protocol codes / raw timings / TV-B-Gone),
  **Flipper-style `.ir` files**, import/export via transfer portal.
- **On-device UX:** RSSI "signal finder" locator (BLE + Wi-Fi), debounce, menu cleanup.

## 3. The `infishark` repo (cloned to `./repo`)

Rust workspace, GPL-3.0-only. `desc: "SDK and command-line tool for InfiShark devices."`

- **`core/`** — the `infishark` SDK crate: a typed `Device` client over a framed serial
  transport. Add via `cargo add infishark --git https://github.com/infishark/infishark`.
- **`cli/`** — the `infishark` binary built on the SDK.
- Install (end users): `curl -fsSL https://cdn.infishark.com/install.sh | sh`
  (Windows: `irm https://cdn.infishark.com/install.ps1 | iex`). Binary → `~/.local/bin`.
  Source builds on Linux need `libudev` + `pkg-config`.

### SDK `Device` API (core/src/client.rs) — the full control surface

- `Device::open(port, timeout_ms)` (port `None` = auto-detect), `transact(opcode,args)`,
  `next_event()` — the low-level escape hatches.
- **System:** `device_info()`, `system_status()`, `mesh_status()`.
- **Wi-Fi:** `wifi_scan(opts)`, `wifi_saved_list/add/delete`, `wifi_adapter_start` (+
  `into_port` for SLIP), `wifi_monitor_start[/_saved]` + `next_wifi_frame[_opt]`,
  `wifi_raw_tx(frame,channel)`, `wifi_portal_start(opts)` + `portal_resp_chunk/body`.
- **BLE:** `ble_scan/ble_list`, `ble_keepalive/ble_reset`, `ble_adv/ble_serve/ble_char_set`,
  `ble_hid_start/ble_hid_send` + `next_ble_event`, GATT central `gatt_connect/enum/read/
  write/subscribe/unsubscribe/disconnect` + `next_notification`.
- **IR:** `ir_tx/ir_raw_tx/ir_tx_capture`, `ir_tvbgone`, `ir_rx_start/next_ir/ir_rx`.
- **Files:** `file_list/file_read/file_write/file_delete`.
- `stop_current_task()`.

### CLI command tree (cli/src/main.rs)

```
infishark                 # interactive shell
  ports [--all]
  device info | status
  wifi
    scan [--active --dwell --channel --no-hidden --ssid --bssid]
    list
    saved list | add [--ssid --pass] | rm <index>
    adapter [index|--ssid --pass] [--randomize-mac --hostname --ifname --mtu
            --mss --route-all --no-oled]        # Linux, root: tun+SLIP
    monitor [--channel --ssid/--index --filter <all|eapol|deauth|probe-req|
            beacons|no-beacons> + rich raw filters] # radiotap pcap → stdout/Wireshark
    deauth [--ssid/--bssid --station ...]
    handshake [--ssid/--bssid --station --... ]  # PMKID+4-way → hs_*.pcap / hc22000
    portal [--dir <multi-file site> --ssid ...]  # host-streamed captive portal
  ble
    scan | list | show <n>
    gatt connect|enum|read|write|subscribe|unsubscribe|disconnect
    adv <spec> | serve <spec> | stream | set    # custom advertiser / GATT server
    hid start|send|type|bridge                   # presets: keyboard/mouse/gamepad/consumer/combo
    stop | keepalive on|off | reset
  ir  tvbgone | tx <proto|file> [arg] | raw --khz --timings | rx [--once -v --out] |
      push <file> --slot | show <n>
  files ls | pull | push | rm
  manage ...        # OUI / company DB
  update
```
Every command takes `--json` for machine-readable output.

## 4. Wire protocol (for a browser/JS reimplementation)

Fully documented in `core/src/{protocol,frame,transport,demux,response}.rs`.

- **Framing:** `MAGIC = B5 5A C1`, then covered bytes `[VERSION=0x01, type, seq_le(2),
  len_le(2), payload...]`, then **CRC16-CCITT (init 0xFFFF), little-endian**, over
  everything after the magic.
- **Packet types:** `0x10` COMMAND, `0x11` RESPONSE, `0x12` EVENT, `0x7F` ERROR.
- **Command payload:** `opcode_le(2)` + raw JSON arg bytes (empty if none). Scopable
  commands (scans, portal, IR, stop) prefix args with a 1-byte scope (`0` local).
- **Response payload:** header `[cmd_le(2), error(1), flags(1)]` + body. `flags`:
  `RESP_JSON=1, RESP_MORE=2` (multi-frame reassembly), `RESP_BINARY=4`.
- **Event payload:** `[id_le(2), flags(1), body...]`, `RESP_MORE` to reassemble.
- **Serial:** 921600 baud, VID `0x303A`. MAX_PAYLOAD 512; writes chunk at 384 B.
- **Opcode groups:** `0x00` system, `0x01` wifi, `0x02` ble, `0x03` ir, `0x04` mesh,
  `0x05` files, `0x7F` control. (Full opcode + event id table in `protocol.rs`.)
- **Errors:** ok/bad-frame/unsupported-version/forbidden/unknown-cmd/busy/internal/
  bad-args/not-found.

## 5. Browser portability (Web Serial) — feasibility per feature

The Nano is a USB-CDC serial device with a documented binary protocol → the whole
transport + command layer can be reimplemented in JS and driven from Chrome/Edge via
the **Web Serial API** (needs an HTTPS *secure context*). This is what lets a page
served from the host control a device plugged into the client machine viewing it.

**Works fully in-browser (Web Serial):** device info/status, Wi-Fi scan, saved
networks, deauth, raw 802.11 TX, **promiscuous monitor** (receive radiotap frames →
build a `.pcap` the user downloads), **handshake/PMKID capture** (→ hc22000 text
download), **captive portal** with host-streamed HTML (the browser is the host),
all **BLE** (scan/GATT central/advertise/GATT server/HID peripheral/text input),
all **IR** (rx/tx/tvbgone/raw/`.ir`), **SPIFFS files** (ls/pull/push/rm), mesh status.

**Needs OS-level access → NOT pure-browser (would need an optional local companion):**
- `wifi adapter` — creates a tun interface + SLIP routing (root networking).
- Live pipe to a running Wireshark process (in-browser we *save* a pcap instead).
- Handshake **cracking** (hashcat) — heavy local compute.
- `hid bridge` — cloning host keyboard/mouse input devices.

So a browser-native app covers ~90% of the capability surface with zero install;
the OS-integration few can be added later via an optional bridge (localhost WebSocket
↔ the native `infishark` CLI/SDK).

## 6. Local toolchain status on your server

- **No `cargo`/`rustc`** installed, no `libudev`/`pkg-config`. Building the native Rust
  CLI here would require installing Rust (per the TOOLS.md pattern). Low priority: the
  device is plugged into the *client machine*, not the host, so the native CLI can't reach
  hardware from here anyway. The cloned `./repo` is the porting reference.
- `pio`/`esptool` are available device-wide (firmware is closed-source though).

## Sources
- Changelog: https://infishark.com/blogs/firmware-releases/v1-1-0-changelog
- Repo: https://github.com/infishark/infishark (cloned to `./repo`)
- Docs: https://docs.infishark.com/docs
