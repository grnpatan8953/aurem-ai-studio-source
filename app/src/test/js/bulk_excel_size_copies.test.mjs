import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  normalizeBulkBoardSize,
  parseBulkCopiesCell,
  detectBulkColumns,
  evaluateBulkRows,
  revalidateBulkItem,
  buildBulkCorePayload,
  buildBulkNonCorePayload
} from '../../main/assets/bulk_excel.js';
import { pagePlan, pageSaverPlan, boardPhysicalSize } from '../../main/assets/preview.js';

const readAsset = name => fs.readFileSync(path.join(path.resolve('app/src/main/assets'), name), 'utf8');

function makeContext(products = {}) {
  const lookups = {};
  for (const code of Object.keys(products)) lookups[code] = [code];
  return {
    master: { products, lookups },
    focus: [],
    permanent: [],
    overrides: {}
  };
}

test('normalizeBulkBoardSize supports simple numbers, A4, text/apostrophe fractions, and Excel decimals', () => {
  // Simple whole numbers + A4
  assert.equal(normalizeBulkBoardSize('9'), '1/9');
  assert.equal(normalizeBulkBoardSize(9), '1/9');
  assert.equal(normalizeBulkBoardSize('9.0'), '1/9');
  assert.equal(normalizeBulkBoardSize('8'), '1/8');
  assert.equal(normalizeBulkBoardSize('4'), '1/4');
  assert.equal(normalizeBulkBoardSize('2'), '1/2');
  assert.equal(normalizeBulkBoardSize('1'), '1/1');
  assert.equal(normalizeBulkBoardSize('A4'), '1/1');
  assert.equal(normalizeBulkBoardSize('a4'), '1/1');
  assert.equal(normalizeBulkBoardSize('Full A4'), '1/1');
  assert.equal(normalizeBulkBoardSize('20'), '1/20');
  assert.equal(normalizeBulkBoardSize('6'), '1/6');
  assert.equal(normalizeBulkBoardSize('5'), '1/5');
  assert.equal(normalizeBulkBoardSize('3'), '1/3');

  // Text fractions & apostrophe-prefixed fractions
  assert.equal(normalizeBulkBoardSize('1/9'), '1/9');
  assert.equal(normalizeBulkBoardSize("'1/9"), '1/9');
  assert.equal(normalizeBulkBoardSize("'1/8"), '1/8');
  assert.equal(normalizeBulkBoardSize("'1/4"), '1/4');
  assert.equal(normalizeBulkBoardSize("'1/2"), '1/2');
  assert.equal(normalizeBulkBoardSize("'1/1"), '1/1');
  assert.equal(normalizeBulkBoardSize("'1/20"), '1/20');
  assert.equal(normalizeBulkBoardSize('\u2019 1 / 9'), '1/9');
  assert.equal(normalizeBulkBoardSize('1\u20444'), '1/4');

  // Excel numerical fractions
  assert.equal(normalizeBulkBoardSize('0.111111111'), '1/9');
  assert.equal(normalizeBulkBoardSize(1 / 9), '1/9');
  assert.equal(normalizeBulkBoardSize('0.111'), '1/9');
  assert.equal(normalizeBulkBoardSize('0.11'), '1/9');
  assert.equal(normalizeBulkBoardSize('0.125'), '1/8');
  assert.equal(normalizeBulkBoardSize('.125'), '1/8');
  assert.equal(normalizeBulkBoardSize('0.25'), '1/4');
  assert.equal(normalizeBulkBoardSize('0.5'), '1/2');
  assert.equal(normalizeBulkBoardSize('0.333333333'), '1/3');
  assert.equal(normalizeBulkBoardSize('0.33'), '1/3');
  assert.equal(normalizeBulkBoardSize('0.166666667'), '1/6');
  assert.equal(normalizeBulkBoardSize('0.2'), '1/5');
  assert.equal(normalizeBulkBoardSize('0.05'), '1/20');
  assert.equal(normalizeBulkBoardSize('1.0'), '1/1');

  // Unsupported / ambiguous values MUST be rejected
  for (const bad of ['7', '10', '12', '0', '-4', '1/7', '0.1', '0.12', '0.142857', '0.3', '0.75', '1.5', 'A3', 'SMALL']) {
    assert.equal(normalizeBulkBoardSize(bad), '', `Expected unsupported size rejected: ${bad}`);
  }
});

test('parseBulkCopiesCell defaults blank to 1 and rejects invalid quantities', () => {
  assert.deepEqual(parseBulkCopiesCell(''), { ok: true, copies: 1, defaulted: true });
  assert.deepEqual(parseBulkCopiesCell('   '), { ok: true, copies: 1, defaulted: true });
  assert.deepEqual(parseBulkCopiesCell('4'), { ok: true, copies: 4, defaulted: false });
  assert.deepEqual(parseBulkCopiesCell('3.0'), { ok: true, copies: 3, defaulted: false });
  assert.deepEqual(parseBulkCopiesCell('300'), { ok: true, copies: 300, defaulted: false });

  for (const bad of ['0', '-1', '1.5', '301', 'abc', '2 PCS', '1e2']) {
    assert.equal(parseBulkCopiesCell(bad).ok, false, `Expected invalid copies rejected: ${bad}`);
  }
});

