#!/usr/bin/env python3
"""
ishark-bridge — a tiny localhost WebSocket <-> USB-serial pipe for the
BLEShark Command Center.

Run this on the computer that has the BLEShark Nano plugged in, then in the web
app choose "Local Bridge". The app speaks the InfiShark framed protocol; this
bridge just shuttles raw bytes both ways. That means:
  * works in ANY browser (Firefox/Safari that lack Web Serial), and
  * works on machines where Web Serial is blocked by policy.

Zero dependencies on Linux/macOS (uses stdlib termios). On Windows, or if you
prefer, `pip install pyserial` and it will be used automatically.

Usage:
    python3 ishark-bridge.py                # auto-detect the Nano, ws://127.0.0.1:9010
    python3 ishark-bridge.py --port /dev/ttyACM0
    python3 ishark-bridge.py --ws-port 9010 --baud 921600

A browser page served over HTTPS may still connect here: ws://127.0.0.1 and
ws://localhost are exempt from mixed-content blocking (loopback is trusted).
"""
import argparse
import base64
import glob
import hashlib
import os
import selectors
import socket
import struct
import sys
import threading

BAUD_DEFAULT = 921600
WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

# ----------------------------- serial backends -----------------------------

class PySerialPort:
    def __init__(self, path, baud):
        import serial  # type: ignore
        self.ser = serial.Serial(path, baud, timeout=0)
        self.path = path
    def fileno(self):
        return self.ser.fileno()
    def read(self, n):
        return self.ser.read(n) or b""
    def write(self, data):
        self.ser.write(data)
    def close(self):
        try: self.ser.close()
        except Exception: pass


