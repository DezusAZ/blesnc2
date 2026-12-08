// Screen Mirror (EXPERIMENTAL) — live-mirror the Nano's OLED into the browser.
// Enables the device→host display stream (CMD_OLED_STREAM_SET), demuxes the
// AA:55:F0 pixel frames out of the raw serial bytes, and paints them to a canvas.
// The per-frame layout past the magic is undocumented, so this doubles as a
// reverse-engineering tool: it shows bytes/frames flowing and payload sizes, and
// exposes tuning knobs (dimensions / bit order / offset / invert) so we can lock
// in the real format from the live hardware.
import * as ui from '../ui.js';
import { ICON } from '../icons.js';
import { PixelDemuxer, fbToRGBA, hexPreview } from './screen_lib.js';

let ctx = null;
let S = null;

function freshState() {
  return {
    running: false,
    off: null,
    demux: new PixelDemuxer(),
    w: 128, h: 64, invert: false, offset: 'end', rowMode: false, scale: 4, scoped: false,
    streamError: null,
    bytes: 0, frames: 0, lastLen: 0, lastHex: '', bps: 0, fps: 0,
    _bytesWin: 0, _framesWin: 0, _winStart: 0,
    lastPayload: null,
    content: null, canvas: null, cctx: null, diagHost: null,
  };
}

export default {
  id: 'screen',
  title: 'Screen',
  icon: ICON.screen,
  subtitle: 'Mirror the device OLED into the browser (experimental).',

  async mount(root, c) {
    ctx = c;
    S = freshState();
    const content = ui.el('div');
    S.content = content;
    root.append(content);
    rebuild();
  },
  unmount() { stop(); S = null; ctx = null; },
};

function rebuild() { if (S) ui.clear(S.content).append(view()); }

function view() {
  const wrap = ui.el('div');

  const canvas = document.createElement('canvas');
  canvas.width = S.w; canvas.height = S.h;
  Object.assign(canvas.style, {
    width: (S.w * S.scale) + 'px', height: (S.h * S.scale) + 'px',
    imageRendering: 'pixelated', background: '#0b1118', borderRadius: '8px', border: '1px solid var(--edge)',
  });
  S.canvas = canvas;
  S.cctx = canvas.getContext ? canvas.getContext('2d') : null;
  repaint(); // restore last frame after a rebuild

  const startBtn = ui.button(S.running ? 'Stop mirror' : 'Start mirror', {
    variant: S.running ? 'danger' : 'primary',
    icon: S.running ? ICON.stop : ICON.play,
    onClick: () => (S.running ? stop() : start()),
  });

  const diagHost = ui.el('div#screen-diag', { style: { flex: '1', minWidth: '240px' } });
  S.diagHost = diagHost;

  wrap.append(
    ui.el('div.warn-note', { style: { marginBottom: '14px' } },
      'Experimental: this opcode isn\'t in the official SDK, so the firmware may not stream at all. If bytes flow but nothing renders, the frame layout differs — use the tuning below to dial it in and tell me the payload size.'),
    ui.card('Device screen', { icon: ICON.screen, sub: `${S.w}×${S.h} OLED`, actions: startBtn },
      ui.el('div', { style: { display: 'flex', gap: '20px', flexWrap: 'wrap', alignItems: 'flex-start' } },
        ui.el('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', alignItems: 'center' } },
          canvas, ui.el('div.muted', { style: { fontSize: '11px' } }, 'live OLED')),
        diagHost,
      ),
    ),
    ui.el('div', { style: { height: '16px' } }),
    tuningCard(),
  );
  drawDiag();
  return wrap;
}

