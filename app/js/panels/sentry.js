// Sentry ("Under Attack") — a passive RF bodyguard. Watches for attacks aimed at
// YOU: deauthentication floods, evil-twin/rogue APs cloning networks, and BLE
// pairing-popup spam. The Nano only listens; this raises alarms.
import * as ui from '../ui.js';
import { ICON } from '../icons.js';
import { parseMac, fmtMac, parseFrame, mgmtSubtype, FILTER_PRESETS, ssidFromFrame } from './wifi_lib.js';
import { RateWindow, EvilTwin, blePairingBrand, normCompanyId, deauthThreat, bleSpamThreat, bleChurnThreat, evilTwinThreat, THREAT } from './sentry_lib.js';
import * as recorder from '../recorder.js';

const CHANNELS = [1, 6, 11];
const LEVEL_BADGE = { clear: 'good', watch: 'warn', attack: 'bad' };
let ctx = null, S = null;

function freshState() {
  return {
    running: false, audio: true, ac: null, dwellMs: 2000, bleScanMs: 4000,
    deauth: new RateWindow(3000), spam: new RateWindow(4000), churn: new RateWindow(4000),
    evil: new EvilTwin(), seenBleSpam: new Set(), seenBle: new Set(),
    log: [], levels: { deauth: 'clear', evil: 'clear', spam: 'clear' },
    lastDeauthSrc: null, lastBrand: null, off: null, content: null, drawPending: false,
  };
}

