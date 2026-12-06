import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeBulkSize,
  normalizeBulkCopies,
  applyBulkEditToMap,
  undoBulkEditOnMap,
  computeDualPriceMetrics,
  findStockProductsByFilters
} from '../../main/assets/phase1_helpers.js';

test('normalizeBulkSize & normalizeBulkCopies validate strictly', () => {
  const sizes = new Set(['1/20', '1/9', '1/8', '1/4', '1/3', '1/2', '1/1']);
  assert.equal(normalizeBulkSize('', sizes), '');
  assert.equal(normalizeBulkSize('1/4', sizes), '1/4');
  assert.equal(normalizeBulkSize('1/12', sizes), null);

  assert.equal(normalizeBulkCopies(''), null);
  assert.equal(normalizeBulkCopies(null), null);
  assert.equal(normalizeBulkCopies('12'), 12);
  assert.ok(Number.isNaN(normalizeBulkCopies('0')));
  assert.ok(Number.isNaN(normalizeBulkCopies('301')));
  assert.ok(Number.isNaN(normalizeBulkCopies('2.5')));
});

test('applyBulkEditToMap updates only target size/copies and preserves unmodified fields & Focus boards', () => {
  const validSizes = new Set(['1/20', '1/9', '1/8', '1/4', '1/3', '1/2', '1/1']);
  const selected = {
    '000012345': { name: 'SURF EXCEL', size: '1/8', copies: 2, format: 'FLAT ₹5 OFF', focus: true, manualPrice: '' },
    '000099999': { name: 'DOVE SOAP', size: '1/4', copies: 3, format: 'MRP ₹100 / SP ₹90', focus: false, manualPrice: '90' },
    '000077777': { name: 'GLASS BOWL SET', size: '1/9', copies: 1, kind: 'final', gujaratiName: 'કાચનો બાઉલ', dualPrice: true, sp2: '149' }
  };

  // Size-only bulk edit on selected subset preserves copies & other fields
  const resSizeOnly = applyBulkEditToMap(selected, ['000012345'], { size: '1/2', copies: '', validSizes });
  assert.equal(resSizeOnly.ok, true);
  assert.equal(resSizeOnly.changedCount, 1);
  assert.equal(resSizeOnly.nextMap['000012345'].size, '1/2');
  assert.equal(resSizeOnly.nextMap['000012345'].copies, 2);
  assert.equal(resSizeOnly.nextMap['000012345'].format, 'FLAT ₹5 OFF');
  assert.equal(resSizeOnly.nextMap['000012345'].focus, true);
  // Unselected item untouched
  assert.equal(resSizeOnly.nextMap['000099999'].size, '1/4');

  // Copies-only bulk edit across all items
  const resCopiesOnly = applyBulkEditToMap(resSizeOnly.nextMap, Object.keys(selected), { size: '', copies: '5', validSizes });
  assert.equal(resCopiesOnly.ok, true);
  assert.equal(resCopiesOnly.changedCount, 3);
  assert.equal(resCopiesOnly.nextMap['000077777'].size, '1/9');
  assert.equal(resCopiesOnly.nextMap['000077777'].copies, 5);
  assert.equal(resCopiesOnly.nextMap['000077777'].gujaratiName, 'કાચનો બાઉલ');
  assert.equal(resCopiesOnly.nextMap['000077777'].dualPrice, true);
  assert.equal(resCopiesOnly.nextMap['000077777'].sp2, '149');

  // Undo restores exact prior size and copies
  const undone = undoBulkEditOnMap(resCopiesOnly.nextMap, resCopiesOnly.snapshot);
  assert.equal(undone.ok, true);
  assert.equal(undone.restoredCount, 3);
  assert.deepEqual(undone.nextMap, resSizeOnly.nextMap);
});

test('applyBulkEditToMap rejects invalid inputs cleanly', () => {
  const validSizes = new Set(['1/4', '1/2']);
  const selected = { '000012345': { name: 'ITEM', size: '1/4', copies: 1 } };

  assert.equal(applyBulkEditToMap(selected, [], { size: '1/2', validSizes }).ok, false);
  assert.equal(applyBulkEditToMap(selected, ['000012345'], { size: '', copies: '', validSizes }).ok, false);
  assert.equal(applyBulkEditToMap(selected, ['000012345'], { size: '1/99', validSizes }).ok, false);
  assert.equal(applyBulkEditToMap(selected, ['000012345'], { copies: '500', validSizes }).ok, false);
});

