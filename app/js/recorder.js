// Shared session recorder + alert dispatch. A singleton the detection panels push
// to, so a whole outing ("everything that watched me on my commute") becomes one
// reviewable, exportable timeline. Auto-stamps time + browser GPS, persists to
// localStorage, and can fan alerts out to browser notifications.
import { currentFix } from './geo.js';

const LS = 'blesnc2_session_v1';
const subs = new Set();
let notifyEnabled = false;
let state = load();

function load() {
  try { const s = JSON.parse(localStorage.getItem(LS) || '{}'); return { recording: !!s.recording, startedAt: s.startedAt || null, events: Array.isArray(s.events) ? s.events : [] }; }
  catch { return { recording: false, startedAt: null, events: [] }; }
}
function save() { try { localStorage.setItem(LS, JSON.stringify(state)); } catch {} }
function emit() { for (const s of subs) { try { s(state); } catch {} } }

export function onChange(fn) { subs.add(fn); return () => subs.delete(fn); }
export function isRecording() { return state.recording; }
export function sessionInfo() { return { recording: state.recording, startedAt: state.startedAt, count: state.events.length }; }
export function events() { return state.events.slice(); }

export function startSession() { state = { recording: true, startedAt: Date.now(), events: [] }; save(); emit(); }
export function stopSession() { state.recording = false; save(); emit(); }
export function clearSession() { state.events = []; state.startedAt = state.recording ? Date.now() : null; save(); emit(); }

// Record an event {source, kind, severity, title, detail?, id?, lat?, lon?}.
// De-dups a given (source,id) to once per session unless severity rises.
export function record(ev) {
  if (!state.recording) return false;
  const key = `${ev.source}:${ev.id || ev.title}`;
  const prior = state._seen && state._seen[key];
  const rank = { info: 0, warn: 1, alert: 2 };
  if (prior != null && rank[ev.severity || 'info'] <= prior) return false;
  const fix = (ev.lat != null) ? { lat: ev.lat, lon: ev.lon } : currentFix();
  state.events.push({ t: Date.now(), source: ev.source, kind: ev.kind, severity: ev.severity || 'info', title: ev.title, detail: ev.detail || '', id: ev.id || '', lat: fix?.lat, lon: fix?.lon });
  (state._seen ||= {})[key] = rank[ev.severity || 'info'];
  if (state.events.length > 5000) state.events.shift();
  save(); emit();
  return true;
}

// Record + optionally raise a browser notification.
export function notify(ev) {
  const added = record(ev);
  if (added && notifyEnabled && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    try { new Notification(`BLESNc2 · ${ev.title}`, { body: ev.detail || ev.source || '' }); } catch {}
  }
  return added;
}
export async function enableNotifications() {
  if (typeof Notification === 'undefined') return false;
  if (Notification.permission === 'granted') { notifyEnabled = true; return true; }
  if (Notification.permission !== 'denied') { try { notifyEnabled = (await Notification.requestPermission()) === 'granted'; } catch { notifyEnabled = false; } return notifyEnabled; }
  return false;
}
export function setNotify(on) { notifyEnabled = !!on; }
export function notifyOn() { return notifyEnabled; }

export function summary() {
  const by = {};
  for (const e of state.events) by[e.source] = (by[e.source] || 0) + 1;
  const dur = state.startedAt ? Date.now() - state.startedAt : 0;
  return { by, total: state.events.length, durationMs: dur, alerts: state.events.filter((e) => e.severity === 'alert').length };
}

// ---- exports ----
export function exportJSON() { return JSON.stringify({ startedAt: state.startedAt, endedAt: Date.now(), events: state.events }, null, 2); }
export function exportGeoJSON() {
  return JSON.stringify({ type: 'FeatureCollection', features: state.events.filter((e) => e.lat != null && e.lon != null).map((e) => ({
    type: 'Feature', geometry: { type: 'Point', coordinates: [e.lon, e.lat] },
    properties: { time: new Date(e.t).toISOString(), source: e.source, kind: e.kind, title: e.title, detail: e.detail, severity: e.severity },
  })) }, null, 2);
}
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export function exportHTML() {
  const s = summary();
  const rows = state.events.map((e) => `<tr class="sev-${esc(e.severity)}"><td>${new Date(e.t).toLocaleString()}</td><td>${esc(e.source)}</td><td>${esc(e.title)}</td><td>${esc(e.detail)}</td><td>${e.lat != null ? e.lat.toFixed(5) + ', ' + e.lon.toFixed(5) : '—'}</td></tr>`).join('');
  const chips = Object.entries(s.by).map(([k, v]) => `<span class="chip">${esc(k)}: ${v}</span>`).join(' ');
  return `<!doctype html><meta charset=utf-8><title>BLESNc2 session report</title><style>
body{font:14px/1.5 system-ui,sans-serif;background:#0b1118;color:#dbe4ee;margin:0;padding:28px}
h1{margin:0 0 4px;font-size:20px}.sub{color:#8397ad;margin-bottom:18px}
.chip{display:inline-block;background:#152234;border:1px solid #24374d;border-radius:20px;padding:3px 11px;margin:2px;font-size:12px}
table{border-collapse:collapse;width:100%;margin-top:16px;font-size:12.5px}
th,td{text-align:left;padding:7px 10px;border-bottom:1px solid #1b2838}th{color:#8397ad;font-weight:600}
tr.sev-alert td{color:#ff8a8a}tr.sev-warn td:first-child{color:#e0a03e}
.mono{font-family:ui-monospace,monospace}</style>
<h1>BLESNc2 — RF session report</h1>
<div class=sub>${state.startedAt ? new Date(state.startedAt).toLocaleString() : ''} · ${Math.round(s.durationMs / 60000)} min · ${s.total} events · ${s.alerts} alerts</div>
<div>${chips}</div>
<table><thead><tr><th>Time</th><th>Source</th><th>What</th><th>Detail</th><th>Location</th></tr></thead><tbody>${rows}</tbody></table>
<p class=sub style="margin-top:20px">Generated by BLESNc2. Locations are from the recording device's browser GPS.</p>`;
}
