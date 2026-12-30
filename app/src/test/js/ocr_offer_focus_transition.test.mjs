import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { parseOcrTablePayload } from '../../main/assets/ocr_table_parser.js';
import {
  FOCUS_STORAGE_KEYS,
  extractFocusOfferEntries,
  extractFocusOfferEntriesFromSheets,
  compareFocusTransitions,
  buildFocusTransitionWorkbookSheets,
  buildFocusTransitionShareText,
  inferFocusPeriodLabel
} from '../../main/assets/focus_transition.js';
import {
  buildOfferGroups,
  compareOfferItems,
  parseOfferInstruction
} from '../../main/assets/offer_manager_helpers.js';
import { detectBulkColumns, evaluateBulkRows } from '../../main/assets/bulk_excel.js';
import { buildXlsxBytes } from '../../main/assets/xlsx.js';

const ROOT = path.resolve(import.meta.dirname, '../../../..');
const readAsset = name => fs.readFileSync(path.join(ROOT, 'app/src/main/assets', name), 'utf8');

function mkLine(text, l, t, r, b) {
  const words = text.split(/\s+/).filter(Boolean);
  const w = Math.max(1, r - l);
  const per = w / Math.max(1, words.length);
  return {
    text,
    box: [l, t, r, b],
    elements: words.map((wd, i) => ({
      text: wd,
      box: [Math.round(l + i * per), t, Math.round(l + (i + 1) * per), b]
    }))
  };
}