function tuningCard() {
  const wIn = numInput(S.w, 8, 256, (v) => { S.w = v; resizeCanvas(); });
  const hIn = numInput(S.h, 8, 256, (v) => { S.h = v; resizeCanvas(); });
  const scaleIn = numInput(S.scale, 1, 10, (v) => { S.scale = v; resizeCanvas(); });
  const offSel = ui.select([
    { value: 'end', label: 'End (skip header)', selected: S.offset === 'end' },
    { value: 'start', label: 'Start', selected: S.offset === 'start' },
  ]);
  offSel.addEventListener('change', () => { S.offset = offSel.value; repaint(); });

  return ui.card('Tuning (reverse-engineer the format)', { icon: ICON.gear },
    ui.el('div.row', { style: { flexWrap: 'wrap', gap: '20px', alignItems: 'flex-end' } },
      field('Width', wIn), field('Height', hIn), field('Scale', scaleIn), field('Byte offset', offSel),
      ui.toggle('Invert', S.invert, (v) => { S.invert = v; repaint(); }),
      ui.toggle('Row-major (else SSD1306 pages)', S.rowMode, (v) => { S.rowMode = v; repaint(); }),
      ui.toggle('Scoped command (A/B if rejected)', S.scoped, (v) => { S.scoped = v; }),
    ),
  );
}

// Interpret a stream-command rejection so the user knows if it's a dead end.
function errAdvice(err) {
  const txt = `${err.name || ''} ${err.msg || ''}`;
  if (/DISPLAY_PIXELS/i.test(txt)) return 'The firmware RECOGNIZES this command — it just wasn\'t compiled with the DISPLAY_PIXELS build flag. The stock (OTA) firmware is closed-source and ships without it, so mirroring can\'t be turned on from the app; it needs a firmware built with DISPLAY_PIXELS (worth asking InfiShark for one). This panel is fully built and will mirror the screen the moment such firmware runs — you may just need to set the size in Tuning (the Nano\'s 0.66" OLED is likely 64×48 or 72×40, not 128×64).';
  if (err.code === 4) return 'This firmware does not implement the display-stream command (opcode 0x0004). Screen mirroring isn\'t available on this firmware version — nothing the app can change. Everything else in the WebUI still works.';
  if (err.code === 7) return 'The opcode exists but rejected the arguments (bad args). Toggle "Scoped command" in Tuning and press Start again — that flips how the request is framed.';
  if (err.code === 3) return 'The device refused it (forbidden) — it may need a specific mode. Try the "Scoped command" toggle and Start again.';
  if (/timeout/i.test(err.msg || '')) return 'No response (timeout) — the device may not implement it, or expects no acknowledgement. Try the "Scoped command" toggle and Start again.';
  return 'Unexpected rejection. Try the "Scoped command" toggle in Tuning and press Start again.';
}

function start() {
  if (!S || S.running) return;
  S.running = true;
  S.streamError = null;
  S.demux.reset();
  S.bytes = S.frames = 0; S._bytesWin = S._framesWin = 0; S._winStart = Date.now();
  S.off = ctx.device.onRawBytes((b) => onBytes(b));
  ctx.log('tx', `oled stream on (experimental${S.scoped ? ', scoped' : ''})`);
  ctx.device.oledStreamSet(true, { scoped: S.scoped }).catch((e) => {
    S.streamError = { code: e.code, name: e.deviceMessage || e.message, msg: e.message };
    ctx.log('err', `oled stream set: ${e.message}`);
    drawDiag();
  });
  rebuild();
}

function stop() {
  if (!S) return;
  const was = S.running;
  S.running = false;
  try { S.off?.(); } catch {}
  S.off = null;
  if (was) { try { ctx?.device?.oledStreamSet(false); } catch {} ctx?.log?.('tx', 'oled stream off'); rebuild(); }
}

function onBytes(bytes) {
  if (!S || !S.running) return;
  S.bytes += bytes.length; S._bytesWin += bytes.length;
  const frames = S.demux.feed(bytes);
  for (const f of frames) {
    S.frames++; S._framesWin++;
    S.lastLen = f.length;
    S.lastHex = hexPreview(f, 32);
    S.lastPayload = Uint8Array.from(f);
  }
  if (frames.length) { repaint(); drawDiag(); }
  const now = Date.now();
  if (now - S._winStart >= 500) {
    const dt = (now - S._winStart) / 1000;
    S.bps = Math.round(S._bytesWin / dt);
    S.fps = Math.round(S._framesWin / dt);
    S._bytesWin = S._framesWin = 0; S._winStart = now;
    drawDiag();
  }
}

