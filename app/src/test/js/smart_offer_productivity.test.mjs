import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  softDeleteVkf9Record,
  countActiveVkf9Records,
  filterVkf9Records,
  mergeVkf9Records
} from '../../main/assets/vkf9_manager_helpers.js';

import {
  normalizeOfferCode,
  parseOfferInstruction,
  evaluateOfferForProduct,
  compareOfferItems,
  buildOfferGroups,
  parseOfferOcrText,
  deduplicateImportedItems,
  isLegacyBinaryXls,
  parseHtmlTableRows
} from '../../main/assets/offer_manager_helpers.js';

import {
  detectBulkColumns,
  evaluateBulkRows,
  revalidateBulkItem
} from '../../main/assets/bulk_excel.js';

import { boardFormat } from '../../main/assets/core.js';
import { paperGroup } from '../../main/assets/preview.js';

const ASSETS_DIR = path.resolve('app/src/main/assets');
const readAsset = name => fs.readFileSync(path.join(ASSETS_DIR, name), 'utf8');

function makeContext(products = {}, { focus = [], nonCoreFocus = [], permanent = [], importedAt = '2026-12-30T09:00:00Z' } = {}) {
  const lookups = {};
  for (const code of Object.keys(products)) {
    lookups[code] = [code];
  }
  return {
    master: { products, lookups },
    focus,
    nonCoreFocus,
    permanent,
    overrides: {},
    importedAt
  };
}

// ---------------------------------------------------------------------------
// 1. VKF9 History — Delete Button & Append-Only Soft-Delete Integrity
// ---------------------------------------------------------------------------

test('VKF9 soft delete hides only target record, keeps immutable audit fields, and never resurrects on merge', () => {
  const recA = {
    id: 'v1',
    code: '000012345',
    name: 'ITEM A',
    oldPrice: '100',
    newPrice: '90',
    reason: 'OFFER',
    reminderId: 'vkf9:v1',
    createdAt: '2026-12-01T10:00:00Z',
    updatedAt: '2026-12-01T10:00:00Z'
  };
  const recB = {
    id: 'v2',
    code: '000054321',
    name: 'ITEM B',
    oldPrice: '50',
    newPrice: '45',
    reason: 'MANUAL',
    createdAt: '2026-12-02T10:00:00Z',
    updatedAt: '2026-12-02T10:00:00Z'
  };

  const nextRecords = softDeleteVkf9Record([recA, recB], 'v1', '2026-12-30T10:00:00Z');
  const deletedRec = nextRecords.find(r => r.id === 'v1');
  assert.equal(deletedRec.id, 'v1');
  assert.equal(deletedRec.deleted, true);
  assert.equal(deletedRec.oldPrice, '100');
  assert.equal(deletedRec.newPrice, '90');
  assert.equal(deletedRec.reason, 'OFFER');
  assert.ok(deletedRec.auditEvents.some(e => e.type === 'SOFT_DELETE'));

  assert.equal(countActiveVkf9Records(nextRecords), 1);
  const visible = filterVkf9Records(nextRecords, { search: '' });
  assert.deepEqual(visible.map(r => r.id), ['v2']);

  // Merge with older backup copy that still has recA active — must NOT resurrect deleted recA
  const merged = mergeVkf9Records(nextRecords, [recA, recB]);
  const mergedA = merged.find(r => r.id === 'v1');
  assert.equal(mergedA.deleted, true);
  assert.equal(countActiveVkf9Records(merged), 1);
});

test('VKF9 UI wires small trash icon beside double-tick with confirm and reminder cancellation', () => {
  const vkf9Js = readAsset('vkf9_manager.js');
  const vkf9Css = readAsset('vkf9_manager.css');
  assert.match(vkf9Js, /class="vkf9-row-actions"/);
  assert.match(vkf9Js, /data-vkf9-delete=/);
  assert.match(vkf9Js, /cancelSharedReminder/);
  assert.match(vkf9Js, /softDeleteVkf9Record/);
  assert.match(vkf9Js, /countActiveVkf9Records/);
  assert.match(vkf9Css, /\.vkf9-del-btn/);
  assert.ok(!vkf9Js.includes('data-vkf9-edit'));
});

