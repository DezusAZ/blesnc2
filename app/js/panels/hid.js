// HID — turn the Nano into a BLE keyboard/mouse/gamepad/consumer peripheral and
// drive a paired host. Wire-accurate port of repo/cli/src/hid.rs (descriptors,
// report-ID assignment, ascii->HID map) + main.rs build_hid_spec / hid send/type.
//
// Authorized use only: this injects input into a device you have permission to
// test. It's a documented feature of the BLEShark Nano.
import * as ui from '../ui.js';
import { ICON } from '../icons.js';
import { hexEncode } from '../device.js';

// ---- HID descriptors (port of hid.rs HidClass::descriptor) ----
const CANON = ['keyboard', 'mouse', 'gamepad', 'consumer', 'tablet', 'system'];
const DESC = {
  keyboard: ['05010906a101', '050719e029e7150025017501950881029501750881039505750105081901290591029501750391039506750815002565050719002965 8100c0'],
  mouse: ['05010902a101', '0901a1000509190129051500250175019505810275039501810305010930093109381581257f750895038106c0c0'],
  gamepad: ['05010905a101', '05091901291015002501951075018102050109300931093209351581257f750895048102c0'],
  consumer: ['050c0901a101', '150026ff0319002aff03751095018100c0'],
  tablet: ['050d0902a101', '094209321500250175019502810295068103050109300931150026ff7f751095028102c0'],
  system: ['05010980a101', '0981098209831500250175019503810295058103c0'],
};
const APPEARANCE = { keyboard: 0x03c1, mouse: 0x03c2, gamepad: 0x03c4, consumer: 0x03c0, tablet: 0x03c5, system: 0x03c0 };

function collection(cls, id) {
  const [prefix, rest] = DESC[cls];
  return `${prefix}85${id.toString(16).padStart(2, '0')}${rest.replace(/[\s\n]/g, '')}`;
}
function assign(classes) {
  const out = []; let id = 1;
  for (const c of CANON) if (classes.includes(c)) { out.push([c, id]); id++; }
  return out;
}
function composite(classes) {
  const assigned = assign(classes);
  let map = ''; const reports = [];
  for (const [c, id] of assigned) {
    map += collection(c, id);
    reports.push({ id, type: 'input' });
    if (c === 'keyboard') reports.push({ id, type: 'output' });
  }
  const appearance = assigned.length ? APPEARANCE[assigned[0][0]] : 0x03c1;
  return { map, reports, appearance, ids: Object.fromEntries(assigned) };
}

// ---- ASCII -> (modifier, usage) — verbatim from hid.rs::ascii_to_hid ----
const SHIFT = 0x02;
function asciiToHid(c) {
  const code = c.charCodeAt(0);
  if (c >= 'a' && c <= 'z') return [0, 0x04 + (code - 97)];
  if (c >= 'A' && c <= 'Z') return [SHIFT, 0x04 + (code - 65)];
  if (c >= '1' && c <= '9') return [0, 0x1e + (code - 49)];
  const m = {
    '0': [0, 0x27], '\n': [0, 0x28], '\t': [0, 0x2b], ' ': [0, 0x2c],
    '!': [SHIFT, 0x1e], '@': [SHIFT, 0x1f], '#': [SHIFT, 0x20], '$': [SHIFT, 0x21], '%': [SHIFT, 0x22],
    '^': [SHIFT, 0x23], '&': [SHIFT, 0x24], '*': [SHIFT, 0x25], '(': [SHIFT, 0x26], ')': [SHIFT, 0x27],
    '-': [0, 0x2d], '_': [SHIFT, 0x2d], '=': [0, 0x2e], '+': [SHIFT, 0x2e], '[': [0, 0x2f], '{': [SHIFT, 0x2f],
    ']': [0, 0x30], '}': [SHIFT, 0x30], '\\': [0, 0x31], '|': [SHIFT, 0x31], ';': [0, 0x33], ':': [SHIFT, 0x33],
    "'": [0, 0x34], '"': [SHIFT, 0x34], '`': [0, 0x35], '~': [SHIFT, 0x35], ',': [0, 0x36], '<': [SHIFT, 0x36],
    '.': [0, 0x37], '>': [SHIFT, 0x37], '/': [0, 0x38], '?': [SHIFT, 0x38],
  };
  return m[c] || null;
}

