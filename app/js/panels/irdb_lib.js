// Pure helpers for the IR Remote DB: turn a Flipper-IRDB file path into display
// metadata (used by the index builder), decode the compact index, and rank search
// results (used by the panel). DOM-free so Node tests and the builder share it.

export const INDEX_VERSION = 1;
export const UPSTREAM = { repo: 'Lucaslhm/Flipper-IRDB', url: 'https://github.com/Lucaslhm/Flipper-IRDB', license: 'CC0-1.0' };
export const CONVERTED_SOURCES = { CSV: 'CSV', IR_Plus: 'IR Plus', Pronto: 'Pronto', Other: 'Other' };

const pretty = (s) => String(s || '').replace(/\.ir$/i, '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();

// rel: path inside the repo, e.g. "TVs/Samsung/Samsung_BN59-01315J.ir" or
// "_Converted_/CSV/K/Kensington/iPod_Dock/51_170.ir".
// → { category, brand, model, converted, source }
export function describePath(rel) {
  const parts = String(rel).split('/').filter(Boolean);
  if (parts[0] === '_Converted_') {
    const src = parts[1] || '';
    const known = CONVERTED_SOURCES[src];
    if (!known) return { category: 'Converted', brand: '', model: pretty(parts.slice(1).join(' / ')), converted: true, source: 'converted' };
    // CSV / IR_Plus / Pronto are bucketed by first letter: <src>/<A-Z>/<Brand>/...
    const lettered = src !== 'Other' && /^[A-Z0-9#]$/i.test(parts[2] || '') && parts.length > 4;
    const b = lettered ? 3 : 2;
    return {
      category: `Converted (${known})`,
      brand: pretty(parts[b] || ''),
      model: pretty(parts.slice(b + 1).join(' / ')) || pretty(parts[b] || ''),
      converted: true,
      source: known,
    };
  }
  const category = pretty(parts[0] || 'Other');
  if (parts.length >= 3) return { category, brand: pretty(parts[1]), model: pretty(parts.slice(2).join(' / ')), converted: false, source: 'curated' };
  return { category, brand: '', model: pretty(parts[1] || parts[0]), converted: false, source: 'curated' };
}

// Compact index rows: [id, catIdx, brand, model, flags, buttons, sendable, path]
export const F_CONVERTED = 1;
export function decodeIndex(json) {
  if (!json || json.v !== INDEX_VERSION || !Array.isArray(json.rows) || !Array.isArray(json.cats)) throw new Error('unrecognised IR index');
  return json.rows.map(([id, ci, brand, model, flags, buttons, sendable, path]) => {
    const category = json.cats[ci] || 'Other';
    const r = { id, category, brand, model, converted: !!(flags & F_CONVERTED), buttons, sendable, path };
    r.title = brand && !norm(model).startsWith(norm(brand)) ? `${brand} ${model}` : (model || brand);
    r.hay = ' ' + norm(`${brand} ${model} ${category} ${path}`) + ' ';
    r.brandN = norm(brand);
    return r;
  });
}

export const norm = (s) => String(s || '').toLowerCase().replace(/[_\-/.,()[\]#+&:'"]+/g, ' ').replace(/\s+/g, ' ').trim();
export const tokens = (q) => norm(q).split(' ').filter(Boolean);

// Score one row for the query tokens (all must match). Word-start matches beat
// mid-word ones, brand matches beat the rest, hand-curated files beat converted.
export function scoreRow(r, toks) {
  let s = 0;
  for (const t of toks) {
    const i = r.hay.indexOf(t);
    if (i < 0) return -1;
    const wordStart = r.hay[i - 1] === ' ';
    s += wordStart ? 3 : 1;
    if (r.brandN === t) s += 6;
    else if ((' ' + r.brandN).includes(' ' + t)) s += 3;
  }
  if (!r.converted) s += 4;
  if (r.buttons) s += 2 * (r.sendable / r.buttons);
  return s;
}

// Filter + rank. opts: { category?, source?: 'all'|'curated'|'converted', sendableOnly? }
export function search(rows, query, opts = {}) {
  const toks = tokens(query);
  const pool = rows.filter((r) =>
    (!opts.sendableOnly || r.sendable > 0)
    && (!opts.category || r.category === opts.category)
    && (opts.source !== 'curated' || !r.converted)
    && (opts.source !== 'converted' || r.converted));
  if (!toks.length) return pool.slice().sort(byName);
  const out = [];
  for (const r of pool) { const s = scoreRow(r, toks); if (s >= 0) out.push([s, r]); }
  out.sort((a, b) => b[0] - a[0] || byName(a[1], b[1]));
  return out.map((x) => x[1]);
}
const byName = (a, b) => (a.converted - b.converted) || a.category.localeCompare(b.category) || a.title.localeCompare(b.title);

// Category list with counts, hand-curated categories first (largest first).
export function categoryCounts(rows) {
  const m = new Map();
  for (const r of rows) m.set(r.category, (m.get(r.category) || 0) + 1);
  return [...m.entries()].map(([name, count]) => ({ name, count, converted: name.startsWith('Converted') }))
    .sort((a, b) => (a.converted - b.converted) || b.count - a.count || a.name.localeCompare(b.name));
}

// Buttons people reach for first get highlighted.
export const isPowerName = (n) => /^(power|pwr|on[ _]?off|power[ _]?(on|off|toggle))$/i.test(String(n).trim()) || /\bpower\b/i.test(String(n));