// ---------------------------------------------------------------------------
// 2. Offer Manager — Separate Offer Groups
// ---------------------------------------------------------------------------

test('buildOfferGroups keeps CORE FOCUS, NON-CORE FOCUS, draft, and named saved offers separate with independent counts', () => {
  const ctx = makeContext({
    '000010001': { name: 'CORE ITEM 1', mrp: '100', retail: '90', category: 'CORE' },
    '000010002': { name: 'NC ITEM 1', mrp: '200', retail: '180', category: 'NON CORE' },
    '000010003': { name: 'DIWALI ITEM', mrp: '80', retail: '80', category: 'CORE' }
  }, {
    focus: ['000010001'],
    nonCoreFocus: ['000010002']
  });

  const campaigns = [
    {
      id: 'c_diwali',
      name: 'Diwali Offer',
      type: 'festival',
      updatedAt: '2026-12-29T10:00:00Z',
      items: [{ code: '000010003', offer: 'B1G2', mrp: '999' }]
    }
  ];
  const draftGroup = {
    name: 'Weekend Flyer',
    items: [{ code: '000010003', offer: '₹20 OFF' }]
  };

  const focusSnapshots = {
    core: {
      hasOfferSp: true,
      items: [{ code: '000010001', sp: '90', spCents: 9000, offer: '' }]
    },
    noncore: {
      hasOfferSp: true,
      items: [{ code: '000010002', sp: '180', spCents: 18000, offer: '' }]
    }
  };
  const groups = buildOfferGroups(campaigns, ctx, { draftGroup, focusSnapshots });
  assert.deepEqual(groups.map(g => g.name), [
    'CORE FOCUS',
    'NON-CORE FOCUS',
    'Weekend Flyer',
    'Diwali Offer'
  ]);
  assert.equal(groups[0].updatedCount, 1);
  assert.equal(groups[1].updatedCount, 1);
  assert.equal(groups[2].notUpdatedCount, 1);
  assert.equal(groups[2].notUpdated[0].offerSp, '60');
  assert.equal(groups[3].notUpdatedCount, 1);
  // MUST use Stock Report MRP ₹80, NEVER offer file MRP ₹999
  assert.equal(groups[3].notUpdated[0].stockMrp, '80');
  assert.ok(['26.66', '26.67'].includes(groups[3].notUpdated[0].offerSp));

  // Bare code-only FOCUS list without focusSnapshots must NEVER mark Stock SP as Updated
  const bareGroups = buildOfferGroups([], ctx, {});
  assert.equal(bareGroups[0].updatedCount, 0);
  assert.equal(bareGroups[0].reviewCount, 1);
  assert.equal(bareGroups[1].updatedCount, 0);
  assert.equal(bareGroups[1].reviewCount, 1);
});

// ---------------------------------------------------------------------------
// 3. Smart Offer Instruction Recognition (exact BigInt/paise + Stock MRP only)
// ---------------------------------------------------------------------------

