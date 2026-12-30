import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { boardFormat, SUPPORTED_CORE_MANUAL_FORMATS } from '../../main/assets/core.js';
import { findStockProductsByFilters } from '../../main/assets/phase1_helpers.js';
import { a4Svg } from '../../main/assets/preview.js';
import {
  findGroupVariants,
  variantSettingsMatch,
  findMatchingVariantForSize,
  shouldIgnoreDuplicateScan
} from '../../main/assets/floor_walk_helpers.js';
import {
  validateCampaignDates,
  extractFocusItemsFromContext,
  compareOfferItems,
  parseOfferOcrText,
  classifyCompactOfferGroup,
  isLegacyBinaryXls,
  parseHtmlTableRows
} from '../../main/assets/offer_manager_helpers.js';
import {
  createVkf9Record,
  updateVkf9RecordCompletion,
  updateVkf9RecordReminder,
  filterVkf9Records
} from '../../main/assets/vkf9_manager_helpers.js';
import {
  DEFAULT_REMINDER_TIME,
  buildReminderTimestampMs,
  formatReminderLabel,
  scheduleSharedReminder,
  cancelSharedReminder,
  getReminderPermissionStatus
} from '../../main/assets/reminders.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ASSETS_DIR = path.resolve(__dirname, '../../main/assets');

test('B1G2 automatic classification rounding matrix & manual B1G2 format', () => {
  assert.ok(SUPPORTED_CORE_MANUAL_FORMATS.includes('B1G2'));
  const idxB1G1 = SUPPORTED_CORE_MANUAL_FORMATS.indexOf('B1G1');
  const idxB1G2 = SUPPORTED_CORE_MANUAL_FORMATS.indexOf('B1G2');
  const idxB2G2 = SUPPORTED_CORE_MANUAL_FORMATS.indexOf('B2G2');
  assert.ok(idxB1G1 >= 0 && idxB1G2 === idxB1G1 + 1 && idxB2G2 === idxB1G2 + 1);

  const cases = [
    ['80', '26.66', 'B1G2'],
    ['80', '26.67', 'B1G2'],
    ['100', '33.33', 'B1G2'],
    ['100', '33.34', 'B1G2'],
    ['200', '66.66', 'B1G2'],
    ['200', '66.67', 'B1G2'],
    ['90', '30', 'B1G2'],
    ['80', '40', 'B1G1']
  ];
  for (const [mrp, retail, expected] of cases) {
    const res = boardFormat({ code: '1', name: 'TEST', mrp, retail });
    assert.equal(res.format, expected, `MRP ${mrp} / SP ${retail} should be ${expected}`);
  }
  for (const [mrp, retail] of [['80', '26.65'], ['80', '26.68']]) {
    const res = boardFormat({ code: '1', name: 'TEST', mrp, retail });
    assert.notEqual(res.format, 'B1G2', `MRP ${mrp} / SP ${retail} must NOT be B1G2`);
  }

  const manual = boardFormat({ code: '1', name: 'TEST', mrp: '100', retail: '60' }, new Set(), new Set(), 'B1G2');
  assert.equal(manual.format, 'B1G2');
});

test('Stock Product Finder supports exact, startsWith, contains, uom, and leading-zero codes', () => {
  const master = {
    products: {
      '000101': { code: '000101', name: 'TATA SALT 1KG', mrp: '30', retail: '28', unit: '1 KG', barcode: '0890123456' },
      '000102': { code: '000102', name: 'TATA SALT LITE 1KG', mrp: '45', retail: '42', unit: '1 KG', barcode: '0890123457' },
      '000201': { code: '000201', name: 'ROCK SALT 500G', mrp: '35', retail: '30', unit: '500 GM', barcode: '0011223344' }
    }
  };
  const exact = findStockProductsByFilters(master, { name: 'TATA SALT 1KG', matchMode: 'exact' });
  assert.equal(exact.matches.length, 1);
  assert.equal(exact.matches[0].code, '000101');

  const starts = findStockProductsByFilters(master, { name: 'TATA', matchMode: 'startsWith' });
  assert.equal(starts.matches.length, 2);

  const contains = findStockProductsByFilters(master, { name: 'SALT', matchMode: 'contains' });
  assert.equal(contains.matches.length, 3);

  const byUom = findStockProductsByFilters(master, { name: 'SALT', uom: '500' });
  assert.equal(byUom.matches.length, 1);
  assert.equal(byUom.matches[0].code, '000201');

  const byCode = findStockProductsByFilters(master, { bansalCode: '000102' });
  assert.equal(byCode.matches.length, 1);
  assert.equal(byCode.matches[0].code, '000102');
});

