// Sessions — record a whole outing across every detector into one timeline, then
// review + export a shareable report. Turn on recording, run any detector (Flock,
// Sky-Watch, Tag-Sweep, Sentry) and it all lands here, geotagged and timestamped.
import * as ui from '../ui.js';
import { ICON } from '../icons.js';
import * as rec from '../recorder.js';

const SEV = { alert: 'bad', warn: 'warn', info: 'neutral' };
const SRC_ICON = { flock: ICON.camera, drone: ICON.drone, tracker: ICON.tag, sentry: ICON.shield, ghost: ICON.ghost, poison: ICON.ghost };
let ctx = null, off = null, filter = 'all';

export default {
  id: 'sessions',
  title: 'Sessions',
  icon: ICON.clock,
  subtitle: 'Record everything that watched you, review the timeline, export a shareable report.',
  async mount(root, c) {
    ctx = c;
    const host = ui.el('div'); root.append(host);
    const draw = () => render(host);
    off = rec.onChange(draw);
    draw();
  },
  unmount() { try { off?.(); } catch {} off = null; ctx = null; },
};

function render(host) {
  const info = rec.sessionInfo();
  const s = rec.summary();
  ui.clear(host).append(
    controlsCard(info),
    ui.el('div', { style: { height: '16px' } }),
    summaryCard(s, info),
    ui.el('div', { style: { height: '16px' } }),
    timelineCard(host),
  );
}

function controlsCard(info) {
  const recording = info.recording;
  const master = ui.button(recording ? 'Stop recording' : 'Start recording', {
    variant: recording ? 'danger' : 'primary', icon: recording ? ICON.stop : ICON.play,
    onClick: () => (recording ? rec.stopSession() : rec.startSession()),
  });
  const notifyToggle = ui.toggle('Browser alerts', rec.notifyOn(), async (v) => {
    if (v) { const ok = await rec.enableNotifications(); if (!ok) ui.toast('Notifications blocked — allow them in the browser to enable.', 'warn', 5000); }
    else rec.setNotify(false);
  });
  return ui.card('Recorder', { icon: ICON.clock, sub: recording ? 'recording' : 'stopped', actions: master },
    ui.el('div.warn-note', { style: { marginBottom: '12px' } },
      'Start recording, then run any detector — Flock, Sky-Watch, Tag-Sweep, Sentry — and its detections land here, timestamped and (if location is on) geotagged. One radio, so run detectors one at a time; the session aggregates across them.'),
    ui.el('div.row', { style: { gap: '20px', flexWrap: 'wrap', alignItems: 'center' } },
      notifyToggle,
      ui.el('span.btn-ico', { html: ICON.bell, style: { width: '15px', color: rec.notifyOn() ? 'var(--good,#5fd08a)' : 'var(--ink-3,#7a8aa0)' } }),
      recording ? ui.badge('LIVE', 'bad') : null),
  );
}

function summaryCard(s, info) {
  const chips = Object.entries(s.by).map(([k, v]) => ui.el('span.badge.badge-info', { style: { marginRight: '6px' } }, `${k}: ${v}`));
  return ui.card('This session', { icon: ICON.dashboard,
    actions: [
      ui.button('Report', { variant: 'primary', size: 'sm', icon: ICON.download, onClick: () => download('blesnc2-report', rec.exportHTML(), 'text/html', 'html') }),
      ui.button('GeoJSON', { variant: 'ghost', size: 'sm', icon: ICON.download, onClick: () => download('blesnc2-session', rec.exportGeoJSON(), 'application/geo+json', 'geojson') }),
      ui.button('JSON', { variant: 'ghost', size: 'sm', icon: ICON.download, onClick: () => download('blesnc2-session', rec.exportJSON(), 'application/json', 'json') }),
      ui.button('Clear', { variant: 'ghost', size: 'sm', icon: ICON.trash, onClick: () => rec.clearSession() }),
    ] },
    ui.el('div.grid.cols-3', { style: { gap: '12px', marginBottom: chips.length ? '12px' : '0' } },
      ui.stat('Events', String(s.total), { kind: 'accent' }),
      ui.stat('Alerts', String(s.alerts), { kind: s.alerts ? 'warn' : 'good' }),
      ui.stat('Duration', info.startedAt ? fmtDur(s.durationMs) : '—')),
    chips.length ? ui.el('div', {}, ...chips) : ui.el('p.muted', { style: { fontSize: '12.5px' } }, 'No events yet — start recording and run a detector.'),
  );
}

function timelineCard(host) {
  const all = rec.events().slice().reverse();
  const evs = filter === 'all' ? all : all.filter((e) => e.source === filter);
  const sources = [...new Set(rec.events().map((e) => e.source))];
  const chips = ['all', ...sources].map((sname) => ui.el('button.btn.btn-ghost.btn-sm', {
    class: `btn btn-ghost btn-sm${filter === sname ? ' active' : ''}`, style: filter === sname ? { color: 'var(--accent)' } : null,
    onClick: () => { filter = sname; render(host); },
  }, sname));
  return ui.card('Timeline', { icon: ICON.clock, sub: `${evs.length}`, actions: chips },
    ui.table([
      { label: 'Time', width: '92px', cell: (e) => ui.el('span.muted', { style: { fontSize: '11px' } }, new Date(e.t).toLocaleTimeString()) },
      { label: 'Source', width: '96px', cell: (e) => ui.el('span.row', { style: { gap: '6px', alignItems: 'center' } }, ui.el('span.btn-ico', { html: SRC_ICON[e.source] || ICON.info, style: { width: '14px' } }), ui.el('span', { style: { fontSize: '12px' } }, e.source)) },
      { label: 'Event', cell: (e) => ui.el('div', {}, ui.el('div', { style: { fontSize: '13px' } }, e.title), e.detail ? ui.el('div.muted', { style: { fontSize: '11px' } }, e.detail) : null) },
      { label: '', width: '70px', cell: (e) => ui.badge(e.severity, SEV[e.severity]) },
      { label: 'Loc', width: '120px', cell: (e) => e.lat != null ? ui.el('span.mono.muted', { style: { fontSize: '10.5px' } }, `${e.lat.toFixed(4)},${e.lon.toFixed(4)}`) : ui.el('span.muted', {}, '—') },
    ], evs, { empty: rec.isRecording() ? 'Recording — run a detector to capture events.' : 'No events. Start recording, then run a detector.' }),
  );
}

function download(base, text, mime, ext) {
  const d = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  ui.download(`${base}-${d}.${ext}`, new TextEncoder().encode(text), mime);
}
function fmtDur(ms) { const m = Math.floor(ms / 60000), h = Math.floor(m / 60); return h ? `${h}h ${m % 60}m` : `${m}m`; }