test('Smart offer instruction engine parses direct SP, rupee off, percent off, B1G1, B1G2, B2G2, BUY X GET Y FREE', () => {
  const mrp80 = { name: 'ITEM', mrp: '80', retail: '80' };

  const b1g2 = evaluateOfferForProduct({ offer: 'B1G2', mrp: '500' }, mrp80);
  assert.equal(b1g2.ok, true);
  assert.equal(b1g2.stockMrp, '80');
  assert.equal(b1g2.requiredMinSp, '26.66');
  assert.equal(b1g2.requiredMaxSp, '26.67');
  assert.equal(b1g2.status, 'need_update');

  const b1g2Matched = evaluateOfferForProduct({ offer: 'B1G2' }, { name: 'ITEM', mrp: '80', retail: '26.66' });
  assert.equal(b1g2Matched.ok, true);
  assert.equal(b1g2Matched.status, 'matched');

  const b2g1 = evaluateOfferForProduct({ offer: 'BUY 2 GET 1 FREE' }, mrp80);
  assert.equal(b2g1.ok, true);
  assert.equal(b2g1.requiredMinSp, '53.33');
  assert.equal(b2g1.requiredMaxSp, '53.34');

  const b1g1 = evaluateOfferForProduct({ offer: 'B1G1' }, { name: 'ITEM', mrp: '100', retail: '50' });
  assert.equal(b1g1.ok, true);
  assert.equal(b1g1.status, 'matched');

  const b2g2 = evaluateOfferForProduct({ offer: 'B2G2' }, { name: 'ITEM', mrp: '120', retail: '60' });
  assert.equal(b2g2.ok, true);
  assert.equal(b2g2.status, 'matched');

  const rsOff = evaluateOfferForProduct({ offer: '₹45 OFF on MRP' }, { name: 'ITEM', mrp: '100', retail: '60' });
  assert.equal(rsOff.ok, true);
  assert.equal(rsOff.requiredSp, '55');
  assert.equal(rsOff.status, 'need_update');

  const pctOff = evaluateOfferForProduct({ offer: 'Flat 25% OFF' }, { name: 'ITEM', mrp: '200', retail: '150' });
  assert.equal(pctOff.ok, true);
  assert.equal(pctOff.requiredSp, '150');
  assert.equal(pctOff.status, 'matched');

  const pct18 = evaluateOfferForProduct({ offer: '18% OFF' }, { name: 'ITEM', mrp: '100', retail: '82' });
  assert.equal(pct18.ok, true);
  assert.equal(pct18.requiredSp, '82');
  assert.equal(pct18.status, 'matched');

  const directSp = evaluateOfferForProduct({ offer: 'Offer ₹50' }, { name: 'ITEM', mrp: '80', retail: '60' });
  assert.equal(directSp.ok, true);
  assert.equal(directSp.requiredSp, '50');
  assert.equal(directSp.status, 'need_update');
});

test('Conflicting, unsupported, mixed, or conditional offer rules are flagged as needs_review (never guessed)', () => {
  const stock = { name: 'ITEM', mrp: '100', retail: '90' };

  const conflict = evaluateOfferForProduct({ offer: 'B1G1', retail: '60' }, stock);
  assert.equal(conflict.ok, false);
  assert.equal(conflict.status, 'needs_review');
  assert.equal(conflict.conflict, true);

  for (const badRule of ['10% OFF + FREE MUG', '₹50 CASHBACK', 'COMBO WITH SUGAR', 'MIN BILL 500']) {
    const parsed = parseOfferInstruction(badRule);
    assert.equal(parsed.ok, false, `Expected unsupported rule to fail: ${badRule}`);
  }
});

// ---------------------------------------------------------------------------
// 4. Code-Only Product Matching & Duplicate Conflicts
// ---------------------------------------------------------------------------

test('Code-only matching preserves leading zeros, ignores imported names, rejects text codes, and flags conflicting duplicates', () => {
  assert.equal(normalizeOfferCode('000012345'), '000012345');
  assert.equal(normalizeOfferCode('000012345.0'), '000012345');
  assert.equal(normalizeOfferCode('SOAP BAR'), '');

  const ctx = makeContext({
    '000012345': { name: 'REAL STOCK NAME', mrp: '100', retail: '80' }
  });

  const wrongName = compareOfferItems([
    { code: '000012345', name: 'TOTALLY WRONG NAME', retail: '80' },
    { code: '', name: 'REAL STOCK NAME', retail: '80' }
  ], ctx);
  assert.equal(wrongName.results[0].status, 'matched');
  assert.equal(wrongName.results[0].item.name, 'REAL STOCK NAME');
  assert.equal(wrongName.results[1].status, 'needs_review');

  // Conflicting duplicate offer rows for same canonical CODE
  const deduped = deduplicateImportedItems([
    { code: '000012345', retail: '75' },
    { code: '000012345', retail: '65' }
  ], { preserveConflicts: true });
  assert.equal(deduped.items.length, 2);

  const dupCmp = compareOfferItems(deduped.items, ctx);
  assert.equal(dupCmp.counts.needs_review, 2);
  assert.ok(dupCmp.results.every(r => r.status === 'needs_review'));
});