export default {
  id: 'sentry',
  title: 'Sentry',
  icon: ICON.shield,
  subtitle: 'Personal RF bodyguard — detect deauth floods, evil-twin APs, and BLE spam aimed at you.',
  async mount(root, c) {
    ctx = c; S = freshState();
    const content = ui.el('div'); S.content = content; root.append(content);
    try { const saved = await ctx.device.wifiSavedList(); S.evil.saved = new Set((saved || []).map((n) => n.ssid).filter(Boolean)); } catch {}
    render();
  },
  unmount() { stopEngine(); S = null; ctx = null; },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function idle(ms) { for (let l = ms; l > 0 && S && S.running; l -= 150) await sleep(Math.min(150, l)); }

async function startEngine() {
  if (!S || S.running) return;
  const myS = S; myS.running = true; ensureAudio(); render();
  ctx.log('info', 'sentry start');
  try {
    while (myS.running && S === myS) {
      await blePass();
      if (!(myS.running && S === myS)) break;
      await monitorHop();
      recompute();
    }
  } catch (e) { ctx?.log?.('err', `sentry: ${e.message}`); }
  finally { try { await ctx?.device?.stopTask?.(); } catch {} myS.running = false; if (S === myS) render(); }
}
function stopEngine() { if (!S) return; S.running = false; try { S.off?.(); } catch {} S.off = null; try { ctx?.device?.stopTask?.(); } catch {} render(); }

async function blePass() {
  try {
    await ctx.device.bleScan({ durationMs: S.bleScanMs }, (d) => {
      const key = String(d.address || '').toLowerCase();
      if (!key) return;
      const now = Date.now();
      // Churn: every brand-new address counts. A BLE-spam flood emits a fresh
      // random MAC per advert, so raw churn is the robust signature even when we
      // can't brand the payload (firmware may not expose company id / svc UUIDs).
      if (!S.seenBle.has(key)) {
        S.seenBle.add(key); S.churn.add(now);
        if (S.seenBle.size > 8000) S.seenBle.clear(); // bound long sessions
      }
      // Branded spam: higher-confidence signal when the advert is a known
      // pairing-popup vendor (Apple / Microsoft / Samsung / Google / Fast Pair).
      const brand = blePairingBrand(toObs(d));
      if (brand) {
        S.lastBrand = brand;
        if (!S.seenBleSpam.has(key)) {
          S.seenBleSpam.add(key); S.spam.add(now);
          if (S.seenBleSpam.size > 8000) S.seenBleSpam.clear();
        }
      }
    });
  } catch (e) { ctx.log('err', `ble: ${e.message}`); }
  recompute();
}
async function monitorHop() {
  for (const ch of CHANNELS) {
    if (!S.running) break;
    const off = ctx.device.onWifiFrame((p) => onFrame(p, ch)); S.off = off;
    try { await ctx.device.wifiMonitorStart(ch, FILTER_PRESETS.all()); await idle(S.dwellMs); }
    catch (e) { ctx.log('err', `monitor ch${ch}: ${e.message}`); }
    finally { off(); S.off = null; try { await ctx.device.stopTask(); } catch {} }
  }
}
function onFrame(payload, ch) {
  if (!S || !S.running || payload.length < 7) return;
  const fr = parseFrame(payload.subarray(6));
  if (!fr || fr.ftype !== 0) return;
  if (fr.subtype === mgmtSubtype.DEAUTH || fr.subtype === mgmtSubtype.DISASSOC) {
    S.deauth.add(Date.now());
    S.lastDeauthSrc = fmtMac(fr.addr2);
  } else if (fr.subtype === mgmtSubtype.BEACON || fr.subtype === mgmtSubtype.PROBE_RESP) {
    const ssid = ssidFromFrame(fr);
    if (ssid) { const hit = S.evil.add(ssid, fmtMac(fr.addr2)); if (hit && hit.grew && hit.bssids.length === 2) pushLog(`duplicate SSID "${ssid}" now on ${hit.bssids.length} BSSIDs${hit.saved ? ' — a saved network! (evil-twin?)' : ' (often legit mesh/band-steering)'}`); }
  }
}

function recompute() {
  if (!S) return;
  const now = Date.now();
  // Spam is the WORSE of the precise branded rate and the raw address-churn
  // rate, so a flood is caught even when the firmware doesn't expose enough to
  // brand each advert.
  const spamLvl = THREAT_RANK(bleSpamThreat(S.spam.rate(now))) >= THREAT_RANK(bleChurnThreat(S.churn.rate(now)))
    ? bleSpamThreat(S.spam.rate(now)) : bleChurnThreat(S.churn.rate(now));
  const next = {
    deauth: deauthThreat(S.deauth.rate(now)),
    spam: spamLvl,
    evil: evilTwinThreat(S.evil.suspects()),
  };
  for (const k of ['deauth', 'spam', 'evil']) {
    if (next[k] === THREAT.ATTACK && S.levels[k] !== THREAT.ATTACK) {
      alert(); pushLog(`⚠ ${labelFor(k)} ATTACK detected`);
      recorder.notify({ source: 'sentry', kind: 'attack', severity: 'alert', title: `${labelFor(k)} attack`, detail: k === 'deauth' ? `${S.deauth.rate(Date.now()).toFixed(1)} frames/s${S.lastDeauthSrc ? ' from ' + S.lastDeauthSrc : ''}` : k === 'spam' ? `${Math.max(S.spam.rate(Date.now()), S.churn.rate(Date.now())).toFixed(1)} new BLE/s${S.lastBrand ? ' · ' + S.lastBrand : ''}` : `${S.evil.suspects().length} duplicate SSID(s)` });
    }
  }
  S.levels = next;
  scheduleDraw();
}
function labelFor(k) { return k === 'deauth' ? 'Deauth flood' : k === 'spam' ? 'BLE spam' : 'Evil-twin'; }
const THREAT_RANK = (t) => (t === THREAT.ATTACK ? 2 : t === THREAT.WATCH ? 1 : 0);
function pushLog(msg) { S.log.unshift({ t: Date.now(), msg }); if (S.log.length > 60) S.log.pop(); ctx.log('evt', msg); }

function toObs(d) {
  const obs = { mac: d.address, company_id: d.company_id, name: d.name };
  const svc = [];
  for (const [k, v] of Object.entries(d)) {
    if (/uuid|service|svc/i.test(k)) (Array.isArray(v) ? v : [v]).forEach((u) => { const n = uuid16(u); if (n != null) svc.push(n); });
    if (/mfg|manufactur|adv|raw|payload|data/i.test(k) && (typeof v === 'string' || Array.isArray(v))) { const b = toBytes(v); if (b) obs.raw = b; }
  }
  if (svc.length) obs.svcUuids = svc;
  return obs;
}
function uuid16(u) { if (typeof u === 'number') return u & 0xffff; if (typeof u !== 'string') return null; const s = u.toLowerCase().replace(/[^0-9a-f]/g, ''); if (s.length === 4) return parseInt(s, 16); if (s.length === 32 && s.startsWith('0000') && s.endsWith('00805f9b34fb')) return parseInt(s.slice(4, 8), 16); return null; }
function toBytes(v) { if (Array.isArray(v) && v.every((x) => Number.isInteger(x) && x >= 0 && x < 256)) return Uint8Array.from(v); if (typeof v === 'string' && /^[0-9a-fA-F]{4,}$/.test(v) && v.length % 2 === 0) { const n = v.length >> 1, o = new Uint8Array(n); for (let i = 0; i < n; i++) o[i] = parseInt(v.substr(i * 2, 2), 16); return o; } return null; }
function ensureAudio() { if (!S.audio) return; try { const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return; if (!S.ac) S.ac = new AC(); if (S.ac.state === 'suspended') S.ac.resume(); } catch {} }
function alert() { if (!S.audio || !S.ac) return; try { const t = S.ac.currentTime; for (let i = 0; i < 4; i++) { const o = S.ac.createOscillator(), g = S.ac.createGain(); o.type = 'sawtooth'; o.frequency.value = 600 + (i % 2) * 250; o.connect(g); g.connect(S.ac.destination); g.gain.setValueAtTime(0.06, t + i * 0.13); g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.13 + 0.1); o.start(t + i * 0.13); o.stop(t + i * 0.13 + 0.11); } } catch {} }

