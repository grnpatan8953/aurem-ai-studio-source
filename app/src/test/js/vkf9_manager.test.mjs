import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  VKF9_STORAGE_KEY,
  VKF9_REASONS,
  cleanLeadingZeroCode,
  parsePositiveSellingPrice,
  resolveVkf9Reason,
  lookupVkf9Product,
  searchVkf9Products,
  createVkf9Record,
  appendVkf9Record,
  getRecordDisplayTitle,
  filterVkf9Records,
  mergeVkf9Records
} from '../../main/assets/vkf9_manager_helpers.js';

import {
  isForbiddenSecurityKey,
  summarizeBusinessData,
  buildBackupZipBytes,
  parseAndVerifyBackupBytes,
  mergeRecordValue
} from '../../main/assets/backup.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ASSETS_DIR = path.resolve(__dirname, '../../main/assets');

function sampleMaster() {
  return {
    products: {
      '000123456': {
        code: '000123456',
        name: 'TATA SALT 1KG',
        barcode: '08904043901015',
        mrp: '30',
        retail: '28'
      },
      '000789012': {
        code: '000789012',
        name: 'NO PRICE ITEM',
        barcode: '0012345678901',
        mrp: '',
        retail: ''
      }
    },
    lookups: {
      '08904043901015': ['000123456'],
      '0012345678901': ['000789012']
    }
  };
}

test('Only New SP (> 0 numeric) and non-empty Reason are mandatory', () => {
  // Missing / zero / negative / non-numeric New SP rejected
  assert.equal(parsePositiveSellingPrice('').ok, false);
  assert.equal(parsePositiveSellingPrice('0').ok, false);
  assert.equal(parsePositiveSellingPrice('-10').ok, false);
  assert.equal(parsePositiveSellingPrice('abc').ok, false);
  assert.equal(parsePositiveSellingPrice('29.99').ok, true);
  assert.equal(parsePositiveSellingPrice('₹1,250.50').value, 1250.5);

  // Reason validation including "Other" requiring custom reason
  assert.equal(resolveVkf9Reason('', '').ok, false);
  assert.equal(resolveVkf9Reason('   ', '   ').ok, false);
  assert.equal(resolveVkf9Reason('Other', '   ').ok, false);
  assert.deepEqual(
    resolveVkf9Reason('Other', 'Manager approved weekend drop'),
    { ok: true, reason: 'Manager approved weekend drop', selectedReason: 'Other', error: '' }
  );
  assert.equal(resolveVkf9Reason('Clearance', '').ok, true);

  // Record creation fails when New SP or Reason is missing/whitespace
  assert.equal(createVkf9Record({ newSp: '', selectedReason: 'Clearance' }).ok, false);
  assert.equal(createVkf9Record({ newSp: '99', selectedReason: '   ', customReason: '  ' }).ok, false);
  assert.equal(createVkf9Record({ newSp: '99', selectedReason: 'Other', customReason: '   ' }).ok, false);

  // Verify exact 8 required reason options exist
  assert.deepEqual(VKF9_REASONS, [
    'Supplier Price Correction',
    'Competitor Price Matching',
    'Margin Adjustment',
    'Promotional Price',
    'Clearance',
    'Superior Instruction',
    'Correction of Mistake',
    'Other'
  ]);
});

test('Saves cleanly without barcode, without product identification, and without Previous SP', () => {
  const minimal = createVkf9Record({
    newSp: '149',
    selectedReason: 'Superior Instruction',
    createdAt: '2026-12-25T10:15:00.000Z'
  });

  assert.equal(minimal.ok, true);
  assert.equal(minimal.record.barcode, '');
  assert.equal(minimal.record.productName, '');
  assert.equal(minimal.record.bansalCode, '');
  assert.equal(minimal.record.previousSp, '');
  assert.equal(minimal.record.newSp, '149');
  assert.equal(minimal.record.reason, 'Superior Instruction');
  assert.ok(minimal.record.id.startsWith('vkf9_'));
  assert.equal(minimal.record.createdAt, '2026-12-25T10:15:00.000Z');
  assert.equal(getRecordDisplayTitle(minimal.record), 'Unidentified Product');

  // "Other" with custom reason satisfies mandatory Reason without notes
  const otherMinimal = createVkf9Record({
    newSp: '55.50',
    selectedReason: 'Other',
    customReason: 'Damaged outer carton discount'
  });
  assert.equal(otherMinimal.ok, true);
  assert.equal(otherMinimal.record.reason, 'Damaged outer carton discount');
  assert.equal(otherMinimal.record.newSp, '55.5');
  assert.equal(otherMinimal.record.notes, '');
});

