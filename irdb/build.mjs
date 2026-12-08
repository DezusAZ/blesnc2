// Build the IR Remote DB served at /blesnc2/irdb/ from a Flipper-IRDB checkout.
//   node irdb/build.mjs <src-dir> <out-dir> [commit] [commit-date]
// Writes <out>/index.json (compact search index) and <out>/f/<id>.ir (each remote,
// byte-for-byte). Every file is parsed with the SAME lenient parser + one-frame size
// check the browser uses (app/js/ir_lib.js), so the "N/M sendable" counts shown in
// the UI are exactly what the Nano can transmit. Ids are a hash of the repo path,
// so they stay stable across rebuilds.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { parseIrText, fitForNano } from '../app/js/ir_lib.js';
import { describePath, INDEX_VERSION, UPSTREAM, F_CONVERTED } from '../app/js/panels/irdb_lib.js';

const [src, out, commit = '', commitDate = ''] = process.argv.slice(2);
if (!src || !out) { console.error('usage: node irdb/build.mjs <src> <out> [commit] [date]'); process.exit(2); }

function* walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (e.isFile() && /\.ir$/i.test(e.name)) yield p;
  }
}

const tmp = out + '.tmp';
fs.rmSync(tmp, { recursive: true, force: true });
fs.mkdirSync(path.join(tmp, 'f'), { recursive: true });

const cats = [], catIdx = new Map();
const rows = [], seen = new Map();
const stats = { files: 0, empty: 0, buttons: 0, sendable: 0, reasons: {} };

for (const abs of walk(src)) {
  const rel = path.relative(src, abs).split(path.sep).join('/');
  stats.files++;
  const text = fs.readFileSync(abs, 'utf8');
  const { buttons } = parseIrText(text, { lenient: true });
  if (!buttons.length) { stats.empty++; continue; }
  let sendable = 0;
  for (const b of buttons) {
    const fit = b.capture ? fitForNano(b.capture) : { ok: false, reason: b.error };
    if (fit.ok) { sendable++; if (fit.trimmed) stats.trimmed = (stats.trimmed || 0) + 1; }
    else {
      const why = /too long/.test(fit.reason) ? 'raw too long for one frame'
        : /unsupported IR protocol '([^']+)'/.test(fit.reason) ? `unsupported protocol ${fit.reason.match(/'([^']+)'/)[1]}`
        : 'malformed button';
      stats.reasons[why] = (stats.reasons[why] || 0) + 1;
    }
  }
  stats.buttons += buttons.length; stats.sendable += sendable;

  const id = crypto.createHash('sha1').update(rel).digest('hex').slice(0, 12);
  if (seen.has(id)) throw new Error(`id collision ${id}: ${seen.get(id)} vs ${rel}`);
  seen.set(id, rel);

  const m = describePath(rel);
  if (!catIdx.has(m.category)) { catIdx.set(m.category, cats.length); cats.push(m.category); }
  rows.push([id, catIdx.get(m.category), m.brand, m.model, m.converted ? F_CONVERTED : 0, buttons.length, sendable, rel]);
  fs.writeFileSync(path.join(tmp, 'f', id + '.ir'), text);
}

const index = {
  v: INDEX_VERSION,
  source: { ...UPSTREAM, commit, date: commitDate },
  built: new Date().toISOString(),
  stats: { remotes: rows.length, buttons: stats.buttons, sendable: stats.sendable },
  cats, rows,
};
fs.writeFileSync(path.join(tmp, 'index.json'), JSON.stringify(index));
fs.rmSync(out, { recursive: true, force: true });
fs.renameSync(tmp, out);

const pct = (a, b) => (100 * a / b).toFixed(1) + '%';
console.log(`IRDB ${commit || '(no commit)'} ${commitDate}`);
console.log(`  files ${stats.files} → remotes ${rows.length} (empty/unparseable ${stats.empty})`);
console.log(`  buttons ${stats.buttons}, sendable on the Nano ${stats.sendable} (${pct(stats.sendable, stats.buttons)}; ${stats.trimmed || 0} via lossless repeat-trim)`);
for (const [k, v] of Object.entries(stats.reasons).sort((a, b) => b[1] - a[1])) console.log(`    not sendable: ${k} — ${v}`);
console.log(`  index.json ${(fs.statSync(path.join(out, 'index.json')).size / 1024).toFixed(0)} KB, ${cats.length} categories`);
