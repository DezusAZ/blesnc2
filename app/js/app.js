// BLESNc2 (BLEShark Nano command & control) — app shell, connection manager, panel router.
//
// PANEL CONTRACT (each ./panels/<id>.js default-exports one of these):
//   {
//     id, title, icon,                 // string, string, SVG-string
//     subtitle?,                       // optional page subtitle
//     needsBridge?: false,             // if true, only usable on a bridge connection
//     async mount(root, ctx) {},       // render into `root` (an empty <div>)
//     unmount() {},                    // stop timers / remove device listeners
//   }
// ctx = { device, ui, icons, log(dir,msg), toast, modal, download, copy,
//         isBridge, transportLabel, go(panelId) }

import * as ui from './ui.js';
import { ICON } from './icons.js';
import { Device } from './device.js';
import { WebSerialConnection, BridgeConnection, webSerialSupported } from './connection.js';
import { decode } from './transport.js';

const PANEL_IDS = ['dashboard', 'wifi', 'ble', 'ir', 'irdb', 'hid', 'poison', 'flock', 'drone', 'ghost', 'foxhunt', 'tracker', 'chirp', 'tagid', 'watch', 'baseline', 'sentry', 'sessions', 'files', 'screen', 'shiver', 'system'];
const BRIDGE_KEY = 'ishark.bridgeUrl';
const DEFAULT_BRIDGE = 'ws://127.0.0.1:9010';

const state = {
  device: null,
  info: null,
  isBridge: false,
  transportLabel: '',
  panels: {},
  current: null,
  consoleLines: [],
  consoleOpen: false,
};

const appEl = document.getElementById('app');
const td = new TextDecoder();

// ---------------- boot ----------------
(async function boot() {
  for (const id of PANEL_IDS) {
    try { state.panels[id] = (await import(`./panels/${id}.js`)).default; }
    catch (e) { console.warn(`panel ${id} failed to load`, e); }
  }
  renderGate();
})();

// ---------------- connection ----------------
async function connectSerial() {
  if (!webSerialSupported()) return ui.toast('This browser has no Web Serial. Use Chrome/Edge, or connect a bridge.', 'error', 5000);
  if (!window.isSecureContext) return ui.toast('Web Serial needs a secure context (HTTPS or localhost).', 'error', 5000);
  let conn;
  try { conn = await WebSerialConnection.request(); }
  catch (e) { if (!/cancel|no port/i.test(e.message)) ui.toast(e.message, 'error'); return; }
  await finishConnect(conn, false, () => conn.label());
}

async function connectBridge(preUrl) {
  const url = preUrl || localStorage.getItem(BRIDGE_KEY) || DEFAULT_BRIDGE;
  const conn = new BridgeConnection(url);
  await finishConnect(conn, true, () => url, () => localStorage.setItem(BRIDGE_KEY, url));
}

async function finishConnect(conn, isBridge, labelFn, onOk) {
  const t = ui.toast('Connecting…', 'info', 8000);
  try {
    // Construct the Device FIRST so its Transport wires up onData before the read
    // loop starts — otherwise any bytes the device emits between open() and this
    // (boot text, or events if it was left mid-task) are delivered to a no-op
    // callback and dropped.
    const device = new Device(conn, {
      onLog: (bytes) => pushConsole('rx-log', td.decode(bytes).replace(/\s+$/, '')),
    });
    await conn.open();
    const info = await device.deviceInfo();     // probe: confirms a real Nano answers
    conn.onClose(() => handleDisconnect());
    state.device = device; state.info = info; state.isBridge = isBridge; state.transportLabel = labelFn();
    onOk?.();
    t.remove();
    ui.toast(`Connected — ${info.model || 'BLEShark Nano'} · fw ${info.firmware || info.fw || '?'}`, 'success');
    pushConsole('info', `connected via ${isBridge ? 'bridge' : 'web serial'} (${state.transportLabel})`);
    if (!location.hash || location.hash === '#') location.hash = '#dashboard'; // land on the overview; honors a deep link if present
    renderApp();
  } catch (e) {
    t.remove();
    try { await conn.close(); } catch {}
    ui.toast(`Connect failed: ${e.message}`, 'error', 6000);
  }
}

async function disconnect() {
  try { state.panels[state.current]?.unmount?.(); } catch {}
  try { await state.device?.close(); } catch {}
  handleDisconnect();
}

function handleDisconnect() {
  if (!state.device) return;
  state.device = null; state.info = null; state.current = null;
  ui.toast('Device disconnected', 'warn');
  renderGate();
}