class TermiosPort:
    """Pure-stdlib raw serial for POSIX (Linux/macOS)."""
    def __init__(self, path, baud):
        import termios, fcntl
        self.termios = termios
        self.fd = os.open(path, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
        self.path = path
        attr = termios.tcgetattr(self.fd)
        iflag, oflag, cflag, lflag, ispeed, ospeed, cc = attr
        # raw mode
        iflag = 0
        oflag = 0
        lflag = 0
        cflag = (cflag | termios.CLOCAL | termios.CREAD) & ~termios.CSIZE
        cflag |= termios.CS8
        cflag &= ~(termios.PARENB | termios.CSTOPB | termios.CRTSCTS)
        speed = getattr(termios, "B%d" % baud, None)
        if speed is None:
            # Non-standard baud: best effort, fall back to B921600 constant if present.
            speed = getattr(termios, "B921600", termios.B115200)
        ispeed = ospeed = speed
        cc = list(cc)
        cc[termios.VMIN] = 0
        cc[termios.VTIME] = 0
        termios.tcsetattr(self.fd, termios.TCSANOW,
                          [iflag, oflag, cflag, lflag, ispeed, ospeed, cc])
        termios.tcflush(self.fd, termios.TCIOFLUSH)
    def fileno(self):
        return self.fd
    def read(self, n):
        try:
            return os.read(self.fd, n)
        except (BlockingIOError, InterruptedError):
            return b""
        except OSError:
            return b""
    def write(self, data):
        mv = memoryview(data)
        while mv:
            try:
                n = os.write(self.fd, mv)
                mv = mv[n:]
            except BlockingIOError:
                continue
    def close(self):
        try: os.close(self.fd)
        except Exception: pass


def open_serial(path, baud):
    try:
        return PySerialPort(path, baud)
    except ImportError:
        if os.name != "posix":
            sys.exit("pyserial is required on this OS: pip install pyserial")
        return TermiosPort(path, baud)


def autodetect():
    # Prefer stable by-id symlinks that name Espressif.
    for pat in ("/dev/serial/by-id/*",):
        for p in glob.glob(pat):
            low = p.lower()
            if "espressif" in low or "usb" in low:
                return os.path.realpath(p)
    cands = (glob.glob("/dev/tty.usbmodem*") + glob.glob("/dev/cu.usbmodem*")
             + sorted(glob.glob("/dev/ttyACM*")) + sorted(glob.glob("/dev/ttyUSB*")))
    return cands[0] if cands else None


# ----------------------------- minimal websocket -----------------------------

def ws_handshake(conn):
    data = b""
    while b"\r\n\r\n" not in data:
        chunk = conn.recv(4096)
        if not chunk:
            return False
        data += chunk
        if len(data) > 65536:
            return False
    key = None
    for line in data.split(b"\r\n"):
        if line.lower().startswith(b"sec-websocket-key:"):
            key = line.split(b":", 1)[1].strip()
    if not key:
        return False
    accept = base64.b64encode(hashlib.sha1(key + WS_GUID.encode()).digest())
    resp = (b"HTTP/1.1 101 Switching Protocols\r\n"
            b"Upgrade: websocket\r\nConnection: Upgrade\r\n"
            b"Sec-WebSocket-Accept: " + accept + b"\r\n\r\n")
    conn.sendall(resp)
    return True


def ws_encode(payload, opcode=0x2):
    """Server->client frame (unmasked). opcode 0x2 = binary, 0x8 = close."""
    header = bytes([0x80 | opcode])
    n = len(payload)
    if n < 126:
        header += bytes([n])
    elif n < 65536:
        header += bytes([126]) + struct.pack(">H", n)
    else:
        header += bytes([127]) + struct.pack(">Q", n)
    return header + payload


class WSReader:
    """Incremental parser for client->server frames (always masked)."""
    def __init__(self):
        self.buf = bytearray()
    def feed(self, data):
        self.buf += data
        out = []  # list of ('bin', bytes) or ('close', None)
        while True:
            if len(self.buf) < 2:
                break
            b0, b1 = self.buf[0], self.buf[1]
            opcode = b0 & 0x0F
            masked = b1 & 0x80
            ln = b1 & 0x7F
            off = 2
            if ln == 126:
                if len(self.buf) < 4: break
                ln = struct.unpack(">H", self.buf[2:4])[0]; off = 4
            elif ln == 127:
                if len(self.buf) < 10: break
                ln = struct.unpack(">Q", self.buf[2:10])[0]; off = 10
            need = off + (4 if masked else 0) + ln
            if len(self.buf) < need:
                break
            if masked:
                mask = self.buf[off:off + 4]; off += 4
            payload = bytearray(self.buf[off:off + ln])
            if masked:
                for i in range(ln):
                    payload[i] ^= mask[i & 3]
            del self.buf[:need]
            if opcode == 0x8:
                out.append(("close", None))
            elif opcode in (0x1, 0x2):
                out.append(("bin", bytes(payload)))
            # ignore ping/pong/continuation for this simple use
        return out


# ----------------------------- pump -----------------------------

def serve_client(conn, ser):
    conn.setblocking(True)
    reader = WSReader()
    stop = threading.Event()

    def ser_to_ws():
        sel = selectors.DefaultSelector()
        sel.register(ser.fileno(), selectors.EVENT_READ)
        try:
            while not stop.is_set():
                for _ in sel.select(0.2):
                    data = ser.read(4096)
                    if data:
                        conn.sendall(ws_encode(data))
        except OSError:
            pass
        finally:
            stop.set()

    t = threading.Thread(target=ser_to_ws, daemon=True)
    t.start()
    try:
        while not stop.is_set():
            chunk = conn.recv(8192)
            if not chunk:
                break
            for kind, payload in reader.feed(chunk):
                if kind == "close":
                    stop.set(); break
                elif kind == "bin":
                    ser.write(payload)
    except OSError:
        pass
    finally:
        stop.set()
        try: conn.sendall(ws_encode(b"", 0x8))
        except Exception: pass
        conn.close()


def main():
    ap = argparse.ArgumentParser(description="BLEShark Nano localhost serial bridge")
    ap.add_argument("--port", help="serial device (auto-detect if omitted)")
    ap.add_argument("--ws-port", type=int, default=9010)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--baud", type=int, default=BAUD_DEFAULT)
    args = ap.parse_args()

    path = args.port or autodetect()
    if not path:
        sys.exit("No serial device found. Plug in the Nano or pass --port.")

    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind((args.host, args.ws_port))
    srv.listen(1)
    print(f"ishark-bridge: serial {path} @ {args.baud}  <->  ws://{args.host}:{args.ws_port}")
    print("Waiting for the web app to connect…  (Ctrl-C to quit)")

    try:
        while True:
            conn, addr = srv.accept()
            print(f"client {addr[0]}:{addr[1]} connected")
            ser = None
            try:
                if not ws_handshake(conn):
                    conn.close(); continue
                ser = open_serial(path, args.baud)
                serve_client(conn, ser)
            except Exception as e:
                print(f"session error: {e}")
            finally:
                if ser: ser.close()
                print("client disconnected")
    except KeyboardInterrupt:
        print("\nbye")
    finally:
        srv.close()


if __name__ == "__main__":
    main()