// ---------------------------------------------------------------------------
// 5. Below-Cost Warning (Stock Report cost only + recurring rounding safety)
// ---------------------------------------------------------------------------

test('Below-cost check uses Stock Report cost only, flags definite loss, rounding borderline, and skips missing/incomparable cost', () => {
  const loss = evaluateOfferForProduct(
    { offer: 'B1G2', cost: '1' },
    { name: 'ITEM', mrp: '80', retail: '80', cost: '30' }
  );
  assert.equal(loss.belowCost.status, 'definite');
  assert.match(loss.belowCost.label, /Below cost by ₹3\.3/);

  const borderline = evaluateOfferForProduct(
    { offer: 'B1G2' },
    { name: 'ITEM', mrp: '80', retail: '80', cost: '26.67' }
  );
  assert.equal(borderline.belowCost.status, 'rounding_borderline');

  const noCost = evaluateOfferForProduct(
    { offer: 'B1G2' },
    { name: 'ITEM', mrp: '80', retail: '80' }
  );
  assert.equal(noCost.belowCost.status, 'unavailable');

  const cmp = compareOfferItems([
    { code: '000010001', offer: 'B1G2' }
  ], makeContext({
    '000010001': { name: 'LOSS ITEM', mrp: '80', retail: '80', cost: '30' }
  }));
  assert.equal(cmp.counts.below_cost, 1);
});

// ---------------------------------------------------------------------------
// 6. OCR Parser — CODE + Offer Instruction Extraction & Uncertain Line Flagging
// ---------------------------------------------------------------------------

test('parseOfferOcrText extracts CODE + offer rule and flags uncertain lines as needsReview', () => {
  const parsed = parseOfferOcrText([
    '000012345 B1G2',
    '000054321 18% OFF',
    '000099999 ₹45 OFF',
    'UNCLEAR LINE WITHOUT CODE 25% OFF',
    '000077777'
  ].join('\n'));

  assert.equal(parsed.items.length, 5);
  assert.equal(parsed.items[0].code, '000012345');
  assert.equal(parsed.items[0].needsReview, false);
  assert.equal(parsed.items[1].code, '000054321');
  assert.equal(parsed.items[1].needsReview, false);
  assert.equal(parsed.items[2].code, '000099999');
  assert.equal(parsed.items[2].needsReview, false);
  assert.equal(parsed.items[3].needsReview, true);
  assert.equal(parsed.items[4].needsReview, true);
});

// ---------------------------------------------------------------------------
// 7. Quick Board Editor Delete Button (CORE & NON-CORE, NO bulk delete)
// ---------------------------------------------------------------------------