test('a4Svg emits data-preview-edit-key ONLY when interactive is true', () => {
  const prod = { code: '000123', name: 'SAMPLE ITEM', mrp: '100', retail: '80', unit: 'PCS' };
  const page = {
    size: '1/8',
    cols: 2,
    rows: 4,
    items: [
      {
        product: prod,
        format: boardFormat(prod),
        choice: { size: '1/8', name: 'SAMPLE ITEM', qty: '1', unit: 'PCS', style20: 'classic' }
      }
    ]
  };
  const exportSvg = a4Svg(page);
  assert.ok(!exportSvg.includes('data-preview-edit-key'));

  const interactiveSvg = a4Svg(page, { interactive: true });
  assert.ok(interactiveSvg.includes('data-preview-edit-key="000123"'));
});

test('Floor Walk repeat scan detection & camera debounce helpers', () => {
  const selected = {
    '0001': { code: '0001', size: '1/8', copies: 2, mrpOverride: '', spOverride: '', manualFormat: '', style20: 'a' },
    '0001::v2': { code: '0001', size: '1/4', copies: 1, mrpOverride: '100', spOverride: '80', manualFormat: '', style20: 'a' },
    '0002': { code: '0002', size: '1/8', copies: 1 }
  };
  const getBase = k => String(k).split('::')[0];
  const variants = findGroupVariants(selected, '0001', getBase);
  assert.equal(variants.length, 2);

  const matchSame = findMatchingVariantForSize(variants, '1/8', { mrpOverride: '', spOverride: '', manualFormat: '', style20: 'a' }, 'core');
  assert.equal(matchSame?.[0], '0001');
  const matchDiff = findMatchingVariantForSize(variants, '1/4', { mrpOverride: '', spOverride: '', manualFormat: '', style20: 'a' }, 'core');
  assert.equal(matchDiff, null);
  assert.equal(variantSettingsMatch(selected['0001'], selected['0001'], 'core'), true);

  assert.equal(shouldIgnoreDuplicateScan('8901234', 1000, '8901234', 1800, 1200), true);
  assert.equal(shouldIgnoreDuplicateScan('8901234', 1000, '8901234', 2500, 1200), false);
  assert.equal(shouldIgnoreDuplicateScan('8901234', 1000, '8909999', 1500, 1200), false);
});

test('Offer Manager optional dates, FOCUS extraction, compare engine, OCR & xls helpers', () => {
  assert.equal(validateCampaignDates('', '', { optional: true }).ok, true);
  assert.equal(validateCampaignDates('', '', { optional: false }).ok, false);

  const ctx = {
    importedAt: '2026-12-27T09:00:00.000Z',
    focus: ['0001', '0001'],
    nonCoreFocus: ['0002'],
    master: {
      products: {
        '0001': { code: '0001', name: 'SUGAR 1KG', mrp: '50', retail: '35' },
        '0002': { code: '0002', name: 'AMBIGUOUS ITEM', mrp: '100', retail: '90' },
        '0003': { code: '0003', name: 'AMBIGUOUS ITEM', mrp: '120', retail: '110' }
      },
      lookups: {}
    }
  };
  const focus = extractFocusItemsFromContext(ctx);
  assert.equal(focus.core.length, 1);
  assert.equal(focus.noncore.length, 1);

  const cmp = compareOfferItems([
    { code: '0001', name: 'SUGAR 1KG', retail: '35' },
    { code: '0002', name: 'AMBIGUOUS ITEM', retail: '85' },
    { code: '', name: 'AMBIGUOUS ITEM', retail: '90' },
    { code: '9999', name: 'UNKNOWN', retail: '20' }
  ], ctx);
  assert.equal(cmp.counts.matched, 1);
  assert.equal(cmp.counts.need_update, 1);
  assert.equal(cmp.counts.needs_review, 1);
  assert.equal(cmp.counts.not_found, 1);
  assert.ok(cmp.results[1].detail.includes('Current ₹90 → Offer ₹85'));

  const ocr = parseOfferOcrText('0890123456789 MILK 500ML ₹30 ₹28\nPARTIAL ITEM ₹55');
  assert.equal(ocr.items.length, 2);
  assert.equal(ocr.items[0].code, '0890123456789');
  assert.equal(ocr.items[0].retail, '28');
  assert.equal(ocr.items[1].needsReview, true);

  assert.equal(isLegacyBinaryXls(new Uint8Array([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1])), true);
  assert.equal(isLegacyBinaryXls(new Uint8Array([0x50, 0x4B, 0x03, 0x04, 0, 0, 0, 0])), false);
  const htmlRows = parseHtmlTableRows('<table><tr><th>CODE</th><th>NAME</th></tr><tr><td>0001</td><td>TEA</td></tr></table>');
  assert.deepEqual(htmlRows, [['CODE', 'NAME'], ['0001', 'TEA']]);

  assert.equal(classifyCompactOfferGroup({ action: 'start', status: 'pending' }, {}), 'to_start');
  assert.equal(classifyCompactOfferGroup({ action: 'start', status: 'completed' }, { endDate: '2026-12-30' }, '2026-12-27'), 'running');
  assert.equal(classifyCompactOfferGroup({ action: 'expiry', status: 'pending', dueDate: '2026-12-27' }, {}, '2026-12-27'), 'to_close');
});