// Named keys -> HID usage (for chords / special buttons / DuckyScript)
const KEY = {
  ENTER: 0x28, RETURN: 0x28, ESC: 0x29, ESCAPE: 0x29, BACKSPACE: 0x2a, DEL: 0x4c, DELETE: 0x4c,
  TAB: 0x2b, SPACE: 0x2c, CAPSLOCK: 0x39, PRINTSCREEN: 0x46, SCROLLLOCK: 0x47, PAUSE: 0x48,
  INSERT: 0x49, HOME: 0x4a, PAGEUP: 0x4b, END: 0x4d, PAGEDOWN: 0x4e,
  RIGHT: 0x4f, RIGHTARROW: 0x4f, LEFT: 0x50, LEFTARROW: 0x50, DOWN: 0x51, DOWNARROW: 0x51, UP: 0x52, UPARROW: 0x52,
  MENU: 0x76, APP: 0x65,
};
for (let i = 1; i <= 12; i++) KEY['F' + i] = 0x39 + i; // F1=0x3a .. F12=0x45
const MOD = { CTRL: 0x01, CONTROL: 0x01, SHIFT: 0x02, ALT: 0x04, GUI: 0x08, WINDOWS: 0x08, WIN: 0x08, COMMAND: 0x08, META: 0x08 };
// Consumer control usage codes (page 0x0C)
const CONSUMER = { play_pause: 0xcd, next: 0xb5, prev: 0xb6, stop: 0xb7, mute: 0xe2, vol_up: 0xe9, vol_down: 0xea };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let live = null; // { classes, ids, offEvent, connected }