test('Previous SP auto-fetch reads master.products[code].retail, preserves leading zeros, and stays immutable snapshot', () => {
  const master = sampleMaster();
  assert.equal(cleanLeadingZeroCode("'000123456.0"), '000123456');

  // Lookup by barcode with leading zeros
  const hit = lookupVkf9Product('08904043901015', master);
  assert.equal(hit.status, 'MATCH');
  assert.equal(hit.barcode, '08904043901015');
  assert.equal(hit.code, '000123456');
  assert.equal(hit.productName, 'TATA SALT 1KG');
  assert.equal(hit.previousSp, '28');

  // Product with no retail price returns empty string (never invented)
  const noPrice = lookupVkf9Product('0012345678901', master);
  assert.equal(noPrice.status, 'MATCH');
  assert.equal(noPrice.previousSp, '');

  // Optional search works
  const found = searchVkf9Products('salt', master);
  assert.equal(found.length, 1);
  assert.equal(found[0].code, '000123456');

  // Save snapshot
  const saved = createVkf9Record({
    productName: hit.productName,
    barcode: hit.barcode,
    bansalCode: hit.code,
    previousSp: hit.previousSp,
    newSp: '26',
    selectedReason: 'Competitor Price Matching',
    stockSnapshotAt: '2026-12-24T07:00:00.000Z',
    stockFile: 'REG-STAT-DEC.xlsx',
    operator: 'Mahir'
  });
  assert.equal(saved.ok, true);

  // Mutating master later MUST NOT alter saved historical Previous SP snapshot
  master.products['000123456'].retail = '35';
  assert.equal(saved.record.previousSp, '28');
  assert.equal(saved.record.stockSnapshotAt, '2026-12-24T07:00:00.000Z');
  assert.equal(Object.isFrozen(saved.record), true);
});

test('Append-only history orders newest first and filters by Name, Barcode, Code, Reason, and Date', () => {
  const r1 = createVkf9Record({
    id: 'vkf9_1',
    createdAt: '2026-12-20T09:00:00.000Z',
    productName: 'TATA SALT 1KG',
    barcode: '08904043901015',
    bansalCode: '000123456',
    previousSp: '28',
    newSp: '27',
    selectedReason: 'Competitor Price Matching'
  }).record;

  const r2 = createVkf9Record({
    id: 'vkf9_2',
    createdAt: '2026-12-25T11:30:00.000Z',
    productName: 'SUNFLOWER OIL 1L',
    barcode: '000999888777',
    bansalCode: '000555666',
    previousSp: '140',
    newSp: '132',
    selectedReason: 'Promotional Price'
  }).record;

  const r3 = createVkf9Record({
    id: 'vkf9_3',
    createdAt: '2026-12-25T14:00:00.000Z',
    newSp: '99',
    selectedReason: 'Other',
    customReason: 'Shelf clearance special'
  }).record;

  let history = [];
  history = appendVkf9Record(history, r1);
  history = appendVkf9Record(history, r2);
  history = appendVkf9Record(history, r3);
  // Re-appending same ID does not duplicate
  history = appendVkf9Record(history, r2);
  assert.equal(history.length, 3);
  assert.deepEqual(history.map(x => x.id), ['vkf9_3', 'vkf9_2', 'vkf9_1']);

  assert.equal(filterVkf9Records(history, { search: '08904043901015' }).length, 1);
  assert.equal(filterVkf9Records(history, { search: '000555666' }).length, 1);
  assert.equal(filterVkf9Records(history, { search: 'salt' }).length, 1);
  assert.equal(filterVkf9Records(history, { search: 'clearance' }).length, 1);
  assert.equal(filterVkf9Records(history, { reason: 'Promotional Price' }).length, 1);
  assert.equal(filterVkf9Records(history, { dateIso: '2026-12-25' }).length, 2);
});

