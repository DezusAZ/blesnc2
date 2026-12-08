// Verify IR Remote DB helpers: path → metadata, index decoding, search ranking.
// If a built database exists (irdb/dist, made by irdb/update.sh) also check its
// integrity: every indexed remote has a file and its sendable count is reproducible.
import assert from 'node:assert';
import fs from 'node:fs';
import { describePath, decodeIndex, search, categoryCounts, isPowerName, tokens, INDEX_VERSION, F_CONVERTED } from '../app/js/panels/irdb_lib.js';
import { parseIrText, fitForNano } from '../app/js/ir_lib.js';

let pass = 0, fail = 0;
const test = (n, fn) => { try { fn(); console.log(`  ok   ${n}`); pass++; } catch (e) { console.log(`  FAIL ${n}\n       ${e.message}`); fail++; } };

test('describePath: curated Category/Brand/Model', () => {
  assert.deepStrictEqual(describePath('TVs/Samsung/Samsung_BN59-01315J.ir'),
    { category: 'TVs', brand: 'Samsung', model: 'Samsung BN59-01315J', converted: false, source: 'curated' });
  assert.strictEqual(describePath('Projectors/Sony/Sony RM-PJ30/Sony RM-PJ30 ID-3.ir').model, 'Sony RM-PJ30 / Sony RM-PJ30 ID-3');
});
test('describePath: brandless curated file', () => {
  const m = describePath('Fans/Generic_Floor_Fan.ir');
  assert.strictEqual(m.category, 'Fans'); assert.strictEqual(m.brand, ''); assert.strictEqual(m.model, 'Generic Floor Fan');
});
test('describePath: converted CSV / Pronto skip the letter bucket', () => {
  assert.deepStrictEqual(describePath('_Converted_/CSV/K/Kensington/iPod_Dock/51_170.ir'),
    { category: 'Converted (CSV)', brand: 'Kensington', model: 'iPod Dock / 51 170', converted: true, source: 'CSV' });
  const p = describePath('_Converted_/Pronto/R/Roku/XS.ir');
  assert.strictEqual(p.category, 'Converted (Pronto)'); assert.strictEqual(p.brand, 'Roku'); assert.strictEqual(p.model, 'XS');
  const o = describePath('_Converted_/Other/Maranz/Marantz_main_zone.ir');
  assert.strictEqual(o.brand, 'Maranz'); assert.strictEqual(o.category, 'Converted (Other)');
});

const idx = {
  v: INDEX_VERSION, cats: ['TVs', 'Fans', 'Converted (CSV)'],
  rows: [
    ['a1', 0, 'Samsung', 'Samsung BN59', 0, 30, 30, 'TVs/Samsung/Samsung_BN59.ir'],
    ['a2', 0, 'LG', 'LG 42LB', 0, 20, 18, 'TVs/LG/LG_42LB.ir'],
    ['a3', 1, 'Dyson', 'Dyson AM04', 0, 10, 10, 'Fans/Dyson/Dyson_AM04.ir'],
    ['a4', 2, 'Samsung', 'TV / 7 0', F_CONVERTED, 25, 25, '_Converted_/CSV/S/Samsung/TV/7_0.ir'],
    ['a5', 0, 'Samsonite', 'Odd TV', 0, 5, 5, 'TVs/Samsonite/Odd.ir'],
  ],
};
const rows = decodeIndex(idx);