test('computeDualPriceMetrics enlarges dual price numerals without horizontal or vertical collision in all 4 modes', () => {
  const combos = [
    { hasGujarati: false, hasWarranty: false },
    { hasGujarati: true, hasWarranty: false },
    { hasGujarati: false, hasWarranty: true },
    { hasGujarati: true, hasWarranty: true }
  ];

  for (const combo of combos) {
    for (const [pr1, pr2] of [['99', '149'], ['1299', '1499'], ['12999', '19999']]) {
      const m = computeDualPriceMetrics({ pr1, pr2, ...combo, second: false });
      // Larger bold fonts across variants
      assert.ok(m.f1 >= 188, `f1 should be enlarged (got ${m.f1})`);
      assert.ok(m.f2 >= 172, `f2 should be enlarged (got ${m.f2})`);
      assert.ok(m.w1 <= 358 && m.w2 <= 254, 'price widths stay bounded');
      // Left price sits safely left of divider (divX = 486) and right of rupee1X (26)
      assert.ok(m.cx1 - m.w1 / 2 > m.rupee1X + 42, 'left price clears ₹ symbol');
      assert.ok(m.cx1 + m.w1 / 2 <= m.divX - 10, 'left price clears divider line');
      // Right price sits safely right of rupee2X (502) and left of ONLY label edge
      assert.ok(m.cx2 - m.w2 / 2 > m.rupee2X + 42, 'right price clears second ₹ symbol');
      assert.ok(m.cx2 + m.w2 / 2 < m.onlyX - 110, 'right price clears ONLY label');
      // Vertical safety: bottom border of top zone clears Gujarati (singleY=406, twoY0=354) and bottom line (705)
      if (combo.hasGujarati) {
        assert.ok(m.py <= 284, `Gujarati py=${m.py} stays well above Gujarati baseline 354`);
      } else {
        assert.ok(m.py <= 374, `Standard py=${m.py} stays centered above item name`);
      }
      if (combo.hasWarranty) {
        assert.ok(m.divT >= 100, `Divider top=${m.divT} clears warranty banner`);
      }
    }
  }
});

test('findStockProductsByFilters supports combinable MRP, SP, Name modes, Machine Code, and leading zeros without mutating master', () => {
  const looseMaster = [
    { machine: '01', bansal: '002000102', name: 'L.SUGAR BULK-1 kg' },
    { machine: '05', bansal: '002019980', name: 'L.ATTA BULK-1 nos' }
  ];
  const master = {
    products: {
      '002019980': { name: 'L.ATTA BULK-1 nos', mrp: '45', retail: '32.5', section: 'NON-CORE', cost: '29', stock: '120', stockUnit: 'KG' },
      '002000102': { name: 'L.SUGAR BULK-1 kg', mrp: '50', retail: '42', section: 'NON-CORE' },
      '000010500': { name: 'SURF EXCEL EASY WASH 1KG', mrp: '140', retail: '119', category: 'DETERGENT' },
      '000010501': { name: 'EASY CLEAN FLOOR MOP', mrp: '140', retail: '119', section: 'NON-CORE' }
    }
  };
  const masterSnapshot = structuredClone(master);

  // Empty criteria returns empty
  assert.equal(findStockProductsByFilters(master, {}, looseMaster).hasCriteria, false);

  // Leading-zero Bansal CODE filter
  const codeHit = findStockProductsByFilters(master, { bansalCode: '0000105' }, looseMaster);
  assert.equal(codeHit.totalCount, 2);
  assert.equal(codeHit.matches[0].code, '000010500');

  // Machine code 5 -> 05 maps via looseMaster to 002019980
  const machHit = findStockProductsByFilters(master, { machineCode: '5' }, looseMaster);
  assert.equal(machHit.totalCount, 1);
  assert.equal(machHit.matches[0].code, '002019980');
  assert.equal(machHit.matches[0].machineCode, '05');

  // Combinable MRP + SP + startsWith vs contains Name
  const containsHit = findStockProductsByFilters(master, { mrp: '140', sp: '119', name: 'EASY', matchMode: 'contains' }, looseMaster);
  assert.equal(containsHit.totalCount, 2);

  const startsHit = findStockProductsByFilters(master, { mrp: '140', sp: '119', name: 'EASY', matchMode: 'startsWith' }, looseMaster);
  assert.equal(startsHit.totalCount, 1);
  assert.equal(startsHit.matches[0].code, '000010501');

  // Zero mutation of REG-STAT master
  assert.deepEqual(master, masterSnapshot);
});