function shuffleDeterministic(arr, seed = 42) {
  const out = [...arr];
  let s = seed;
  for (let i = out.length - 1; i > 0; i--) {
    s = (s * 1664525 + 1013904223) >>> 0;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// Exact 17 rows from the attached Patan Oil Rate 29-12-2026 image
const PATAN_ROWS = [
  ['FORTUNE KACHIGHANI PUREMUS JAR-5 lt', '002004658', '1400', '1125'],
  ['FORTUNE KACHIGHANI PUREMUS OIL BOTTLE-1 lt', '002004657', '270', '225'],
  ['FORTUNE KACHIGHANI PUREMUS-500 ml', '002915846', '129', '118'],
  ['FORTUNE SOYA HEALTH OIL TIN-15 kg', '002008265', '3350', '2475'],
  ['FORTUNE SOYAHEALTYH JAR-5 lt', '002890600', '1035', '845'],
  ['FORTUNE SUNFLOWER JAR-15 lt', '002010876', '3650', '2560'],
  ['FORTUNE SUNFLOWER TIN-15 lt', '002019422', '3200', '2530'],
  ['FORTUNE SUNLIGHT SUNFLOWER-1 lt', '002005585', '250', '169'],
  ['GULAB COLD FRESH GROUNDNUT OIL-15 kg', '013009248', '6900', '3699'],
  ['GULAB COTTONSEED OIL-15 kg', '002006424', '3615', '2449'],
  ['GULAB GROUNDNUT COLD OIL-5 lt', '013002802', '2050', '1395'],
  ['GULAB SOYABEAN OIL-15 kg', '013002646', '3465', '2370'],
  ['GULAB SOYABEAN OIL-5 lt', '013002645', '1085', '749'],
  ['KAMDA REFIND SOYABEAN OIL-15 kg', '013007159', '2956', '2299'],
  ['KAMDA REFIND SOYABEAN OIL-5 lt', '013007160', '956', '770'],
  ['RANI GOLD GROUNDNUT OIL-5 lt', '002004714', '1225', '970'],
  ['TIRUPATI COTTONSEED OIL-5 lt', '002010873', '1048', '805']
];

function buildPatanLayout({ shuffled = false, reorderCols = false } = {}) {
  const blocks = [];
  // Yellow banner heading
  blocks.push({ text: 'Patan Oil Rate 29-12-2026', box: [220, 12, 740, 48], lines: [mkLine('Patan Oil Rate 29-12-2026', 220, 12, 740, 48)] });

  // Column x-ranges: default [ITEM NAME, CODE, MRP, NEW/SP] or reordered [CODE, NEW/SP, MRP, ITEM NAME]
  const cols = reorderCols
    ? { code: [10, 130], sp: [145, 225], mrp: [240, 320], name: [340, 880] }
    : { name: [10, 560], code: [590, 720], mrp: [745, 825], sp: [850, 930] };

  // Wrapped 2-line header: NEW directly above SP
  const hdrLines = [
    mkLine('ITEM NAME', cols.name[0], 78, cols.name[0] + 150, 102),
    mkLine('CODE', cols.code[0], 78, cols.code[0] + 80, 102),
    mkLine('MRP', cols.mrp[0], 78, cols.mrp[0] + 60, 102),
    mkLine('NEW', cols.sp[0], 66, cols.sp[0] + 65, 88),
    mkLine('SP', cols.sp[0] + 10, 92, cols.sp[0] + 45, 114)
  ];

  const dataLines = [];
  PATAN_ROWS.forEach(([name, code, mrp, sp], idx) => {
    const top = 128 + idx * 32;
    const bot = top + 22;
    dataLines.push(mkLine(name, cols.name[0], top, Math.min(cols.name[1], cols.name[0] + name.length * 9), bot));
    dataLines.push(mkLine(code, cols.code[0], top, cols.code[1] - 6, bot));
    dataLines.push(mkLine(mrp, cols.mrp[0] + 4, top, cols.mrp[1] - 6, bot));
    dataLines.push(mkLine(sp, cols.sp[0] + 4, top, cols.sp[1] - 6, bot));
  });

  const allLines = [...hdrLines, ...dataLines];
  const ordered = shuffled ? shuffleDeterministic(allLines, 20261230) : allLines;
  for (const ln of ordered) {
    blocks.push({ text: ln.text, box: ln.box, lines: [ln] });
  }
  return { width: 960, height: 700, rotation: 0, text: ordered.map(l => l.text).join('\n'), blocks };
}

test('Table-aware OCR parses 17-row Patan Oil Rate table with wrapped NEW/SP header, shuffled fragments, and reordered columns', () => {
  for (const variant of [
    { label: 'normal', shuffled: false, reorderCols: false },
    { label: 'shuffled', shuffled: true, reorderCols: false },
    { label: 'reordered+shuffled', shuffled: true, reorderCols: true }
  ]) {
    const parsed = parseOcrTablePayload(buildPatanLayout(variant));
    assert.equal(parsed.headerDetected, true, variant.label);
    assert.equal(parsed.detectedDate, '2026-12-29', variant.label);
    assert.equal(parsed.items.length, 17, `${variant.label}: expected 17 exact rows`);

    for (let i = 0; i < PATAN_ROWS.length; i++) {
      const [expName, expCode, expMrp, expSp] = PATAN_ROWS[i];
      const row = parsed.items[i];
      assert.equal(row.code, expCode, `${variant.label} row ${i}`);
      assert.equal(row.name, expName, `${variant.label} row ${i}`);
      assert.equal(row.mrp, expMrp, `${variant.label} row ${i}`);
      assert.equal(row.retail, expSp, `${variant.label} row ${i}`);
      assert.equal(row.needsReview, false, `${variant.label} row ${i} should not need review`);
    }

    // Never turn banner or lone prices into products
    assert.ok(!parsed.items.some(x => /PATAN OIL RATE/i.test(x.name)));
    assert.ok(!parsed.items.some(x => /^\d+$/.test(x.name)));
  }

  // Plug extracted OCR rows straight into FILE TO BOARDS evaluator
  const ocrParsed = parseOcrTablePayload(buildPatanLayout({ shuffled: true }));
  const sheetRows = [
    ['CODE', 'ITEM NAME', 'MRP', 'NEW SP', 'OFFER', 'REVIEW NOTE'],
    ...ocrParsed.items.map(it => [it.code, it.name, it.mrp, it.retail, it.offer, it.reviewReason || ''])
  ];
  const det = detectBulkColumns(sheetRows);
  assert.ok(det.mapping.sp >= 0, 'NEW SP header must map cleanly in FILE TO BOARDS');
  const products = {};
  const lookups = {};
  for (const [name, code, mrp, sp] of PATAN_ROWS) {
    products[code] = { code, name, mrp, retail: sp, cost: String(Number(sp) - 20), main: 'CORE' };
    lookups[code] = [code];
  }
  const evaluated = evaluateBulkRows(sheetRows, det.headerRowIndex, det.mapping, { master: { products, lookups }, permanent: [], focus: [], overrides: {} });
  assert.equal(evaluated.length, 17);
  assert.equal(evaluated.filter(r => r.status === 'READY').length, 17);
  assert.equal(evaluated.filter(r => r.status !== 'READY').length, 0);
});

test('Table-aware OCR parses single-row Excel screen photo with toolbar noise and 61/- RS OFF', () => {
  const layout = {
    width: 1200,
    height: 720,
    rotation: 0,
    text: '',
    blocks: [
      // Excel ribbon toolbar noise
      { text: 'Calibri Wrap Text General Format Conversion Orientation Merge', box: [120, 10, 1120, 46], lines: [mkLine('Calibri', 130, 14, 210, 38), mkLine('Wrap Text', 720, 14, 830, 38), mkLine('General', 870, 14, 960, 38), mkLine('Format Conversion', 1000, 14, 1150, 38)] },
      { text: 'C9 fx', box: [10, 82, 220, 106], lines: [mkLine('C9', 15, 84, 48, 104), mkLine('fx', 165, 84, 195, 104)] },
      // Column letters B..I
      { text: 'B C D E F G H I', box: [50, 128, 1140, 152], lines: [mkLine('B', 60, 130, 80, 150), mkLine('C', 280, 130, 300, 150), mkLine('D', 540, 130, 560, 150), mkLine('E', 680, 130, 700, 150), mkLine('F', 790, 130, 810, 150), mkLine('G', 900, 130, 920, 150), mkLine('H', 1020, 130, 1040, 150), mkLine('I', 1120, 130, 1140, 150)] },
      // Table headers
      { text: 'ITEM NAME', box: [230, 188, 365, 212], lines: [mkLine('ITEM NAME', 230, 188, 365, 212)] },
      { text: 'CODE', box: [520, 188, 595, 212], lines: [mkLine('CODE', 520, 188, 595, 212)] },
      { text: 'COST', box: [655, 188, 725, 212], lines: [mkLine('COST', 655, 188, 725, 212)] },
      { text: 'MRP', box: [770, 188, 830, 212], lines: [mkLine('MRP', 770, 188, 830, 212)] },
      { text: 'RETAIL', box: [870, 188, 955, 212], lines: [mkLine('RETAIL', 870, 188, 955, 212)] },
      { text: 'OFFER', box: [995, 188, 1075, 212], lines: [mkLine('OFFER', 995, 188, 1075, 212)] },
      // Single product row
      { text: 'GODREJ AIR FRESH POCKET PACK OF 4-40 g', box: [120, 238, 492, 262], lines: [mkLine('GODREJ AIR FRESH POCKET PACK OF 4-40 g', 120, 238, 492, 262)] },
      { text: '002003874', box: [515, 238, 622, 262], lines: [mkLine('002003874', 515, 238, 622, 262)] },
      { text: '186.66', box: [655, 238, 725, 262], lines: [mkLine('186.66', 655, 238, 725, 262)] },
      { text: '260', box: [780, 238, 825, 262], lines: [mkLine('260', 780, 238, 825, 262)] },
      { text: '199', box: [890, 238, 935, 262], lines: [mkLine('199', 890, 238, 935, 262)] },
      { text: '61/- RS OFF', box: [975, 238, 1098, 262], lines: [mkLine('61/- RS OFF', 975, 238, 1098, 262)] }
    ]
  };
  const parsed = parseOcrTablePayload(layout);
  assert.equal(parsed.headerDetected, true);
  assert.equal(parsed.items.length, 1);
  const row = parsed.items[0];
  assert.equal(row.name, 'GODREJ AIR FRESH POCKET PACK OF 4-40 g');
  assert.equal(row.code, '002003874');
  assert.equal(row.cost, '186.66');
  assert.equal(row.mrp, '260');
  assert.equal(row.retail, '199');
  assert.equal(row.offer, '61/- RS OFF');
  assert.equal(row.needsReview, false);

  const instr = parseOfferInstruction(row.offer);
  assert.equal(instr.ok, true);
  assert.equal(instr.kind, 'rupee_off');
  assert.equal(instr.offCents, 6100);
});

test('FILE TO BOARDS preserves genuine manual NON-CORE rows while keeping OCR-uncertain rows in REVIEW', () => {
  const rows = [
    ['CODE', 'ITEM NAME', 'MRP', 'NEW SP', 'OFFER', 'REVIEW NOTE'],
    ['', 'GIFT HAMPER PACK', '499', '299', '', ''],
    ['', 'BROKEN OCR FRAGMENT', '', '149', '', 'Missing product CODE']
  ];
  const det = detectBulkColumns(rows);
  const out = evaluateBulkRows(rows, det.headerRowIndex, det.mapping, { master: { products: {} }, permanent: [], focus: [], overrides: {} });
  assert.equal(out.length, 2);
  assert.equal(out[0].status, 'READY');
  assert.equal(out[0].isManual, true);
  assert.equal(out[0].section, 'NONCORE');
  assert.equal(out[1].status, 'REVIEW');
  assert.notEqual(out[1].status, 'READY');
});

test('Offer Manager auto FOCUS sync uses snapshot offer SP, keeps single groups, separates deletable saved offers, and formats unmatched required SP', () => {
  const stockProducts = {
    '002004658': { code: '002004658', name: 'FORTUNE OIL 5 LT', mrp: '1400', retail: '1200', cost: '1100', main: 'CORE' },
    '013011792': { code: '013011792', name: 'SHOPPING BAG HESSIAN CODE-1', mrp: '199', retail: '129', cost: '100', main: 'NON-CORE' }
  };
  const ctx = {
    master: {
      products: stockProducts,
      lookups: { '002004658': ['002004658'], '013011792': ['013011792'] }
    },
    importedAt: Date.parse('2026-12-30T10:00:00Z'),
    focus: ['002004658'],
    nonCoreFocus: ['013011792'],
    monthlyFile: 'CORE_JAN_2027.xlsx',
    nonCoreFocusFile: 'NONCORE_JAN_2027.xlsx'
  };
  const focusSnapshots = {
    core: {
      sourceType: 'CORE', fileName: 'CORE_JAN_2027.xlsx', periodLabel: 'January 2027', hasOfferSp: true,
      items: [{ code: '002004658', name: 'FORTUNE OIL 5 LT', sp: '1125', spCents: 112500, mrp: '1400', offer: '' }],
      issues: []
    },
    noncore: {
      sourceType: 'NONCORE', fileName: 'NONCORE_JAN_2027.xlsx', periodLabel: 'January 2027', hasOfferSp: true,
      items: [{ code: '013011792', name: 'SHOPPING BAG HESSIAN CODE-1', sp: '139', spCents: 13900, mrp: '199', offer: '' }],
      issues: []
    }
  };
  const savedCampaigns = [
    { id: 'camp_1', name: 'Oil Offer', type: 'festival', items: [{ code: '002004658', name: 'FORTUNE OIL 5 LT', retail: '1125' }], updatedAt: '2026-12-29T12:00:00Z' }
  ];

  const groups = buildOfferGroups(savedCampaigns, ctx, { focusSnapshots, focusTransitions: { core: null, noncore: null } });
  const focusGroups = groups.filter(g => g.section === 'focus');
  const otherGroups = groups.filter(g => g.section === 'other');
  assert.equal(focusGroups.length, 2, 'Strictly one CORE FOCUS and one NON-CORE FOCUS group');
  assert.equal(focusGroups[0].isAutoFocus, true);
  assert.equal(focusGroups[0].deletable, false);
  assert.equal(focusGroups[0].notUpdatedCount, 1, 'Must compare against FOCUS snapshot SP ₹1125 vs Stock ₹1200');
  assert.equal(focusGroups[1].notUpdatedCount, 1, 'Must compare against NON-CORE FOCUS snapshot SP ₹139 vs Stock ₹129');
  assert.equal(otherGroups.length, 1);
  assert.equal(otherGroups[0].deletable, true);

  // Unmatched product requiredDisplay: direct SP, rule label (no invented SP!), or Price unavailable
  const unmatched = compareOfferItems([
    { code: '009990001', name: 'SOAP PACK @9', mrp: '200', retail: '149', offer: '' },
    { code: '009990002', name: 'CREAM PACK', mrp: '300', retail: '', offer: '45/- OFF' },
    { code: '009990003', name: 'LOTION PACK', mrp: '500', retail: '', offer: '18% OFF' },
    { code: '009990004', name: 'SHAMPOO @149', mrp: '250', retail: '', offer: 'B1G1' },
    { code: '009990005', name: 'TOOTHBRUSH @9', mrp: '100', retail: '', offer: '' }
  ], ctx);
  assert.equal(unmatched.results[0].requiredDisplay, 'Required SP ₹149');
  assert.equal(unmatched.results[1].requiredDisplay, '₹45 OFF');
  assert.equal(unmatched.results[2].requiredDisplay, '18% OFF');
  assert.equal(unmatched.results[3].requiredDisplay, 'B1G1');
  assert.equal(unmatched.results[4].requiredDisplay, 'Price unavailable');
});

test('FOCUS Transition enforces CODE + exact SP only, RETAIL over NOW RETAIL, duplicates, conflicts, and Dec→Jan regression fixture (135/189/126/62/1/8/63)', async () => {
  // Period label inference
  assert.equal(inferFocusPeriodLabel('NON_CORE_FOCUS_JAN_2027.xlsx', ''), 'January 2027');

  // RETAIL strictly wins over NOW RETAIL
  const extracted = extractFocusOfferEntries([
    ['CODE', 'ITEM NAME', 'MRP', 'NOW RETAIL', 'RETAIL'],
    ['13011792', 'BAG OLD', '199', '99', '129.00'],
    ['013011792', 'BAG DUP IDENTICAL', '199', '99', '129'],
    ['002000010', 'CONFLICT ITEM', '100', '50', '80'],
    ['002000010', 'CONFLICT ITEM', '100', '50', '85'],
    ['002000020', 'MISSING SP', '100', '50', '']
  ], { fileName: 'TEST_DEC_2026.xlsx', sourceType: 'NONCORE' });
  assert.equal(extracted.spColumnName, 'RETAIL');
  assert.equal(extracted.duplicateCount, 1);
  assert.equal(extracted.items.length, 1);
  assert.equal(extracted.items[0].code, '013011792');
  assert.equal(extracted.items[0].sp, '129');
  assert.ok(extracted.issues.some(x => x.code === '002000010' && /conflicting/i.test(x.reason)));
  assert.ok(extracted.issues.some(x => x.code === '002000020' && /missing/i.test(x.reason)));

  // First import
  const firstTr = compareFocusTransitions(null, extracted, { kind: 'NONCORE' });
  assert.equal(firstTr.status, 'first_import');
  assert.equal(firstTr.hasPrevious, false);

  // Strict CODE + SP only: changing name, MRP, cost, offer must still KEEP!
  const prevOne = extractFocusOfferEntries([
    ['CODE', 'ITEM NAME', 'MRP', 'COST', 'RETAIL'],
    ['002001111', 'OLD NAME', '200', '120', '150.00']
  ], { fileName: 'DEC_2026.xlsx', sourceType: 'CORE' });
  const nextOne = extractFocusOfferEntries([
    ['CODE', 'ITEM NAME', 'MRP', 'COST', 'RETAIL'],
    ['2001111', 'COMPLETELY RENAMED PRODUCT', '250', '140', '150']
  ], { fileName: 'JAN_2027.xlsx', sourceType: 'CORE' });
  const keepTr = compareFocusTransitions(prevOne, nextOne, { kind: 'CORE' });
  assert.equal(keepTr.counts.keep, 1);
  assert.equal(keepTr.counts.replace, 0);
  assert.equal(keepTr.counts.newCount, 0);
  assert.equal(keepTr.counts.remove, 0);
  assert.equal(keepTr.isIdenticalRepeat, true);

  // Representative Dec→Jan NON-CORE regression fixture matching exact required counts:
  // 135 Dec, 189 Jan, 126 KEEP, 62 NEW, 1 REPLACE (013011792 SHOPPING BAG HESSIAN CODE-1 ₹129→₹139), 8 REMOVE, 63 PREPARE
  const decRows = [['CODE', 'ITEM NAME', 'MRP', 'RETAIL']];
  const janRows = [['CODE', 'ITEM NAME', 'MRP', 'RETAIL']];
  for (let i = 1; i <= 126; i++) {
    const code = String(13000000 + i).padStart(9, '0');
    decRows.push([code, `KEEP PRODUCT ${i}`, '199', String(99 + (i % 50))]);
    janRows.push([code, `KEEP PRODUCT ${i} RENAMED`, '249', String(99 + (i % 50))]); // metadata change ignored
  }
  decRows.push(['013011792', 'SHOPPING BAG HESSIAN CODE-1', '199', '129']);
  janRows.push(['013011792', 'SHOPPING BAG HESSIAN CODE-1', '199', '139']);
  for (let i = 1; i <= 8; i++) {
    const code = String(13090000 + i).padStart(9, '0');
    decRows.push([code, `OLD REMOVED ${i}`, '149', '99']);
  }
  for (let i = 1; i <= 62; i++) {
    const code = String(13050000 + i).padStart(9, '0');
    janRows.push([code, `NEW PRODUCT ${i}`, '299', String(149 + (i % 40))]);
  }

  const decSnap = extractFocusOfferEntriesFromSheets([{ name: 'NON CORE FOCUS', rows: decRows }], { fileName: 'NON_CORE_DEC_2026.xlsx', sourceType: 'NONCORE' });
  const janSnap = extractFocusOfferEntriesFromSheets([{ name: 'NON CORE FOCUS', rows: janRows }], { fileName: 'NON_CORE_JAN_2027.xlsx', sourceType: 'NONCORE' });
  const tr = compareFocusTransitions(decSnap, janSnap, { kind: 'NONCORE', nowIso: '2026-12-30T12:00:00Z' });

  assert.equal(tr.counts.prevTotal, 135);
  assert.equal(tr.counts.nextTotal, 189);
  assert.equal(tr.counts.keep, 126);
  assert.equal(tr.counts.newCount, 62);
  assert.equal(tr.counts.replace, 1);
  assert.equal(tr.counts.remove, 8);
  assert.equal(tr.counts.prepare, 63);
  assert.equal(tr.counts.priceChanged, 1);
  assert.equal(tr.priceChanged[0].code, '013011792');
  assert.equal(tr.priceChanged[0].name, 'SHOPPING BAG HESSIAN CODE-1');
  assert.equal(tr.priceChanged[0].prevSp, '129');
  assert.equal(tr.priceChanged[0].newSp, '139');

  // 5-sheet Excel export produces a valid XLSX zip preserving sheet names & leading zeros
  const wbSheets = buildFocusTransitionWorkbookSheets(tr);
  assert.deepEqual(wbSheets.map(s => s.name), ['Summary', 'Prepare Boards', 'Keep Boards', 'Remove Old Boards', 'Price Changed']);
  const priceChangedSheet = wbSheets.find(s => s.name === 'Price Changed');
  assert.equal(priceChangedSheet.rows[1][0], '013011792');
  const prepareSheet = wbSheets.find(s => s.name === 'Prepare Boards');
  assert.equal(prepareSheet.rows.length, 64, 'Header + 63 prepare rows');
  const bytes = buildXlsxBytes(wbSheets);
  assert.equal(bytes[0], 0x50, 'XLSX starts with PK zip signature');
  assert.equal(bytes[1], 0x4b, 'XLSX starts with PK zip signature');
  const zipStr = Buffer.from(bytes).toString('latin1');
  for (const sName of ['Summary', 'Prepare Boards', 'Keep Boards', 'Remove Old Boards', 'Price Changed']) {
    assert.ok(zipStr.includes(sName), `Workbook XML must include sheet ${sName}`);
  }
  assert.ok(zipStr.includes('013011792'), 'Leading-zero CODE 013011792 must be stored as string');

  // Share text summary
  const shareTxt = buildFocusTransitionShareText(tr);
  assert.ok(shareTxt.includes('Keep existing boards: 126'));
  assert.ok(shareTxt.includes('Prepare boards: 63 (62 new, 1 price changed)'));
  assert.ok(shareTxt.includes('Remove old FOCUS boards: 8'));
  assert.ok(shareTxt.includes('013011792'));
  assert.ok(shareTxt.includes('₹129 → ₹139'));
});

test('Wiring invariants across app.js, offer_manager.js, bulk_excel.js, sw.js, and AUREMAndroidBridge.kt', () => {
  const appJs = readAsset('app.js');
  const omJs = readAsset('offer_manager.js');
  const bulkJs = readAsset('bulk_excel.js');
  const swJs = readAsset('sw.js');
  const bridgeKt = fs.readFileSync(path.join(ROOT, 'app/src/main/java/com/aurem/app/AUREMAndroidBridge.kt'), 'utf8');

  assert.ok(bridgeKt.includes('fun recognizeTableLayout('));
  assert.ok(bridgeKt.includes('ExifInterface'));
  assert.ok(appJs.includes('FOCUS_STORAGE_KEYS'));
  assert.ok(appJs.includes('compareFocusTransitions'));
  assert.ok(appJs.includes('window.auremOfferManagerRefresh?.()'));
  assert.ok(omJs.includes('runTableOcr'));
  assert.ok(omJs.includes('cancelSharedReminder'));
  assert.ok(omJs.includes('buildFocusTransitionWorkbookSheets'));
  assert.ok(omJs.includes('buildFocusTransitionShareText'));
  assert.ok(!omJs.includes('DOUBLE_TICK_SVG'));
  assert.ok(!omJs.includes('Sync FOCUS'));
  assert.ok(!omJs.includes('omConfirmDates'));
  assert.ok(omJs.includes('id="omTabNotUpdated"') && omJs.includes('id="omTabUpdated"'));
  assert.ok(bulkJs.includes('runTableOcr'));
  assert.ok(bulkJs.includes('parseOcrTablePayload'));
  assert.ok(swJs.includes('./ocr_table_parser.js'));
  assert.ok(swJs.includes('./focus_transition.js'));
  assert.equal(FOCUS_STORAGE_KEYS.snapshots, 'auremFocusSnapshotsV1');
  assert.equal(FOCUS_STORAGE_KEYS.transitions, 'auremFocusTransitionsV1');
});