function repaint() {
  if (!S?.cctx || !S.lastPayload) return;
  const rgba = fbToRGBA(S.lastPayload, { w: S.w, h: S.h, invert: S.invert, offset: S.offset, rowMode: S.rowMode });
  try { const img = S.cctx.createImageData(S.w, S.h); img.data.set(rgba); S.cctx.putImageData(img, 0, 0); } catch {}
}

function drawDiag() {
  const host = S?.diagHost;
  if (!host) return;
  const stat = (label, val) => ui.el('div', { style: { marginBottom: '8px' } },
    ui.el('div.muted', { style: { fontSize: '10.5px', textTransform: 'uppercase', letterSpacing: '.5px' } }, label),
    ui.el('div.mono', { style: { fontSize: '13px' } }, val));
  const exp = (S.w * S.h) >> 3;
  // Build via ui.el so null (conditional) entries are filtered out instead of
  // rendering as literal "null" text.
  const err = S.streamError;
  ui.clear(host).append(ui.el('div', {},
    err ? ui.el('div', { style: { marginBottom: '12px', padding: '10px 12px', borderRadius: '8px', background: 'rgba(255,90,90,.08)', border: '1px solid rgba(255,90,90,.35)' } },
      ui.el('div', { style: { fontWeight: '600', color: '#ff8a8a', fontSize: '13px', marginBottom: '4px' } }, `Command rejected — ${err.name}${err.code != null ? ` (code ${err.code})` : ''}`),
      ui.el('div.muted', { style: { fontSize: '12px', lineHeight: '1.5' } }, errAdvice(err)),
    ) : null,
    ui.el('div.grid.cols-2', { style: { gap: '6px 18px' } },
      stat('State', S.running ? 'streaming' : 'idle'),
      stat('Bytes/sec', String(S.bps)),
      stat('Frames', `${S.frames} (${S.fps}/s)`),
      stat('Last payload', S.lastLen ? `${S.lastLen} bytes` : '—'),
    ),
    S.running && S.bytes > 0 && S.frames === 0
      ? ui.el('div.warn-note', { style: { marginTop: '8px' } }, `Bytes flowing (${S.bytes}) but no AA:55:F0 frames parsed — the framing differs. Tell me what the console shows.`)
      : null,
    S.running && S.bytes === 0
      ? ui.el('p.muted', { style: { marginTop: '8px', fontSize: '12px' } }, 'Waiting for data… if this stays at 0, the firmware isn\'t streaming.')
      : null,
    S.lastHex ? ui.el('div', { style: { marginTop: '10px' } },
      ui.el('div.muted', { style: { fontSize: '10.5px', textTransform: 'uppercase', letterSpacing: '.5px', marginBottom: '4px' } }, 'Last frame head (hex)'),
      ui.el('div.mono', { style: { fontSize: '11px', wordBreak: 'break-all', color: 'var(--ink-2)' } }, S.lastHex)) : null,
    (S.lastLen && S.lastLen !== exp)
      ? ui.el('div.muted', { style: { fontSize: '11.5px', marginTop: '8px' } }, `${S.w}×${S.h} expects ${exp} bytes; payload is ${S.lastLen}. Adjust width/height until they match.`)
      : null,
  ));
}

function resizeCanvas() {
  if (!S?.canvas) return;
  S.canvas.width = S.w; S.canvas.height = S.h;
  S.canvas.style.width = (S.w * S.scale) + 'px';
  S.canvas.style.height = (S.h * S.scale) + 'px';
  repaint(); drawDiag();
}

function numInput(value, min, max, onChange) {
  const inp = ui.input({ type: 'number', value, min, max, style: { width: '90px' } });
  inp.addEventListener('change', () => {
    let v = Number(inp.value);
    if (!Number.isFinite(v)) v = value;
    v = Math.max(min, Math.min(max, v));
    inp.value = v; onChange(v);
  });
  return inp;
}
function field(label, node) {
  return ui.el('div', {}, ui.el('div.muted', { style: { fontSize: '11px', textTransform: 'uppercase', letterSpacing: '.5px', marginBottom: '6px' } }, label), node);
}
