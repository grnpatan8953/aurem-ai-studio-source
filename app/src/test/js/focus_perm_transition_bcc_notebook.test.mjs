import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  parseOfferInstruction,
  buildOfferGroups
} from '../../main/assets/offer_manager_helpers.js';

import {
  extractFocusOfferEntries,
  extractFocusOfferEntriesFromSheets,
  compareFocusTransitions,
  buildFocusTransitionWorkbookSheets
} from '../../main/assets/focus_transition.js';

import {
  parseMinimumDiscountPct,
  extractPermanentEntriesFromSheets,
  comparePermanentOffers
} from '../../main/assets/permanent_offers.js';

import {
  parseItemMasterCsvRobust,
  evaluateBelowCostChecker,
  buildBelowCostWorkbookSheets
} from '../../main/assets/below_cost_checker.js';

const {
  findNotebookRepeats,
  buildSelectedNotebookDescriptors
} = await (async () => {
  const noopEl = () => ({
    addEventListener() {}, removeEventListener() {}, appendChild() {}, removeChild() {},
    setAttribute() {}, getAttribute() { return ''; }, removeAttribute() {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    style: {}, querySelector() { return null; }, querySelectorAll() { return []; },
    closest() { return null; }, focus() {}, blur() {}, click() {},
    innerHTML: '', textContent: '', value: '', checked: false, hidden: false, disabled: false, dataset: {}
  });
  if (typeof globalThis.window === 'undefined') {
    globalThis.window = {
      addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
      location: { origin: 'https://localhost', href: 'https://localhost/' },
      matchMedia: () => ({ matches: false, addEventListener() {} }),
      localStorage: { getItem() { return null; }, setItem() {}, removeItem() {} }
    };
  }
  if (typeof globalThis.document === 'undefined') {
    globalThis.document = {
      getElementById: () => noopEl(),
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => noopEl(),
      addEventListener() {}, removeEventListener() {},
      body: noopEl(), documentElement: noopEl()
    };
  }
  if (typeof globalThis.localStorage === 'undefined') {
    globalThis.localStorage = globalThis.window.localStorage;
  }
  if (typeof globalThis.location === 'undefined') {
    globalThis.location = globalThis.window.location;
  }
  return import('../../main/assets/notebook_boards.js');
})();

import { parseDelimited, normalizeBansal } from '../../main/assets/core.js';

const ASSETS_DIR = path.resolve('app/src/main/assets');
const readAsset = name => fs.readFileSync(path.join(ASSETS_DIR, name), 'utf8');

function makeContext(products = {}, { focus = [], nonCoreFocus = [], importedAt = '2026-12-30T10:00:00Z' } = {}) {
  const lookups = {};
  for (const code of Object.keys(products)) lookups[code] = [code];
  return {
    master: { products, lookups, importedAt },
    focus,
    nonCoreFocus,
    permanent: [],
    overrides: {},
    importedAt
  };
}

// ---------------------------------------------------------------------------
// 1. CORE FOCUS — Critical Accuracy Fix
// ---------------------------------------------------------------------------

test('CORE FOCUS parses OFFER-only worksheet (no RETAIL column), normalizes 7->9 digit codes, and catches all 4 regressions', () => {
  const coreSheetRows = [
    ['Item Code', 'Item Description', 'MRP', 'OFFER'],
    ['2942420', "KELLOGG'S CHOCOS VARIETY", '70', '14 OFF'],
    ['013007159', 'KAMDA REFIND SOYABEAN OIL-15 kg', '2956', '2269 ONLY'],
    ['2005533', 'CLOSEUP EVERFRESH 300g', '235', '100 OFF'],
    ['002017204', 'DABUR RED PASTE 500g', '304', 'B1G1'],
    ['002003874', 'GODREJ AIR FRESH POCKET', '260', '61/- RS OFF']
  ];

  const snap = extractFocusOfferEntriesFromSheets(
    [{ name: 'CORE FOCUS', rows: coreSheetRows }],
    { fileName: 'CORE_FOCUS_DEC.xlsx', sourceType: 'CORE' }
  );

  assert.equal(snap.hasOfferSp, false);
  assert.equal(snap.hasOfferRule, true);
  assert.equal(snap.hasOfferData, true);
  assert.equal(snap.items.length, 5);
  assert.equal(snap.items[0].code, '002942420');
  assert.equal(snap.items[2].code, '002005533');

  // Verify "61/- RS OFF" parses cleanly (screenshot regression)
  const godrejRule = parseOfferInstruction('61/- RS OFF');
  assert.equal(godrejRule.ok, true);
  assert.equal(godrejRule.kind, 'rupee_off');
  assert.equal(godrejRule.offCents, 6100);

  // Use reported current SPs + authoritative Stock Report MRP + costs
  const ctx = makeContext({
    '002942420': { name: "KELLOGG'S CHOCOS", mrp: '70', retail: '65', cost: '57.87', category: 'CORE' },
    '013007159': { name: 'KAMDA OIL 15KG', mrp: '2956', retail: '2299', cost: '2380', category: 'CORE' },
    '002005533': { name: 'CLOSEUP 300G', mrp: '235', retail: '180', cost: '176.14', category: 'CORE' },
    '002017204': { name: 'DABUR RED 500G', mrp: '304', retail: '225', cost: '180', category: 'CORE' },
    '002003874': { name: 'GODREJ AIR FRESH', mrp: '260', retail: '199', cost: '186.66', category: 'CORE' }
  }, {
    focus: ['002942420', '013007159', '002005533', '002017204', '002003874']
  });

  const groups = buildOfferGroups([], ctx, { focusSnapshots: { core: snap } });
  const coreGroup = groups.find(g => g.name === 'CORE FOCUS');
  assert.ok(coreGroup);
  assert.equal(coreGroup.notUpdatedCount, 4);
  assert.equal(coreGroup.updatedCount, 1); // 002003874: 260 - 61 = 199 === current SP 199
  assert.equal(coreGroup.reviewCount, 0);

  const byCode = new Map(coreGroup.notUpdated.map(r => [r.item?.code || r.code, r]));
  assert.equal(byCode.get('002942420').offerSp, '56');
  assert.equal(byCode.get('002942420').currentSp, '65');
  assert.equal(byCode.get('002942420').belowCost.status, 'definite'); // 56 < 57.87

  assert.equal(byCode.get('013007159').offerSp, '2269');
  assert.equal(byCode.get('013007159').currentSp, '2299');
  assert.equal(byCode.get('013007159').belowCost.status, 'definite'); // 2269 < 2380

  assert.equal(byCode.get('002005533').offerSp, '135');
  assert.equal(byCode.get('002005533').currentSp, '180');
  assert.equal(byCode.get('002005533').belowCost.status, 'definite'); // 135 < 176.14

  assert.equal(byCode.get('002017204').offerSp, '152');
  assert.equal(byCode.get('002017204').currentSp, '225');
  assert.equal(byCode.get('002017204').belowCost.status, 'definite'); // 152 < 180
});

test('CORE FOCUS bare code-only list without offer SP/rule goes to Review and NEVER fakes Updated', () => {
  const ctx = makeContext({
    '002942420': { name: "KELLOGG'S CHOCOS", mrp: '70', retail: '65', cost: '55.87', category: 'CORE' }
  }, { focus: ['002942420'] });

  const groups = buildOfferGroups([], ctx, {});
  const coreGroup = groups.find(g => g.name === 'CORE FOCUS');
  assert.equal(coreGroup.updatedCount, 0);
  assert.equal(coreGroup.notUpdatedCount, 0);
  assert.equal(coreGroup.reviewCount, 1);
  assert.match(coreGroup.warnings[0].detail, /Offer SP \/ rule missing/i);
});

test('Real REG-STAT snapshot smoke check verifies all 5 reference codes exist with canonical normalization', () => {
  const csvPath = path.resolve('public/assets/aistudio/REG-STAT_4d14a655.CSV');
  if (!fs.existsSync(csvPath)) return;
  const rows = parseDelimited(fs.readFileSync(csvPath, 'utf8'), ',');
  const hdrIdx = rows.findIndex(r => r.some(c => String(c || '').trim().toUpperCase() === 'CODE'));
  assert.ok(hdrIdx >= 0);
  const hdr = rows[hdrIdx].map(c => String(c || '').trim().toUpperCase());
  const codeIdx = hdr.indexOf('CODE');
  const mrpIdx = hdr.indexOf('MRP');
  const retailIdx = hdr.indexOf('RETAIL');
  const costIdx = hdr.indexOf('COST');
  const found = new Map();
  for (let i = hdrIdx + 1; i < rows.length; i++) {
    const raw = String(rows[i][codeIdx] || '').trim();
    if (!raw) continue;
    const code = normalizeBansal(raw);
    if (['002942420', '013007159', '002005533', '002017204', '013011792'].includes(code)) {
      found.set(code, { mrp: rows[i][mrpIdx], retail: rows[i][retailIdx], cost: rows[i][costIdx] });
    }
  }
  assert.equal(found.size, 5);
  assert.equal(Number(found.get('002942420').mrp), 70);
  assert.equal(Number(found.get('013007159').mrp), 2956);
  assert.equal(Number(found.get('002005533').mrp), 235);
  assert.equal(Number(found.get('002017204').mrp), 304);
  assert.equal(Number(found.get('013011792').mrp), 260);
});

// ---------------------------------------------------------------------------
// 2. PERMANENT Offers — Exact BigInt Minimum Discount Checker
// ---------------------------------------------------------------------------

test('PERMANENT worksheet extraction separates from FOCUS and enforces exact BigInt minimum discount', () => {
  const sheets = [
    {
      name: 'CORE FOCUS',
      rows: [
        ['CODE', 'NAME', 'MRP', 'OFFER'],
        ['002942420', 'CHOCOS', '70', '14 OFF']
      ]
    },
    {
      name: 'PERMANENT',
      rows: [
        ['CODE', 'ITEM DESCRIPTION', 'MIN DISCOUNT %'],
        ['000111111', 'FAIL 7.99%', '8%'],
        ['000222222', 'PASS EXACT 8%', '8%'],
        ['000333333', 'PASS 12.5%', '12.5%'],
        ['000444444', 'FAIL 12.5%', '12.5%'],
        ['000555555', 'AMBIGUOUS RULE', '8% OR RS 10'],
        ['000666666', 'UNSUPPORTED B1G1', 'B1G1'],
        ['000777777', 'EXCEL DECIMAL 0.08', '0.08'],
        ['000888888', 'ZERO MRP ITEM', '8%']
      ]
    }
  ];

  // FOCUS extractor ignores PERMANENT sheet
  const focusSnap = extractFocusOfferEntriesFromSheets(sheets, { sourceType: 'CORE' });
  assert.equal(focusSnap.sheetName, 'CORE FOCUS');
  assert.equal(focusSnap.items.length, 1);

  // PERMANENT extractor picks PERMANENT sheet
  const permSnap = extractPermanentEntriesFromSheets(sheets, { fileName: 'CORE_WB.xlsx' });
  assert.equal(permSnap.sheetName, 'PERMANENT');
  assert.equal(permSnap.hasDiscountRule, true);
  assert.equal(permSnap.issues.length, 2); // ambiguous + B1G1

  // Exact % parser checks
  assert.equal(parseMinimumDiscountPct('8%').ok, true);
  assert.equal(parseMinimumDiscountPct('8% OR RS 10').ok, false);
  assert.equal(parseMinimumDiscountPct('B1G1').ok, false);

  const ctx = makeContext({
    '000111111': { name: 'ITEM 7.99', mrp: '100', retail: '92.01', cost: '80' },     // 7.99% < 8% -> FAIL
    '000222222': { name: 'ITEM EXACT 8', mrp: '100', retail: '92', cost: '95' },     // 8.00% >= 8% -> PASS, below cost!
    '000333333': { name: 'ITEM 12.5 PASS', mrp: '200', retail: '175', cost: '150' }, // 12.50% -> PASS
    '000444444': { name: 'ITEM 12.5 FAIL', mrp: '200', retail: '175.01', cost: '150' }, // 12.495% -> FAIL
    '000777777': { name: 'ITEM DEC 0.08', mrp: '100', retail: '92', cost: '80' },    // 8% from 0.08 -> PASS
    '000888888': { name: 'ITEM ZERO MRP', mrp: '0', retail: '10', cost: '8' }        // invalid MRP -> warning
  });

  const res = comparePermanentOffers(permSnap, ctx);
  assert.equal(res.notUpdated.length, 2);
  assert.equal(res.updated.length, 3);
  assert.equal(res.warnings.length, 3); // 2 parse issues + zero MRP
  assert.equal(res.belowCostCount, 1); // 000222222 passes discount yet sells below cost ₹92 < ₹95

  const fail8 = res.notUpdated.find(r => r.code === '000111111');
  assert.equal(fail8.actualPctDisplay, '7.99');
  assert.equal(fail8.shortfallPtsDisplay, '0.01');
  assert.equal(fail8.maxAcceptableSp, '92');

  const fail125 = res.notUpdated.find(r => r.code === '000444444');
  assert.equal(fail125.actualPctDisplay, '12.49'); // floor-truncated, never falsely 12.50
  assert.ok(Number(fail125.shortfallPtsDisplay) > 0);
});

// ---------------------------------------------------------------------------
// 3. Standalone TRANSITION — 135 Dec / 189 Jan Regression + CORE OFFER-only + 5-sheet export
// ---------------------------------------------------------------------------

test('Standalone TRANSITION matches 135 Dec / 189 Jan fixture (126 KEEP, 62 NEW, 1 REPLACE, 8 REMOVE, 63 PREPARE, 1 PRICE CHANGED)', () => {
  const decRows = [['CODE', 'ITEM NAME', 'RETAIL']];
  const janRows = [['CODE', 'ITEM NAME', 'RETAIL']];

  // 126 KEEP items
  for (let i = 1; i <= 126; i++) {
    const code = String(100000 + i).padStart(9, '0');
    decRows.push([code, `KEEP ITEM ${i}`, String(100 + i)]);
    // Deliberately rename item in Jan to prove name changes do NOT trigger REPLACE
    janRows.push([code, `KEEP RENAMED ${i}`, String(100 + i)]);
  }
  // 1 REPLACE item: 013011792 ₹129 -> ₹139
  decRows.push(['013011792', 'SHOPPING BAG OLD', '129']);
  janRows.push(['013011792', 'SHOPPING BAG NEW', '139']);
  // 8 REMOVE items (in Dec only)
  for (let i = 1; i <= 8; i++) {
    decRows.push([String(200000 + i).padStart(9, '0'), `OLD ITEM ${i}`, '50']);
  }
  // 62 NEW items (in Jan only)
  for (let i = 1; i <= 62; i++) {
    janRows.push([String(300000 + i).padStart(9, '0'), `NEW ITEM ${i}`, '75']);
  }

  assert.equal(decRows.length - 1, 135);
  assert.equal(janRows.length - 1, 189);

  const prevSnap = extractFocusOfferEntries(decRows, { fileName: 'NONCORE_DEC_2026.xlsx', sourceType: 'NONCORE' });
  const nextSnap = extractFocusOfferEntries(janRows, { fileName: 'NONCORE_JAN_2027.xlsx', sourceType: 'NONCORE' });
  const tr = compareFocusTransitions(prevSnap, nextSnap, { kind: 'NONCORE' });

  assert.equal(tr.counts.keep, 126);
  assert.equal(tr.counts.newCount, 62);
  assert.equal(tr.counts.replace, 1);
  assert.equal(tr.counts.remove, 8);
  assert.equal(tr.counts.prepare, 63);
  assert.equal(tr.counts.priceChanged, 1);
  assert.equal(tr.priceChanged[0].code, '013011792');
  assert.equal(tr.priceChanged[0].prevSp, '129');
  assert.equal(tr.priceChanged[0].newSp, '139');

  const sheets = buildFocusTransitionWorkbookSheets(tr);
  assert.deepEqual(sheets.map(s => s.name), [
    'Summary', 'Prepare Boards', 'Keep Boards', 'Remove Old Boards', 'Price Changed'
  ]);
  assert.equal(sheets[1].rows.length - 1, 63);
  assert.equal(sheets[4].rows[1][0], '013011792');
  assert.equal(typeof sheets[4].rows[1][0], 'string');
});

test('CORE TRANSITION resolves OFFER-only rules against shared Stock MRP snapshot and routes unresolvable to Review', () => {
  const prev = extractFocusOfferEntries([
    ['CODE', 'ITEM', 'MRP', 'OFFER'],
    ['002942420', 'CHOCOS', '70', '14 OFF'],
    ['000999999', 'MISSING STK', '100', '10% OFF']
  ], { fileName: 'CORE_PREV.xlsx', sourceType: 'CORE' });
  const next = extractFocusOfferEntries([
    ['CODE', 'ITEM', 'MRP', 'OFFER'],
    ['002942420', 'CHOCOS', '99', '20 OFF'],   // Stock MRP 70 -> 56 vs 50 -> REPLACE
    ['000888888', 'NO STK NEW', '100', 'B1G1'] // Missing Stock MRP -> Review (not NEW)
  ], { fileName: 'CORE_NEXT.xlsx', sourceType: 'CORE' });

  const stockMaster = {
    products: {
      '002942420': { name: 'CHOCOS', mrp: '70', retail: '65' }
    }
  };
  const tr = compareFocusTransitions(prev, next, { kind: 'CORE', stockMaster });
  assert.equal(tr.counts.replace, 1);
  assert.equal(tr.replace[0].prevSp, '56');
  assert.equal(tr.replace[0].newSp, '50');
  assert.equal(tr.counts.newCount, 0);
  assert.ok(tr.review.some(r => r.code === '000888888'));
  // Prev-only item dropped from incoming sheet classifies cleanly as REMOVE
  assert.ok(tr.remove.some(r => r.code === '000999999'));
});

// ---------------------------------------------------------------------------
// 4. VKF9 BELOW COST CHECKER
// ---------------------------------------------------------------------------

test('BELOW COST CHECKER handles unquoted commas, conflicts, default 0%, No=0%, Yes=pct, SP=0, invalid Cost, stock filters, MAIN CODE & export', () => {
  const csv = [
    'Item_Id,Item_Name,Allow_Selling_Price_Below_Cost,Below_Cost_Percent',
    '000001001,BADAM, ROASTED, SALTED 500G,Yes,5',
    '000001002,SOAP BAR,No,15',
    '000001003,DUPLICATE CONFLICT,Yes,5',
    '000001003,DUPLICATE CONFLICT,No,0',
    '000001004,MALFORMED FLAG,MAYBE,5'
  ].join('\n');

  const itemMaster = parseItemMasterCsvRobust(csv, { fileName: 'ITEM_MASTER_EXPORT.csv' });
  assert.equal(itemMaster.loaded, true);
  assert.equal(itemMaster.items['000001001'].allowBelowCost, true);
  assert.equal(itemMaster.items['000001001'].allowedPctText, '5');
  assert.equal(itemMaster.items['000001002'].allowBelowCost, false);
  assert.equal(itemMaster.items['000001002'].allowedPctText, '0');
  assert.equal(itemMaster.items['000001002'].source, 'Permission disabled');
  assert.ok(itemMaster.conflictCodes.includes('000001003'));
  assert.ok(itemMaster.conflictCodes.includes('000001004'));
  assert.equal(itemMaster.items['000001003'], undefined);

  const master = {
    importedAt: '2026-12-30T10:00:00Z',
    products: {
      // Allowed 5%: cost 100, SP 95 -> exact 5.00% -> ALLOWED
      '000001001': { name: 'BADAM', main: 'FOOD', stock: '10', cost: '100', retail: '95' },
      // No (0%): cost 100, SP 99 -> EXCEEDED (1.00% > 0%), positive stock
      '000001002': { name: 'SOAP', main: 'NON FOOD', stock: '5', cost: '100', retail: '99' },
      // Conflicting duplicate -> REVIEW
      '000001003': { name: 'CONFLICT', main: 'FOOD', stock: '4', cost: '100', retail: '90' },
      // Absent from ITEM_MASTER -> Default 0%, SP = 0 (valid!) -> 100% below cost -> EXCEEDED, missing qty!
      '000001005': { name: 'ZERO SP ITEM', main: 'FOOD', stock: '', cost: '50', retail: '0' },
      // Negative stock + Default 0% -> EXCEEDED (retained by hide_zero, excluded by positive_only)
      '000001006': { name: 'NEG STOCK ITEM', main: 'GROCERY', stock: '-2', cost: '80', retail: '70' },
      // Zero stock + Default 0% -> EXCEEDED (hidden by hide_zero & positive_only)
      '000001007': { name: 'ZERO STOCK ITEM', main: 'FOOD', stock: '0', cost: '80', retail: '70' },
      // Zero/negative Cost -> REVIEW
      '000001008': { name: 'ZERO COST', main: 'FOOD', stock: '3', cost: '0', retail: '10' }
    }
  };

  // All stock
  const all = evaluateBelowCostChecker(master, itemMaster, { stockFilter: 'all' });
  assert.equal(all.status, 'ready');
  assert.equal(all.exceeded.length, 4); // 1002, 1005, 1006, 1007
  assert.equal(all.allowed.length, 1);  // 1001
  assert.equal(all.review.length, 2);   // 1003, 1008
  const zeroSpRow = all.exceeded.find(r => r.code === '000001005');
  assert.equal(zeroSpRow.actualPctDisplay, '100.00');
  assert.equal(zeroSpRow.permissionSource, 'Default 0%');
  assert.equal(zeroSpRow.minPermittedSp, '50');

  // Hide Zero Stock retains negative (-2) & missing ('') qty, excludes 0
  const hideZero = evaluateBelowCostChecker(master, itemMaster, { stockFilter: 'hide_zero' });
  assert.deepEqual(hideZero.exceeded.map(r => r.code).sort(), ['000001002', '000001005', '000001006']);

  // Positive Stock Only keeps strictly > 0
  const posOnly = evaluateBelowCostChecker(master, itemMaster, { stockFilter: 'positive_only' });
  assert.deepEqual(posOnly.exceeded.map(r => r.code), ['000001002']);

  // Dynamic MAIN CODE filter + filtered Excel export
  const mainFiltered = evaluateBelowCostChecker(master, itemMaster, { stockFilter: 'all', mainCodes: new Set(['FOOD']) });
  assert.deepEqual(mainFiltered.exceeded.map(r => r.code).sort(), ['000001005', '000001007']);
  const sheets = buildBelowCostWorkbookSheets(mainFiltered);
  assert.equal(sheets[0].rows.length - 1, 2);
  assert.equal(typeof sheets[0].rows[1][0], 'string');

  // Missing ITEM_MASTER prompts import cleanly
  const noMaster = evaluateBelowCostChecker(master, null);
  assert.equal(noMaster.status, 'import_required');
});

// ---------------------------------------------------------------------------
// 5. Notebook Boards — Smart Repeat Detection & Individual Print Selection
// ---------------------------------------------------------------------------

test('Notebook smart repeat detection scopes strictly by date and distinguishes manual blank-CODE identity', () => {
  const tsToday = Date.parse('2026-12-30T10:00:00Z');
  const tsPrevDay = Date.parse('2026-12-29T10:00:00Z');
  const saved = [
    { id: 'nb_1', code: '000123456', brand: 'CLASSMATE', name: 'NOTEBOOK', pages: '172', size: 'A4', savedAt: tsToday },
    { id: 'nb_2', code: '000123456', brand: 'CLASSMATE', name: 'NOTEBOOK', pages: '172', size: 'A4', savedAt: tsPrevDay },
    { id: 'nb_3', code: '', brand: 'NAVNEET', name: 'YOUVA RULED', pages: '200', size: 'LONG', savedAt: tsToday }
  ];

  // Coded match on same date only
  const codedHits = findNotebookRepeats(saved, { code: '123456' }, '2026-12-30');
  assert.deepEqual(codedHits.map(b => b.id), ['nb_1']);

  // Other date must NOT trigger
  assert.equal(findNotebookRepeats(saved, { code: '000123456' }, '2026-12-31').length, 0);

  // Manual blank-CODE matches only exact brand + name + pages + size
  const manualSame = findNotebookRepeats(saved, { code: '', brand: 'navneet', name: 'youva  ruled', pages: '200', size: 'long' }, '2026-12-30');
  assert.deepEqual(manualSame.map(b => b.id), ['nb_3']);

  const manualDiffPages = findNotebookRepeats(saved, { code: '', brand: 'NAVNEET', name: 'YOUVA RULED', pages: '172', size: 'LONG' }, '2026-12-30');
  assert.equal(manualDiffPages.length, 0);
});

test('Notebook individual print selection packs only checked stable IDs onto shared A4 sheets and handles 0 selected', () => {
  const saved = [
    { id: 'id_a', brand: 'CLASSMATE', name: 'LONG NOTEBOOK', pages: '172', size: 'LONG', mrp: '75', retail: '60', boardSize: '1/4', copies: 2 },
    { id: 'id_b', brand: 'NAVNEET', name: 'UNRULED BOOK', pages: '120', size: 'CROWN', mrp: '50', retail: '40', boardSize: '1/4', copies: 2 },
    { id: 'id_c', brand: 'CAMLIN', name: 'SKETCH BOOK', pages: '60', size: 'A4', mrp: '90', retail: '75', boardSize: '1/2', copies: 1 }
  ];

  const none = buildSelectedNotebookDescriptors(saved, new Set());
  assert.equal(none.selectedCount, 0);
  assert.equal(none.pageCount, 0);

  // Select id_a (2 copies) + id_b (2 copies) at 1/4 -> 4 boards packed onto ONE A4 page!
  const pair = buildSelectedNotebookDescriptors(saved, new Set(['id_a', 'id_b']));
  assert.equal(pair.selectedCount, 2);
  assert.equal(pair.totalCopies, 4);
  assert.equal(pair.pageCount, 1);
  assert.equal(pair.descriptors[0].boards.length, 4);
});

// ---------------------------------------------------------------------------
// 6. UI / Service Worker Wiring Hygiene Checks
// ---------------------------------------------------------------------------

test('Offer Manager, VKF9, Notebook, and sw.js preserve required tabs and exclude prohibited IT Head/email copy', () => {
  const omJs = readAsset('offer_manager.js');
  const vkf9Js = readAsset('vkf9_manager.js');
  const bccJs = readAsset('below_cost_checker.js');
  const swJs = readAsset('sw.js');

  assert.match(omJs, /id="omSecFocus"/);
  assert.match(omJs, /id="omSecPermanent"/);
  assert.match(omJs, /id="omSecTransition"/);
  assert.match(vkf9Js, /id="vkf9SecRecords"/);
  assert.match(vkf9Js, /id="vkf9SecBelowCost"/);
  const stripComments = s => s.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
  assert.ok(!/mailto:|IT Head report/i.test(stripComments(vkf9Js)));
  assert.ok(!/mailto:|IT Head report/i.test(stripComments(bccJs)));
  assert.match(swJs, /\.\/permanent_offers\.js/);
  assert.match(swJs, /\.\/below_cost_checker\.js/);
});