test('VKF9 records round-trip cleanly through Backup/Restore with append-only merge deduplication', async () => {
  assert.equal(isForbiddenSecurityKey(VKF9_STORAGE_KEY), false);

  const recA = createVkf9Record({
    id: 'vkf9_bk_a',
    createdAt: '2026-12-22T08:00:00.000Z',
    productName: 'PARLE G 1KG',
    barcode: '008901719101',
    bansalCode: '000010101',
    previousSp: '95',
    newSp: '90',
    selectedReason: 'Margin Adjustment',
    operator: 'Staff A'
  }).record;

  const recB = createVkf9Record({
    id: 'vkf9_bk_b',
    createdAt: '2026-12-24T12:00:00.000Z',
    newSp: '45',
    selectedReason: 'Correction of Mistake'
  }).record;

  const idbSnapshot = {
    [VKF9_STORAGE_KEY]: [recA],
    googleIdToken: 'DO_NOT_EXPORT',
    ownerControlLease: 'DO_NOT_EXPORT'
  };

  const summary = summarizeBusinessData(idbSnapshot, {});
  assert.equal(summary.vkf9Records, 1);

  const { zipBytes } = await buildBackupZipBytes({ idbRecords: idbSnapshot, localPrefs: {} }, { appVersion: '8.0' });
  const parsed = await parseAndVerifyBackupBytes(zipBytes);

  assert.equal(parsed.idbRecords.googleIdToken, undefined);
  assert.equal(parsed.idbRecords.ownerControlLease, undefined);
  assert.equal(parsed.idbRecords[VKF9_STORAGE_KEY].length, 1);
  assert.equal(parsed.idbRecords[VKF9_STORAGE_KEY][0].barcode, '008901719101');
  assert.equal(parsed.idbRecords[VKF9_STORAGE_KEY][0].previousSp, '95');

  // Tampered duplicate in incoming backup MUST NOT overwrite existing historical record
  const tamperedRecA = { ...recA, newSp: '1', reason: 'TAMPERED' };
  const merged = mergeRecordValue(
    VKF9_STORAGE_KEY,
    [recA, recB],
    [tamperedRecA, ...parsed.idbRecords[VKF9_STORAGE_KEY]]
  );
  assert.equal(merged.length, 2);
  const keptA = merged.find(r => r.id === 'vkf9_bk_a');
  assert.equal(keptA.newSp, '90');
  assert.equal(keptA.reason, 'Margin Adjustment');
  assert.equal(merged[0].id, 'vkf9_bk_b'); // reverse chronological

  assert.equal(mergeVkf9Records([recA], [recA, recB]).length, 2);
});

test('VKF9 Manager is properly wired into index.html, app.js, backup.js, sw.js without disturbing Offer Manager', () => {
  const indexHtml = fs.readFileSync(path.join(ASSETS_DIR, 'index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ASSETS_DIR, 'app.js'), 'utf8');
  const swJs = fs.readFileSync(path.join(ASSETS_DIR, 'sw.js'), 'utf8');
  const vkf9Js = fs.readFileSync(path.join(ASSETS_DIR, 'vkf9_manager.js'), 'utf8');

  assert.ok(indexHtml.includes('id="switchVkf9"'));
  assert.ok(indexHtml.includes('id="vkf9ManagerMount"'));
  assert.ok(indexHtml.includes('vkf9_manager.css'));
  // Offer Manager stays intact
  assert.ok(indexHtml.includes('id="switchOffers"'));
  assert.ok(indexHtml.includes('id="offerManagerMount"'));

  assert.ok(appJs.includes('mountVkf9Manager'));
  assert.ok(appJs.includes("targetMode==='vkf9'"));
  assert.ok(appJs.includes('mountOfferManager'));

  assert.ok(swJs.includes('./vkf9_manager_helpers.js'));
  assert.ok(swJs.includes('./vkf9_manager.js'));
  assert.ok(swJs.includes('./vkf9_manager.css'));

  // Reuses existing scanner & IndexedDB & escapes HTML
  assert.ok(vkf9Js.includes('window.auremOpenScanner'));
  assert.ok(vkf9Js.includes('AUREM_Offline_Data'));
  assert.ok(vkf9Js.includes('escapeHtml('));
  // Confirmed soft-delete button present; no in-place edit controls
  assert.ok(vkf9Js.includes('data-vkf9-delete'));
  assert.ok(vkf9Js.includes('softDeleteVkf9Record'));
  assert.ok(vkf9Js.includes('cancelSharedReminder'));
  assert.ok(!vkf9Js.includes('data-vkf9-edit'));
});