// ---------------- gate (disconnected) ----------------
function renderGate() {
  const secure = window.isSecureContext;
  ui.clear(appEl).append(
    topbar(false),
    ui.el('div.gate', {},
      ui.el('div.card.gate-card', {}, ui.el('div.card-body', {},
        ui.el('div.gate-shark', { html: ICON.shark }),
        ui.el('h1', {}, 'BLESNc2'),
        ui.el('p', {}, 'Drive the BLEShark Nano straight from your browser. Plug the device into ',
          ui.el('b', {}, 'this computer'), ' and connect — the page talks to the hardware in your hands.'),
        ui.el('div.gate-methods', {},
          method('Web Serial', 'Zero-install', 'Chrome / Edge talk directly to the USB device. Nothing to install.',
            webSerialSupported() && secure, connectSerial),
          method('Local Bridge', 'Any browser · power features', 'Run the ishark-bridge companion for Firefox/Safari support and OS-level features (Wi-Fi adapter, Wireshark, cracking).',
            true, () => bridgeDialog()),
        ),
        !webSerialSupported() ? note('Web Serial isn\'t available here — use Chrome or Edge, or connect via the bridge.') : null,
        webSerialSupported() && !secure ? note('Not a secure context: Web Serial needs HTTPS (or localhost). Open the HTTPS URL.') : null,
        ui.el('p', { style: { marginTop: '18px', fontSize: '12px', color: 'var(--ink-3, #6b7a90)', lineHeight: '1.55' } },
          'For use with a BLEShark Nano you own, on networks and devices you own or have explicit permission to test. Radio transmission and network testing are regulated — you are responsible for complying with the laws where you are. Runs entirely in your browser; nothing is sent to any server.'),
      )),
    ),
  );
}
function method(title, tag, desc, enabled, onClick) {
  return ui.el('div.method', { class: `method${enabled ? '' : ' disabled'}`, style: enabled ? null : { opacity: .5, cursor: 'not-allowed' }, onClick: enabled ? onClick : null },
    ui.el('div.tag', {}, tag),
    ui.el('h3', {}, ui.el('span', { html: title === 'Web Serial' ? ICON.plug : ICON.link, style: { width: '18px', height: '18px', display: 'inline-grid' } }), title),
    ui.el('p', {}, desc));
}
function note(text) { return ui.el('div.warn-note', {}, text); }

function bridgeDialog() {
  const url = ui.input({ value: localStorage.getItem(BRIDGE_KEY) || DEFAULT_BRIDGE, placeholder: DEFAULT_BRIDGE });
  const m = ui.modal({
    title: 'Connect via local bridge',
    body: ui.el('div', {},
      ui.el('p.muted', { style: { marginTop: 0, fontSize: '13px' } }, 'Run the companion on the computer with the device plugged in:'),
      ui.el('pre.hexdump', {}, 'python3 ishark-bridge.py'),
      ui.field('Bridge WebSocket URL', url)),
    actions: [ui.button('Cancel', { variant: 'ghost', onClick: () => m.close() }),
      ui.button('Connect', { variant: 'primary', onClick: () => { m.close(); connectBridge(url.value.trim()); } })],
  });
}

// ---------------- app (connected) ----------------
const BACK_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>';

function renderApp() {
  ui.clear(appEl).append(
    topbar(true),
    ui.el('main.main#main', {}),
    consoleDrawer(),
  );
  if (!window.__isharkRouted) { window.addEventListener('hashchange', route); window.__isharkRouted = true; }
  route();
}