test('VKF9 free-text reasons (EN + GU), legacy search, optional period/reminder & completion toggles', () => {
  const gu = createVkf9Record({
    id: 'vkf9_gu',
    productName: 'OIL 1L',
    barcode: '000999',
    previousSp: '150',
    newSp: '140',
    reason: 'હરીફ કિંમત મેચ',
    periodStart: '2026-12-27',
    periodEnd: '2026-12-31',
    reminderEnabled: true,
    reminderDate: '2026-12-31',
    reminderTime: '21:00'
  });
  assert.equal(gu.ok, true);
  assert.equal(gu.record.reason, 'હરીફ કિંમત મેચ');
  assert.equal(gu.record.periodEnd, '2026-12-31');
  assert.equal(gu.record.reminderEnabled, true);

  const legacy = createVkf9Record({
    id: 'vkf9_old',
    newSp: '99',
    selectedReason: 'Supplier Price Correction'
  }).record;

  assert.equal(filterVkf9Records([gu.record, legacy], { search: 'હરીફ' }).length, 1);
  assert.equal(filterVkf9Records([gu.record, legacy], { search: 'Supplier' }).length, 1);

  const withInit = updateVkf9RecordCompletion([gu.record], 'vkf9_gu', 'initial', '2026-12-27T10:00:00.000Z');
  assert.ok(withInit[0].initialDoneAt);
  assert.equal(withInit[0].closingDoneAt, '');
  const withClose = updateVkf9RecordCompletion(withInit, 'vkf9_gu', 'closing', '2026-12-31T21:05:00.000Z');
  assert.ok(withClose[0].closingDoneAt);
  assert.equal(withClose[0].newSp, '140'); // audit field immutable

  const remOff = updateVkf9RecordReminder(withClose, 'vkf9_gu', { reminderEnabled: false });
  assert.equal(remOff[0].reminderEnabled, false);
  assert.equal(remOff[0].reason, 'હરીફ કિંમત મેચ'); // audit field immutable
});

test('Shared reminders helper formats times and degrades cleanly on web', () => {
  assert.equal(DEFAULT_REMINDER_TIME, '21:00');
  const ts = buildReminderTimestampMs('2099-01-15', '21:00');
  assert.ok(ts && ts > Date.now());
  assert.ok(formatReminderLabel('2099-01-15', '21:00').length > 0);
  assert.equal(getReminderPermissionStatus().platform, 'web');
  const webSched = scheduleSharedReminder({ id: 't1', title: 'Test', body: 'Body', triggerAtMs: ts });
  assert.equal(webSched.ok, true);
  assert.equal(webSched.mode, 'saved_only');
  assert.equal(cancelSharedReminder('t1').ok, true);
});

test('Service worker & critical UI wiring checks (keyboard fix, no VKF9 dropdown)', () => {
  const swJs = fs.readFileSync(path.join(ASSETS_DIR, 'sw.js'), 'utf8');
  const vkf9Js = fs.readFileSync(path.join(ASSETS_DIR, 'vkf9_manager.js'), 'utf8');
  const omJs = fs.readFileSync(path.join(ASSETS_DIR, 'offer_manager.js'), 'utf8');
  const appJs = fs.readFileSync(path.join(ASSETS_DIR, 'app.js'), 'utf8');

  assert.ok(swJs.includes('./reminders.js'));
  assert.ok(!vkf9Js.includes('vkf9ReasonSelect'), 'VKF9 dropdown must be removed');
  assert.ok(vkf9Js.includes('vkf9ReasonInput'), 'VKF9 free-text reason input required');
  assert.ok(vkf9Js.includes('updateHistoryListDom()'), 'VKF9 history search must update list in place');
  assert.ok(!omJs.includes('omConfirmDates'), 'Compulsory datesConfirmed checkbox must be removed');
  assert.ok(appJs.includes('window.auremOpenReminderTarget'));
});