test('decodeIndex builds titles without repeating the brand', () => {
  assert.strictEqual(rows[0].title, 'Samsung BN59');
  assert.strictEqual(rows[3].title, 'Samsung TV / 7 0');
  assert.ok(rows[3].converted);
  assert.throws(() => decodeIndex({ v: 99, rows: [], cats: [] }), /unrecognised/);
});
test('search: every token must match (AND)', () => {
  assert.deepStrictEqual(search(rows, 'samsung tv').map((r) => r.id).sort(), ['a1', 'a4']);
  assert.deepStrictEqual(search(rows, 'dyson tv'), []);
});
test('search: exact brand beats a prefix brand; curated beats converted', () => {
  const ids = search(rows, 'samsung').map((r) => r.id);
  assert.strictEqual(ids[0], 'a1', 'curated Samsung first');
  assert.ok(ids.indexOf('a4') < ids.indexOf('a5') || !ids.includes('a5'), 'exact-brand converted Samsung outranks "Samsonite"');
  assert.ok(!ids.includes('a5'), '"samsung" is not a substring of Samsonite');
  const sam = search(rows, 'sams').map((r) => r.id);
  assert.ok(sam.includes('a5') && sam.indexOf('a1') < sam.indexOf('a4'));
});
test('search: category + source filters, empty query lists by name', () => {
  assert.deepStrictEqual(search(rows, '', { category: 'Fans' }).map((r) => r.id), ['a3']);
  assert.ok(search(rows, 'samsung', { source: 'curated' }).every((r) => !r.converted));
  assert.ok(search(rows, 'samsung', { source: 'converted' }).every((r) => r.converted));
  assert.strictEqual(search(rows, '').at(-1).id, 'a4', 'converted listed last');
});
test('search: sendableOnly drops remotes with nothing the Nano can send', () => {
  const r2 = decodeIndex({ ...idx, rows: [...idx.rows, ['z9', 0, 'LG', 'LG AC Pronto', 0, 12, 0, 'TVs/LG/x.ir']] });
  assert.ok(search(r2, 'lg').some((r) => r.id === 'z9'));
  assert.ok(!search(r2, 'lg', { sendableOnly: true }).some((r) => r.id === 'z9'));
});
test('tokens normalise punctuation and case', () => {
  assert.deepStrictEqual(tokens('  BN59-01315J (Samsung)_tv '), ['bn59', '01315j', 'samsung', 'tv']);
});
test('categoryCounts: curated first, largest first', () => {
  assert.deepStrictEqual(categoryCounts(rows).map((c) => c.name), ['TVs', 'Fans', 'Converted (CSV)']);
});
test('isPowerName', () => {
  for (const n of ['Power', 'POWER', 'Power_on', 'On_Off', 'pwr']) assert.ok(isPowerName(n), n);
  for (const n of ['Vol_up', 'Mute', 'Input']) assert.ok(!isPowerName(n), n);
});

// ---- real database integrity (only when built) ----
const DIST = new URL('../irdb/dist/', import.meta.url);
if (fs.existsSync(new URL('index.json', DIST))) {
  const json = JSON.parse(fs.readFileSync(new URL('index.json', DIST)));
  const real = decodeIndex(json);
  test(`built DB: ${real.length} remotes, every indexed file exists`, () => {
    assert.ok(real.length > 1000);
    const missing = real.filter((r) => !fs.existsSync(new URL(`f/${r.id}.ir`, DIST)));
    assert.strictEqual(missing.length, 0, `missing: ${missing.slice(0, 3).map((r) => r.id)}`);
    assert.strictEqual(new Set(real.map((r) => r.id)).size, real.length, 'ids unique');
  });
  test('built DB: sendable counts reproduce from the files (sample of 300)', () => {
    const step = Math.max(1, Math.floor(real.length / 300));
    for (let i = 0; i < real.length; i += step) {
      const r = real[i];
      const { buttons } = parseIrText(fs.readFileSync(new URL(`f/${r.id}.ir`, DIST), 'utf8'), { lenient: true });
      const ok = buttons.filter((b) => b.capture && fitForNano(b.capture).ok).length;
      assert.deepStrictEqual([buttons.length, ok], [r.buttons, r.sendable], r.path);
    }
  });
  test('built DB: common searches find the right things', () => {
    assert.match(search(real, 'dyson fan')[0].title, /Dyson/);
    assert.match(search(real, 'samsung tv')[0].category, /TVs/);
    assert.ok(search(real, 'roku').length > 5);
  });
} else {
  console.log('  (skip) no irdb/dist — run irdb/update.sh to include real-data checks');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