// ============================================================ render =========
function render() {
  const host = ui.clear(S.content);
  const worst = ['deauth', 'evil', 'spam'].map((k) => S.levels[k]);
  const underAttack = worst.includes('attack');
  host.append(ui.el('div', {},
    ui.el('div.warn-note', { style: { marginBottom: '14px' } },
      'Passive defensive monitor — the Nano only listens. Heuristic: some legitimate setups (mesh Wi-Fi, dense areas) can look like a "watch". "Attack" means a sustained flood or a saved network being cloned.'),
    underAttack ? ui.el('div', { style: { marginBottom: '14px', padding: '12px 14px', borderRadius: '10px', background: 'rgba(255,90,90,.12)', border: '1px solid rgba(255,90,90,.45)' } },
      ui.el('span.badge.badge-bad', {}, 'UNDER ATTACK'), ui.el('span', { style: { marginLeft: '8px', fontWeight: '600' } }, 'Active RF attack detected — see below')) : null,
    controlsCard(),
    ui.el('div.grid.cols-3', { style: { gap: '14px', marginTop: '16px' } },
      threatCard('deauth', 'Deauth flood', ICON.bolt, `${S.deauth.rate(Date.now()).toFixed(1)}/s${S.lastDeauthSrc ? ' · src ' + S.lastDeauthSrc : ''}`),
      threatCard('evil', 'Evil-twin AP', ICON.wifi, `${S.evil.suspects().length} duplicate SSID${S.evil.suspects().length === 1 ? '' : 's'}`),
      threatCard('spam', 'BLE spam', ICON.bluetooth, `${Math.max(S.spam.rate(Date.now()), S.churn.rate(Date.now())).toFixed(1)} new BLE/s${S.lastBrand ? ' · ' + S.lastBrand : ''}`),
    ),
    ui.el('div', { style: { height: '16px' } }),
    logCard(),
  ));
}
function controlsCard() {
  const running = S.running;
  const master = ui.button(running ? 'Stop' : 'Start guarding', { variant: running ? 'danger' : 'primary', icon: running ? ICON.stop : ICON.play, onClick: () => (running ? stopEngine() : startEngine()) });
  return ui.card('Sentry', { icon: ICON.shield, sub: running ? 'watching Wi-Fi + BLE' : 'idle', actions: master },
    ui.el('div.row', { style: { gap: '20px', alignItems: 'center', flexWrap: 'wrap' } },
      ui.toggle('Audio alarm', S.audio, (v) => { S.audio = v; }),
      ui.el('div.muted', { style: { fontSize: '12px' } }, S.evil.saved.size ? `${S.evil.saved.size} saved network(s) watched for cloning` : 'watching all networks')));
}
function threatCard(k, title, icon, detail) {
  const lvl = S.levels[k];
  const color = lvl === 'attack' ? '#ff6a6a' : lvl === 'watch' ? '#e0a03e' : '#5fd08a';
  return ui.el('div.card', { style: { padding: '14px', borderColor: lvl === 'attack' ? 'rgba(255,90,90,.5)' : undefined } },
    ui.el('div.row', { style: { justifyContent: 'space-between', alignItems: 'center' } },
      ui.el('div.row', { style: { gap: '8px', alignItems: 'center' } }, ui.el('span.btn-ico', { html: icon, style: { color } }), ui.el('span', { style: { fontWeight: '600', fontSize: '13.5px' } }, title)),
      ui.badge(lvl.toUpperCase(), LEVEL_BADGE[lvl])),
    ui.el('div.muted', { style: { fontSize: '12px', marginTop: '8px' } }, detail));
}
function logCard() {
  const rows = S.log.slice(0, 40);
  return ui.card('Event log', { icon: ICON.info, sub: `${S.log.length}` },
    rows.length ? ui.el('div', { style: { fontFamily: 'var(--mono,monospace)', fontSize: '12px', lineHeight: '1.7' } },
      ...rows.map((e) => ui.el('div', {}, ui.el('span.muted', {}, new Date(e.t).toLocaleTimeString() + '  '), e.msg)))
      : ui.el('p.muted', {}, S.running ? 'All clear — watching…' : 'Press Start guarding.'));
}
function scheduleDraw() { if (!S || S.drawPending) return; S.drawPending = true; requestAnimationFrame(() => { if (!S) return; S.drawPending = false; render(); }); }
