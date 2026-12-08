// Inline SVG icon set (stroke = currentColor). Keeps the app self-contained.
const s = (p, extra = '') => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" ${extra}>${p}</svg>`;

export const ICON = {
  dashboard: s('<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>'),
  wifi: s('<path d="M5 12.5a10 10 0 0 1 14 0"/><path d="M8.5 16a5 5 0 0 1 7 0"/><circle cx="12" cy="19" r="1" fill="currentColor" stroke="none"/><path d="M2 9a15 15 0 0 1 20 0"/>'),
  bluetooth: s('<path d="M7 8l10 8-5 4V4l5 4-10 8"/>'),
  remote: s('<rect x="7" y="2.5" width="10" height="19" rx="3"/><circle cx="12" cy="7" r="1.6"/><path d="M10 11.5h.01M14 11.5h.01M10 14.5h.01M14 14.5h.01M10 17.5h.01M14 17.5h.01"/>'),
  ir: s('<circle cx="12" cy="12" r="2.2"/><path d="M7 7a7 7 0 0 0 0 10M17 7a7 7 0 0 1 0 10M4.5 4.5a11 11 0 0 0 0 15M19.5 4.5a11 11 0 0 1 0 15"/>'),
  hid: s('<rect x="2.5" y="6" width="19" height="12" rx="2"/><path d="M6 10h.01M9 10h.01M12 10h.01M15 10h.01M18 10h.01M7.5 14h9"/>'),
  files: s('<path d="M14 3v5h5"/><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>'),
  ghost: s('<path d="M5 21V10a7 7 0 0 1 14 0v11l-3-2-2 2-2-2-2 2-3-2z"/><circle cx="9.3" cy="11" r="1" fill="currentColor" stroke="none"/><circle cx="14.7" cy="11" r="1" fill="currentColor" stroke="none"/>'),
  gear: s('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.5-1 1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V9a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z"/>'),
  screen: s('<rect x="2.5" y="4" width="19" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>'),
  camera: s('<path d="M2 8a2 2 0 0 1 2-2h2l1.2-1.8A1 1 0 0 1 8 4h4.5a1 1 0 0 1 .8.4L14 6h4a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z"/><circle cx="11" cy="12.5" r="3.2"/><path d="M20 9l2-1v7l-2-1"/>'),
  drone: s('<circle cx="5" cy="5" r="2.1"/><circle cx="19" cy="5" r="2.1"/><circle cx="5" cy="19" r="2.1"/><circle cx="19" cy="19" r="2.1"/><path d="M6.6 6.6 10 10m4 0 3.4-3.4M6.6 17.4 10 14m4 0 3.4 3.4"/><rect x="9.4" y="9.4" width="5.2" height="5.2" rx="1"/>'),
  pin: s('<path d="M12 21s7-6.3 7-11a7 7 0 1 0-14 0c0 4.7 7 11 7 11z"/><circle cx="12" cy="10" r="2.5"/>'),
  tag: s('<path d="M20.6 13.4 12 22l-9-9V3h10l7.6 7.6a2 2 0 0 1 0 2.8z"/><circle cx="7.5" cy="7.5" r="1.5" fill="currentColor" stroke="none"/>'),
  shield: s('<path d="M12 3 5 6v5c0 4.5 3 8.2 7 10 4-1.8 7-5.5 7-10V6z"/><path d="M9 12l2 2 4-4"/>'),
  clock: s('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>'),
  bell: s('<path d="M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/>'),
  plug: s('<path d="M9 2v6M15 2v6M7 8h10v3a5 5 0 0 1-10 0zM12 16v6"/>'),
  refresh: s('<path d="M21 12a9 9 0 1 1-2.6-6.4M21 3v5h-5"/>'),
  play: s('<path d="M6 4l14 8-14 8z" fill="currentColor" stroke="none"/>'),
  stop: s('<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none"/>'),
  download: s('<path d="M12 3v12m0 0l-4-4m4 4l4-4M4 21h16"/>'),
  upload: s('<path d="M12 21V9m0 0L8 13m4-4l4 4M4 3h16"/>'),
  copy: s('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>'),
  trash: s('<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>'),
  search: s('<circle cx="11" cy="11" r="7"/><path d="M21 21l-4-4"/>'),
  chip: s('<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3"/>'),
  target: s('<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/>'),
  broadcast: s('<circle cx="12" cy="12" r="2.2"/><path d="M8 8a6 6 0 0 0 0 8M16 8a6 6 0 0 1 0 8M5 5a10 10 0 0 0 0 14M19 5a10 10 0 0 1 0 14"/>'),
  bolt: s('<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>'),
  power: s('<path d="M12 3v9M6.4 6.4a8 8 0 1 0 11.2 0"/>'),
  keyboard: s('<rect x="2.5" y="6" width="19" height="12" rx="2"/><path d="M6 10h.01M9.5 10h.01M13 10h.01M16.5 10h.01M6 14h.01M8 14h8"/>'),
  send: s('<path d="M22 2L11 13M22 2l-7 20-4-9-9-4z"/>'),
  x: s('<path d="M6 6l12 12M18 6L6 18"/>'),
  check: s('<path d="M20 6L9 17l-5-5"/>'),
  info: s('<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>'),
  link: s('<path d="M9 15l6-6M10.5 6.5l1-1a4 4 0 0 1 6 6l-1 1M13.5 17.5l-1 1a4 4 0 0 1-6-6l1-1"/>'),
  shark: `<svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg">
    <defs><linearGradient id="sg" x1="0" y1="0" x2="64" y2="64">
      <stop offset="0" stop-color="#22d3ee"/><stop offset="1" stop-color="#38bdf8"/></linearGradient></defs>
    <path d="M6 30c8-2 14-10 30-10 10 0 18 5 22 12-4 1-8 1-11 0 2 3 3 6 3 9-4-1-7-3-9-6-1 4-4 7-8 9 0-3-1-6-3-8-3 3-9 5-15 4 3-2 5-5 6-8-6 1-11 0-15-4 0 0 5-1 8-3-4-1-8-4-11-8 0 0 4 2 8 2-1-2-1-4-1-6 3 3 6 5 10 6-1-2-2-4-2-6 3 3 6 5 10 6z" fill="url(#sg)"/>
    <circle cx="20" cy="27" r="2" fill="#04121a"/>
  </svg>`,
};