export default {
  id: 'hid',
  title: 'HID',
  icon: ICON.hid,
  subtitle: 'Emulate a BLE keyboard / mouse / gamepad and drive a paired host.',

  async mount(root, ctx) {
    const { device } = ctx;
    const statusHost = ui.el('div');
    const toolsHost = ui.el('div', { style: { marginTop: '16px' } });

    root.append(
      ui.el('div.warn-note', { style: { marginBottom: '16px' } },
        'Authorized testing only. The Nano advertises as an input device; a target must pair with it before keystrokes/moves land.'),
      ui.card('Peripheral', { icon: ICON.bluetooth }, statusHost),
      toolsHost);

    function renderStatus() {
      ui.clear(statusHost);
      if (!live) {
        const boxes = { keyboard: true, mouse: true, consumer: true, gamepad: false };
        const row = ui.el('div.row', { style: { marginBottom: '14px' } },
          ...Object.keys(boxes).map((c) => ui.toggle(c[0].toUpperCase() + c.slice(1), boxes[c], (v) => (boxes[c] = v))));
        const name = ui.input({ value: 'BLEShark HID', placeholder: 'Advertised name' });
        const passkey = ui.input({ placeholder: 'optional passkey (MITM)', type: 'number' });
        statusHost.append(
          ui.el('p.muted', { style: { marginTop: 0 } }, 'Pick the input classes to emulate, then start advertising.'),
          row,
          ui.el('div.grid.cols-2', { style: { marginBottom: '14px' } }, ui.field('Device name', name), ui.field('Passkey (optional)', passkey)),
          ui.button('Start advertising', { variant: 'primary', icon: ICON.broadcast, onClick: () => start(boxes, name.value, passkey.value) }));
        ui.clear(toolsHost);
      } else {
        statusHost.append(
          ui.el('div.row', { style: { justifyContent: 'space-between' } },
            ui.el('div.row', {},
              ui.badge(live.connected ? 'Host connected' : 'Advertising — waiting to pair', live.connected ? 'good' : 'warn'),
              ...live.classes.map((c) => ui.badge(c, 'info'))),
            ui.button('Stop', { variant: 'danger', icon: ICON.stop, onClick: () => stop() })),
          live.ident ? ui.el('div', { style: { marginTop: '12px' } }, ui.kv([
            ['Name', live.ident.name || '—'], ['MAC', live.ident.mac || '—'],
            ['Pairing', live.ident.pairing || '—'], ['Appearance', String(live.ident.appearance ?? '—')]])) : null);
        renderTools();
      }
    }

    async function start(boxes, name, passkey) {
      const classes = CANON.filter((c) => boxes[c]);
      if (!classes.length) return ui.toast('Pick at least one class', 'warn');
      const comp = composite(classes);
      const spec = { report_map: comp.map, reports: comp.reports, appearance: comp.appearance };
      if (name?.trim()) spec.name = name.trim();
      if (passkey?.trim()) spec.passkey = Number(passkey);
      const t = ui.toast('Bringing up HID peripheral…', 'info', 9000);
      try {
        const ident = await device.bleHidStart(spec);
        t.remove();
        live = { classes, ids: comp.ids, ident, connected: false, device };
        ctx.log('info', `HID up: ${ident.name || 'device'} @ ${ident.mac || '?'} (${ident.pairing || 'pairing'})`);
        live.offEvent = device.onBleEvent((ev) => {
          if (ev.event === 'connect') { live.connected = true; renderStatus(); ctx.log('evt', 'host connected'); ui.toast('Host connected', 'success'); }
          else if (ev.event === 'hid_output') ctx.log('evt', `hid output (LEDs) ${ev.hex || ''}`);
          else ctx.log('evt', `ble ${ev.event}`);
        });
        renderStatus();
        ui.toast('HID advertising — pair from your target device', 'success', 5000);
      } catch (e) { t.remove(); ui.toast(`Start failed: ${e.message}`, 'error', 6000); }
    }

    async function stop() {
      try { live?.offEvent?.(); await device.stopTask(); } catch {}
      live = null; ctx.log('info', 'HID peripheral stopped'); renderStatus();
    }

    // ---- report senders ----
    async function sendKey(modifier, usage, holdMs = 6) {
      const id = live.ids.keyboard; if (id == null) return;
      await device.bleHidSend({ id, type: 'input', hex: hexEncode(Uint8Array.from([modifier, 0, usage, 0, 0, 0, 0, 0])) });
      await sleep(holdMs);
      await device.bleHidSend({ id, type: 'input', hex: hexEncode(Uint8Array.from([0, 0, 0, 0, 0, 0, 0, 0])) });
    }
    async function typeText(text, delay = 8) {
      for (const c of text) {
        const hid = asciiToHid(c);
        if (!hid) { ctx.log('err', `skip char ${JSON.stringify(c)}`); continue; }
        await sendKey(hid[0], hid[1], delay);
        await sleep(delay);
      }
    }
    async function sendConsumer(usage) {
      const id = live.ids.consumer; if (id == null) return;
      await device.bleHidSend({ id, type: 'input', hex: hexEncode(Uint8Array.from([usage & 0xff, (usage >> 8) & 0xff])) });
      await sleep(6);
      await device.bleHidSend({ id, type: 'input', hex: hexEncode(Uint8Array.from([0, 0])) });
    }
    async function sendMouse(buttons, dx, dy, wheel) {
      const id = live.ids.mouse; if (id == null) return;
      const s8 = (n) => (n < 0 ? n + 256 : n) & 0xff;
      await device.bleHidSend({ id, type: 'input', hex: hexEncode(Uint8Array.from([buttons & 0xff, s8(dx), s8(dy), s8(wheel)])) });
    }

    // ---- tools ----
    function renderTools() {
      ui.clear(toolsHost);
      const cards = [];
      if (live.ids.keyboard != null) cards.push(keyboardCard(), duckyCard());
      if (live.ids.consumer != null) cards.push(mediaCard());
      if (live.ids.mouse != null) cards.push(mouseCard());
      toolsHost.append(ui.el('div.grid.cols-2', {}, ...cards));
    }

    function keyboardCard() {
      const ta = ui.el('textarea.input', { placeholder: 'Type text to inject into the paired host…', rows: 3 });
      const delay = ui.input({ type: 'number', value: '8', style: { width: '90px' } });
      const specials = [['Enter', 0, KEY.ENTER], ['Tab', 0, KEY.TAB], ['Esc', 0, KEY.ESC], ['Backspace', 0, KEY.BACKSPACE],
        ['Del', 0, KEY.DELETE], ['↑', 0, KEY.UP], ['↓', 0, KEY.DOWN], ['←', 0, KEY.LEFT], ['→', 0, KEY.RIGHT],
        ['Win+R', MOD.GUI, 0x15], ['Ctrl+Alt+Del', MOD.CTRL | MOD.ALT, KEY.DELETE], ['Alt+Tab', MOD.ALT, KEY.TAB], ['Alt+F4', MOD.ALT, KEY.F4]];
      return ui.card('Keyboard', { icon: ICON.keyboard },
        ui.field('Text', ta),
        ui.el('div.row', { style: { margin: '10px 0' } },
          ui.button('Send text', { variant: 'primary', icon: ICON.send, onClick: async () => { try { await typeText(ta.value, Number(delay.value) || 8); ctx.log('tx', `typed ${ta.value.length} chars`); } catch (e) { ui.toast(e.message, 'error'); } } }),
          ui.el('span.field-label', {}, 'delay ms'), delay),
        ui.el('div.field-label', { style: { marginBottom: '6px' } }, 'Keys & chords'),
        ui.el('div.row.gap-sm', {}, ...specials.map(([label, mod, usage]) =>
          ui.button(label, { size: 'sm', onClick: async () => { try { await sendKey(mod, usage); ctx.log('tx', `key ${label}`); } catch (e) { ui.toast(e.message, 'error'); } } }))));
    }

    function mediaCard() {
      const btn = (label, usage, icon) => ui.button(label, { icon, onClick: async () => { try { await sendConsumer(usage); ctx.log('tx', `media ${label}`); } catch (e) { ui.toast(e.message, 'error'); } } });
      return ui.card('Media keys', { icon: ICON.broadcast },
        ui.el('div.row.gap-sm', {},
          btn('⏮ Prev', CONSUMER.prev), btn('⏯ Play/Pause', CONSUMER.play_pause, ICON.play), btn('⏭ Next', CONSUMER.next),
          btn('⏹ Stop', CONSUMER.stop, ICON.stop)),
        ui.el('div.row.gap-sm', { style: { marginTop: '8px' } },
          btn('🔉 Vol −', CONSUMER.vol_down), btn('🔊 Vol +', CONSUMER.vol_up), btn('🔇 Mute', CONSUMER.mute)));
    }

    function mouseCard() {
      const pad = ui.el('div', { style: { height: '150px', background: 'var(--bg)', border: '1px dashed var(--edge)', borderRadius: 'var(--radius-sm)', display: 'grid', placeItems: 'center', color: 'var(--ink-3)', cursor: 'crosshair', userSelect: 'none', touchAction: 'none' } }, 'drag to move');
      let last = null;
      const onMove = async (x, y) => {
        if (last) { const dx = Math.max(-127, Math.min(127, x - last.x)); const dy = Math.max(-127, Math.min(127, y - last.y)); if (dx || dy) { try { await sendMouse(0, dx, dy, 0); } catch {} } }
        last = { x, y };
      };
      pad.addEventListener('pointerdown', (e) => { pad.setPointerCapture(e.pointerId); last = { x: e.clientX, y: e.clientY }; });
      pad.addEventListener('pointermove', (e) => { if (last) onMove(e.clientX, e.clientY); });
      pad.addEventListener('pointerup', () => { last = null; });
      const click = (label, mask) => ui.button(label, { size: 'sm', onClick: async () => { try { await sendMouse(mask, 0, 0, 0); await sleep(8); await sendMouse(0, 0, 0, 0); ctx.log('tx', `mouse ${label}`); } catch (e) { ui.toast(e.message, 'error'); } } });
      const scroll = (label, w) => ui.button(label, { size: 'sm', onClick: async () => { try { await sendMouse(0, 0, 0, w); } catch (e) { ui.toast(e.message, 'error'); } } });
      return ui.card('Mouse', { icon: ICON.target }, pad,
        ui.el('div.row.gap-sm', { style: { marginTop: '10px' } }, click('Left', 0x01), click('Right', 0x02), click('Middle', 0x04), scroll('Scroll ▲', 1), scroll('Scroll ▼', -1)));
    }

    function duckyCard() {
      const examples = {
        '— examples —': '',
        'Notepad hello (Win)': 'GUI r\nDELAY 400\nSTRING notepad\nENTER\nDELAY 800\nSTRING Hello from the BLEShark Nano!',
        'Spotlight (macOS)': 'GUI SPACE\nDELAY 400\nSTRING TextEdit\nENTER',
        'Open a URL (Win)': 'GUI r\nDELAY 400\nSTRING https://infishark.com\nENTER',
      };
      const sel = ui.select(Object.keys(examples).map((k) => ({ value: k, label: k })));
      const ta = ui.el('textarea.input', { rows: 7, placeholder: 'REM DuckyScript\nGUI r\nDELAY 400\nSTRING notepad\nENTER' });
      sel.addEventListener('change', () => { if (examples[sel.value]) ta.value = examples[sel.value]; });
      const runBtn = ui.button('Run payload', { variant: 'primary', icon: ICON.bolt });
      let running = false;
      runBtn.addEventListener('click', async () => {
        if (running) return; running = true; runBtn.disabled = true;
        try { await runDucky(ta.value); ui.toast('Payload complete', 'success'); }
        catch (e) { ui.toast(`Payload error: ${e.message}`, 'error'); }
        finally { running = false; runBtn.disabled = false; }
      });
      return ui.card('DuckyScript runner', { icon: ICON.bolt, sub: 'keystroke payloads' },
        ui.field('Load example', sel), ui.el('div', { style: { height: '8px' } }),
        ui.field('Script', ta), ui.el('div.row', { style: { marginTop: '10px' } }, runBtn));
    }

    async function runDucky(script) {
      let defaultDelay = 0;
      const lines = script.split(/\r?\n/);
      for (const raw of lines) {
        const line = raw.trim();
        if (!line || /^REM\b/i.test(line)) continue;
        const [cmd, ...rest] = line.split(/\s+/);
        const arg = rest.join(' ');
        const U = cmd.toUpperCase();
        if (U === 'DELAY') { await sleep(Number(arg) || 0); continue; }
        if (U === 'DEFAULTDELAY' || U === 'DEFAULT_DELAY') { defaultDelay = Number(arg) || 0; continue; }
        if (U === 'STRING') { await typeText(arg); }
        else if (U === 'STRINGLN') { await typeText(arg); await sendKey(0, KEY.ENTER); }
        else {
          // chord: tokens are modifiers and/or a single key or char
          const toks = line.split(/[\s+]+/).filter(Boolean);
          let mod = 0, usage = null;
          for (const tk of toks) {
            const up = tk.toUpperCase();
            if (MOD[up] != null) mod |= MOD[up];
            else if (KEY[up] != null) usage = KEY[up];
            else if (tk.length === 1) { const h = asciiToHid(tk.toLowerCase()); if (h) { mod |= h[0]; usage = h[1]; } }
          }
          if (usage != null) await sendKey(mod, usage);
        }
        ctx.log('tx', `ducky: ${line}`);
        if (defaultDelay) await sleep(defaultDelay);
      }
    }

    renderStatus();
  },

  unmount() {
    // Leaving the panel must also STOP the running HID peripheral, not just drop
    // the event listener — otherwise the Nano keeps advertising as a keyboard/
    // mouse and the BLE stack stays occupied after you navigate away.
    if (live) {
      try { live.offEvent?.(); } catch {}
      try { live.device?.stopTask(); } catch {}
      live = null;
    }
  },
};