test('evaluateBulkRows enforces CORE/NON-CORE sizes, exact copies, and never silently substitutes invalid size/copies across edits', () => {
  const ctx = makeContext({
    '000010001': { name: 'CORE ITEM', mrp: '100', retail: '80', main: 'FOOD' },
    '000020001': { name: 'NONCORE ITEM', mrp: '200', retail: '150', main: 'NON CORE' }
  });

  const rows = [
    ['CODE', 'BOARD SIZE', 'COPIES'],
    ['000010001', '9', '3'],             // CORE 1/9 x 3 -> READY
    ['000010001', '0.111111111', ''],    // CORE 1/9 x 1 (blank copies) -> READY
    ['000010001', 'A4', '2'],            // CORE 1/1 x 2 -> READY
    ['000010001', '5', '1'],             // CORE 1/5 (NON-CORE only) -> REVIEW
    ['000020001', '5', '4'],             // NON-CORE 1/5 x 4 -> READY
    ['000020001', "'1/4", '2'],          // NON-CORE 1/4 x 2 -> READY
    ['000010001', '7', '2'],             // Invalid size -> REVIEW (must NOT become 1/8)
    ['000010001', '4', '0']              // Invalid copies -> REVIEW (must NOT become 1)
  ];

  const det = detectBulkColumns(rows);
  assert.equal(det.mapping.size, 1);
  assert.equal(det.mapping.copies, 2);

  const out = evaluateBulkRows(rows, det.headerRowIndex, det.mapping, ctx);
  assert.equal(out[0].status, 'READY');
  assert.equal(out[0].size, '1/9');
  assert.equal(out[0].copies, 3);
  assert.deepEqual(buildBulkCorePayload(out[0]).size, '1/9');
  assert.deepEqual(buildBulkCorePayload(out[0]).copies, 3);

  assert.equal(out[1].status, 'READY');
  assert.equal(out[1].size, '1/9');
  assert.equal(out[1].copies, 1);
  assert.equal(out[1].copiesDefaulted, true);

  assert.equal(out[2].status, 'READY');
  assert.equal(out[2].size, '1/1');
  assert.equal(out[2].copies, 2);

  assert.equal(out[3].status, 'REVIEW');
  assert.match(out[3].issues.join(' '), /NON-CORE only/i);

  assert.equal(out[4].status, 'READY');
  assert.equal(out[4].size, '1/5');
  assert.equal(out[4].copies, 4);
  assert.equal(buildBulkNonCorePayload(out[4]).size, '1/5');
  assert.equal(buildBulkNonCorePayload(out[4]).copies, 4);

  assert.equal(out[5].status, 'READY');
  assert.equal(out[5].size, '1/4');
  assert.equal(out[5].copies, 2);

  // Editing name MUST NOT silently clear invalid size or invalid copies!
  assert.equal(out[6].status, 'REVIEW');
  assert.equal(out[6].size, '');
  out[6].displayName = 'RENAMED ITEM';
  revalidateBulkItem(out[6], ctx);
  assert.equal(out[6].status, 'REVIEW');
  assert.equal(out[6].size, '');

  assert.equal(out[7].status, 'REVIEW');
  assert.equal(out[7].copies, '0');
  out[7].displayName = 'RENAMED ITEM';
  revalidateBulkItem(out[7], ctx);
  assert.equal(out[7].status, 'REVIEW');
  assert.equal(out[7].copies, '0');
});

test('Standard pagePlan and Page Saver generate exact physical copy counts and preserve 1/9 dimensions', () => {
  const phys9 = boardPhysicalSize('1/9');
  assert.equal(phys9.w, 99);
  assert.equal(phys9.h, 70);

  const items = [
    { product: { code: '000010001' }, choice: { size: '1/9', copies: 10 } },
    { product: { code: '000010002' }, choice: { size: '1/4', copies: 3 } }
  ];

  const stdPages = pagePlan(items);
  const stdTotalBoards = stdPages.reduce((n, p) => n + p.items.length, 0);
  assert.equal(stdTotalBoards, 13);
  assert.equal(stdPages.filter(p => p.size === '1/9').length, 2); // 9 + 1

  const saverPages = pageSaverPlan(items, 3);
  const saverTotalBoards = saverPages.reduce((n, p) => n + p.items.length, 0);
  assert.equal(saverTotalBoards, 13);
});

test('auremAddBulkCoreBoards and auremAddBulkNonCoreBoards reject invalid size/copies instead of substituting', () => {
  const appJs = readAsset('app.js');
  const ncJs = readAsset('noncore.js');
  assert.match(appJs, /Unsupported CORE board size/);
  assert.match(appJs, /Invalid copies/);
  assert.match(ncJs, /Unsupported NON-CORE board size/);
  assert.match(ncJs, /Invalid copies/);
});