test('Quick Board Editor has single exact-variant trash icon in CORE and NON-CORE with no bulk Remove Selected button', () => {
  const html = readAsset('index.html');
  const appJs = readAsset('app.js');
  const noncoreJs = readAsset('noncore.js');

  assert.match(html, /id="quickDeleteBoardBtn"/);
  assert.match(appJs, /function deleteQuickEditBoard\(/);
  assert.match(appJs, /removeBoardKeyPreservingGroup/);
  assert.ok(!appJs.includes('Remove Selected'));

  assert.match(noncoreJs, /quickEditVariantKey=null/);
  assert.match(noncoreJs, /id="nQuickDeleteBtn"/);
  assert.match(noncoreJs, /removeBoardKeyPreservingGroup\(ns\.selected,targetKey,nBaseKeyOf\)/);
  assert.ok(!noncoreJs.includes('Remove Selected'));
});

// ---------------------------------------------------------------------------
// 8. FILE TO BOARDS (renamed, multi-format, shared offer rule calculation)
// ---------------------------------------------------------------------------

test('FILE TO BOARDS detects OFFER column, computes B1G2 on Stock MRP ₹80 -> PINK paper, and flags uncertain/conflicting rows', () => {
  const bulkJs = readAsset('bulk_excel.js');
  const tutJs = readAsset('tutorial_registry.js');
  assert.match(bulkJs, /<h2>FILE TO BOARDS<\/h2>/);
  assert.ok(!bulkJs.includes('Excel -> Boards 2.0'));
  assert.match(bulkJs, /accept="\.xlsx,\.xls,\.csv,\.tsv,\.txt,image\/\*"/);
  assert.match(bulkJs, /capture="environment"/);
  assert.match(tutJs, /FILE TO BOARDS/);

  // OLE2 magic detection & HTML-table .xls fallback
  assert.equal(isLegacyBinaryXls(new Uint8Array([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1])), true);
  assert.equal(isLegacyBinaryXls(new Uint8Array([0x3C, 0x74, 0x61, 0x62])), false);
  const htmlRows = parseHtmlTableRows('<table><tr><th>CODE</th><th>OFFER</th></tr><tr><td>000012345</td><td>B1G2</td></tr></table>');
  assert.deepEqual(htmlRows, [['CODE', 'OFFER'], ['000012345', 'B1G2']]);

  const rows = [
    ['CODE', 'ITEM NAME', 'BOARD SIZE', 'COPIES', 'OFFER', 'MRP', 'SELLING PRICE', 'REVIEW NOTE'],
    ['000012345', 'BADAM PACK', '1/8', '2', 'B1G2', '999', '', ''],
    ['000012345', 'CONFLICT ROW', '1/8', '1', 'B1G1', '', '70', ''],
    ['', 'OCR UNCLEAR', '1/8', '1', '', '', '45', 'No product CODE detected in OCR line.']
  ];
  const det = detectBulkColumns(rows);
  assert.equal(det.mapping.offer, 4);
  assert.equal(det.mapping.reviewNote, 7);

  const ctx = makeContext({
    '000012345': { name: 'BADAM 500G', mrp: '80', retail: '80', cost: '30', category: 'CORE' }
  }, { focus: ['000012345'] });

  const evaluated = evaluateBulkRows(rows, det.headerRowIndex, det.mapping, ctx);
  assert.equal(evaluated.length, 3);

  // Row 1: B1G2 on Stock MRP ₹80 (ignores file MRP ₹999) -> SP 26.66 -> B1G2 -> PINK paper!
  assert.equal(evaluated[0].status, 'READY');
  assert.equal(evaluated[0].mrp, '80');
  assert.ok(['26.66', '26.67'].includes(evaluated[0].sp));
  assert.equal(evaluated[0].detectedFormat, 'B1G2');
  const fmt = boardFormat({ name: 'BADAM 500G', mrp: '80', retail: evaluated[0].sp, category: 'CORE' }, new Set(), new Set(['000012345']));
  assert.equal(fmt.format, 'B1G2');
  assert.equal(paperGroup({ format: fmt }), 'PINK');
  assert.ok(evaluated[0].warnings.some(w => /Below cost/i.test(w)));

  // Row 2: Conflicting B1G1 vs direct SP ₹70 -> REVIEW (never guessed)
  assert.equal(evaluated[1].status, 'REVIEW');

  // Row 3: Uncertain OCR line -> REVIEW even after tweaking copies
  assert.equal(evaluated[2].status, 'REVIEW');
  evaluated[2].copies = 2;
  revalidateBulkItem(evaluated[2], ctx);
  assert.equal(evaluated[2].status, 'REVIEW');
});