// Hash-driven router. Cards and the back button only change location.hash;
// all mounting/unmounting happens in route(), so there's a single source of
// truth and the browser Back button works too.
function go(id) { location.hash = id ? '#' + id : ''; }
function route() {
  if (!state.device) return;
  const id = (location.hash || '').replace(/^#\/?/, '');
  const panel = id && state.panels[id];
  if (panel && !(panel.needsBridge && !state.isBridge)) {
    if (state.current === id) return;
    selectPanel(id);
  } else {
    showHome();
  }
}

// Home: a responsive grid of tool cards that evenly share the screen.
function showHome() {
  if (state.current && state.panels[state.current]) { try { state.panels[state.current].unmount?.(); } catch {} }
  state.current = null;
  const main = document.getElementById('main');
  if (!main) return;
  ui.clear(main).append(
    ui.el('div.home-head', {},
      ui.el('h1.home-title', {}, 'Tools'),
      ui.el('div.home-sub', {}, `${countPanels()} tools \u00b7 pick one \u00b7 everything runs locally over your BLEShark Nano`)),
    ui.el('div.launcher', {},
      ...PANEL_IDS.map((id) => state.panels[id] ? toolCard(state.panels[id]) : null)),
  );
  main.scrollTop = 0; window.scrollTo(0, 0); // the page is the real scroller
}
function countPanels() { return PANEL_IDS.filter((p) => state.panels[p]).length; }

function toolCard(panel) {
  const disabled = panel.needsBridge && !state.isBridge;
  return ui.el('button.tool-card', {
    class: `tool-card${disabled ? ' disabled' : ''}`,
    disabled: !!disabled,
    title: disabled ? 'Requires a bridge connection' : (panel.subtitle || panel.title),
    onClick: () => !disabled && go(panel.id),
  },
    ui.el('span.tool-ico', { html: panel.icon }),
    ui.el('span.tool-name', {}, panel.title),
    panel.subtitle ? ui.el('span.tool-desc', {}, panel.subtitle) : null,
    disabled ? ui.el('span.tool-flag', {}, 'bridge') : null,
  );
}

function topbar(connected) {
  const pill = connected
    ? ui.el('div.conn-pill.on', { title: 'Click to disconnect', onClick: disconnect },
        ui.el('span.dot'), ui.el('span', {}, 'Connected'),
        ui.el('span.transport-tag', {}, state.isBridge ? 'BRIDGE' : 'USB'))
    : ui.el('div.conn-pill', {}, ui.el('span.dot'), ui.el('span', {}, 'Not connected'));
  return ui.el('header.topbar', {},
    ui.el('div.brand', { class: connected ? 'brand clickable' : 'brand', onClick: connected ? () => go('') : null }, ui.el('span', { html: ICON.shark }),
      ui.el('div', {}, ui.el('div.brand-name', { html: 'BLE<b>SNc2</b>' }),
        ui.el('div.brand-sub', {}, 'BLEShark Nano · command & control'))),
    ui.el('div.topbar-spacer'),
    connected ? ui.button('Console', { variant: 'ghost', size: 'sm', icon: ICON.chip || ICON.info, onClick: toggleConsole }) : null,
    pill,
    connected ? ui.button('Disconnect', { variant: 'ghost', size: 'sm', icon: ICON.power, onClick: disconnect }) : null,
  );
}

async function selectPanel(id) {
  if (!state.panels[id]) return;
  if (state.current && state.panels[state.current]) { try { state.panels[state.current].unmount?.(); } catch {} }
  state.current = id;
  const main = document.getElementById('main');
  if (!main) return;
  const panel = state.panels[id];
  ui.clear(main).append(
    ui.el('div.tool-head', {},
      ui.el('button.back-btn', { title: 'Back to all tools', onClick: () => go('') },
        ui.el('span.back-ico', { html: BACK_SVG }), ui.el('span', {}, 'All tools')),
      ui.el('div.tool-head-main', {},
        ui.el('h1.page-title', {}, ui.el('span.pt-ico', { html: panel.icon }), panel.title),
        panel.subtitle ? ui.el('div.page-sub', {}, panel.subtitle) : null)),
  );
  const root = ui.el('div.panel-root');
  main.append(root);
  try { await panel.mount(root, makeCtx()); }
  catch (e) { root.append(ui.empty(ICON.x, 'Panel error', e.message)); console.error(e); }
  main.scrollTop = 0; window.scrollTo(0, 0); // the page is the real scroller
}

function makeCtx() {
  return {
    device: state.device, ui, icons: ICON,
    toast: ui.toast, modal: ui.modal, download: ui.download, copy: ui.copy,
    isBridge: state.isBridge, transportLabel: state.transportLabel,
    info: state.info,
    log: (dir, msg) => pushConsole(dir, msg),
    go: (pid) => go(pid || ''),
  };
}

// ---------------- device console ----------------
function pushConsole(dir, msg) {
  const time = new Date().toISOString().slice(11, 19);
  state.consoleLines.push({ time, dir, msg });
  if (state.consoleLines.length > 800) state.consoleLines.shift();
  const box = document.getElementById('console-body');
  if (box) {
    const atBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 20;
    box.append(renderConsoleLine(time, dir, msg));
    if (atBottom) box.scrollTop = box.scrollHeight;
  }
}
function renderConsoleLine(time, dir, msg) {
  const cls = { tx: 't-tx', rx: 't-rx', 'rx-log': 't-rx', evt: 't-evt', err: 't-err', info: 't-time' }[dir] || 't-time';
  const tag = { tx: '»', rx: '«', 'rx-log': '·', evt: '◆', err: '✕', info: 'ℹ' }[dir] || ' ';
  return ui.el('div.line', {}, ui.el('span.t-time', {}, time + ' '), ui.el('span', { class: cls }, `${tag} ${msg}`));
}
function consoleDrawer() {
  const body = ui.el('div.console#console-body', { style: { display: state.consoleOpen ? 'block' : 'none' } });
  state.consoleLines.forEach((l) => body.append(renderConsoleLine(l.time, l.dir, l.msg)));
  return ui.el('div', { id: 'console-drawer', style: { gridColumn: '1 / -1', padding: state.consoleOpen ? '0 26px 18px' : '0' } }, body);
}
function toggleConsole() {
  state.consoleOpen = !state.consoleOpen;
  const box = document.getElementById('console-body');
  const drawer = document.getElementById('console-drawer');
  if (box && drawer) { box.style.display = state.consoleOpen ? 'block' : 'none'; drawer.style.padding = state.consoleOpen ? '0 26px 18px' : '0'; if (state.consoleOpen) box.scrollTop = box.scrollHeight; }
}

// expose a couple of helpers for debugging in the console
window.__ishark = state;
