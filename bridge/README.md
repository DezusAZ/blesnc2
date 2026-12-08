# ishark-bridge

A tiny **localhost WebSocket ⇄ USB-serial** pipe for the BLEShark Command Center.

Run it on the computer that has the BLEShark Nano plugged in, then pick **Local
Bridge** in the web app. The browser speaks the InfiShark framed protocol; the
bridge just shuttles raw bytes. Use it when:

- your browser has no **Web Serial** (Firefox, Safari), or
- Web Serial is blocked by policy, or
- you want the app on a non-Chrome device to still reach the hardware.

## Run

```sh
python3 ishark-bridge.py                 # auto-detect the Nano, ws://127.0.0.1:9010
python3 ishark-bridge.py --port /dev/ttyACM0
python3 ishark-bridge.py --ws-port 9010 --baud 921600
```

**Zero dependencies on Linux/macOS** (pure-stdlib termios serial). On Windows,
or if you prefer, `pip install pyserial` and it's used automatically.

An HTTPS-served app page can still connect here: `ws://127.0.0.1` / `ws://localhost`
are exempt from mixed-content blocking (loopback is treated as trustworthy).

## Serial permissions (Linux)

If you get a permission error opening `/dev/ttyACM0`, add yourself to the port's
group (usually `dialout` or `uucp`) and re-login:

```sh
sudo usermod -aG dialout "$USER"
```

## What it does / doesn't do

- **Does:** full raw byte passthrough → every in-browser feature works through it.
- **Doesn't (yet):** the OS-level power features that need root networking or heavy
  local compute — the USB Wi-Fi adapter (tun/SLIP), live-piping to a running
  Wireshark, and hashcat cracking. For those, use the native `infishark` CLI
  (https://github.com/infishark/infishark). A future bridge mode can invoke it.
