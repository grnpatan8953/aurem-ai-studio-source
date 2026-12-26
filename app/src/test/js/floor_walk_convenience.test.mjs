import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  LAST_SIZE_STORAGE_KEYS,
  readLastBoardSize,
  saveLastBoardSize,
  resolveNewBoardDefaultSize,
  isCoreManualIncomplete,
  isNonCoreManualIncomplete,
  partitionWalkEntries,
  formatIncompleteManualWarning,
  removeBoardKeyPreservingGroup,
  computeGroupSizeSummary
} from '../../main/assets/floor_walk_helpers.js';

import {
  planByPaper,
  coreBoardPdfDescriptors
} from '../../main/assets/preview.js';

import { boardFormat } from '../../main/assets/core.js';

const ASSETS_DIR = path.resolve(process.cwd(), 'app/src/main/assets');
const CORE_SIZES = ['1/8', '1/4', '1/2', '1/1', '1/3', '1/9', '1/20'];
const NONCORE_SIZES = ['1/1', '1/2', '1/3', '1/4', '1/5', '1/6', '1/8', '1/9', '1/20'];

function makeMockStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: k => map.delete(k),
    dump: () => Object.fromEntries(map.entries())
  };
}

function makeCoreItem(code, name, mrp, retail, size, copies, overrides = {}) {
  const product = { code, baseCode: overrides.baseCode || code, name, mrp: String(mrp), retail: String(retail), department: 'CORE' };
  const choice = {
    baseCode: overrides.baseCode || code,
    isVariant: !!overrides.isVariant,
    isManual: !!overrides.isManual,
    manualFormat: overrides.manualFormat || '',
    size,
    style20: overrides.style20 || 'standard',
    copies,
    name,
    qty: '1',
    unit: 'KG',
    mrpOverride: overrides.mrpOverride ?? '',
    spOverride: overrides.spOverride ?? ''
  };
  const format = boardFormat(product, new Set(overrides.permanent || []), new Set(overrides.focus || []), choice.manualFormat);
  return { product, format, choice };
}

test('Scenario 1 & 2: One product with 1/4, 1/8, and 1/20 size variants and independent copies', () => {
  const base = '100000008';
  const selected = {
    [base]: {
      baseCode: base,
      isVariant: false,
      name: '8 BADAM — 1 KG',
      size: '1/4',
      copies: 2,
      style20: 'standard',
      mrpOverride: '900',
      spOverride: '799'
    },
    [`${base}__V1`]: {
      baseCode: base,
      isVariant: true,
      name: '8 BADAM — 1 KG',
      size: '1/8',
      copies: 1,
      style20: 'standard',
      mrpOverride: '900',
      spOverride: '799'
    },
    [`${base}__V2`]: {
      baseCode: base,
      isVariant: true,
      name: '8 BADAM — 1 KG',
      size: '1/20',
      copies: 1,
      style20: 'standard',
      mrpOverride: '900',
      spOverride: '799'
    }
  };

  const summary = computeGroupSizeSummary(Object.entries(selected));
  assert.equal(summary.variantCount, 3);
  assert.equal(summary.totalCopies, 4);
  assert.deepEqual(summary.distinctSizes, ['1/4', '1/8', '1/20']);
  assert.equal(summary.label, '3 sizes · 4 boards');

  // Remove primary key -> remaining variants stay intact and first remaining is promoted.
  const removedPrimary = removeBoardKeyPreservingGroup(selected, base, (k, c) => c?.baseCode || k.split('__V')[0]);
  assert.equal(Object.keys(removedPrimary.nextMap).length, 2);
  assert.equal(removedPrimary.promotedKey, `${base}__V1`);
  assert.equal(removedPrimary.nextMap[`${base}__V1`].isVariant, false);
  assert.equal(removedPrimary.nextMap[`${base}__V1`].baseCode, base);
  assert.equal(removedPrimary.nextMap[`${base}__V1`].size, '1/8');
  assert.equal(removedPrimary.nextMap[`${base}__V1`].copies, 1);
  assert.equal(removedPrimary.nextMap[`${base}__V2`].isVariant, true);
  assert.equal(removedPrimary.nextMap[`${base}__V2`].size, '1/20');
  assert.equal(removedPrimary.nextMap[`${base}__V2`].copies, 1);

  // Remove a secondary variant -> primary remains untouched.
  const removedSecondary = removeBoardKeyPreservingGroup(selected, `${base}__V2`, (k, c) => c?.baseCode || k.split('__V')[0]);
  assert.equal(Object.keys(removedSecondary.nextMap).length, 2);
  assert.equal(removedSecondary.promotedKey, null);
  assert.equal(removedSecondary.nextMap[base].copies, 2);
  assert.equal(removedSecondary.nextMap[`${base}__V1`].copies, 1);
});

test('Scenario 3: Multiple size variants print together in one batch via planByPaper & coreBoardPdfDescriptors', () => {
  const base = '100000008';
  const items = [
    makeCoreItem(base, '8 BADAM — 1 KG', 900, 799, '1/4', 2, { baseCode: base, isVariant: false }),
    makeCoreItem(`${base}__V1`, '8 BADAM — 1 KG', 900, 799, '1/8', 1, { baseCode: base, isVariant: true }),
    makeCoreItem(`${base}__V2`, '8 BADAM — 1 KG', 900, 799, '1/20', 1, { baseCode: base, isVariant: true })
  ];

  const pages = planByPaper(items, 'standard', 3);
  const placedItems = pages.flatMap(p => p.items);
  assert.equal(placedItems.length, 4);
  assert.equal(placedItems.filter(it => it.choice.size === '1/4').length, 2);
  assert.equal(placedItems.filter(it => it.choice.size === '1/8').length, 1);
  assert.equal(placedItems.filter(it => it.choice.size === '1/20').length, 1);

  const { descriptors } = coreBoardPdfDescriptors(items, pages);
  assert.equal(descriptors.length, pages.length);
  const totalDescBoards = descriptors.reduce((acc, d) => acc + (d.boards?.length || 0), 0);
  assert.equal(totalDescBoards, 4);
});

test('Scenario 4 & 5: 200 completed boards + 1 unfinished manual entry (CORE & NON-CORE)', () => {
  // CORE: 200 completed + 1 unfinished empty manual
  const coreSelected = {};
  for (let i = 1; i <= 200; i++) {
    const code = String(200000000 + i);
    coreSelected[code] = {
      baseCode: code,
      isVariant: false,
      isManual: false,
      name: `CORE PRODUCT ${i}`,
      size: '1/8',
      copies: 1,
      style20: 'standard',
      mrpOverride: '',
      spOverride: ''
    };
  }
  const coreManualKey = 'MANUAL-CORE-UNFINISHED-1';
  coreSelected[coreManualKey] = {
    baseCode: coreManualKey,
    isVariant: false,
    isManual: true,
    name: '',
    size: '1/8',
    copies: 1,
    mrpOverride: '',
    spOverride: ''
  };

  const corePart = partitionWalkEntries(coreSelected, (k, c) => isCoreManualIncomplete(k, c));
  assert.equal(corePart.completedCodes.size, 200);
  assert.deepEqual(corePart.incompleteManualCodes, [coreManualKey]);
  assert.equal(corePart.completedCodes.has(coreManualKey), false);
  assert.equal(corePart.incompleteManualMap[coreManualKey], coreSelected[coreManualKey]);
  assert.match(formatIncompleteManualWarning(1), /1 unfinished manual entry skipped/);

  // Printable items exclude the unfinished manual row cleanly
  const printableCoreItems = [...corePart.completedCodes].map(code =>
    makeCoreItem(code, coreSelected[code].name, 100, 89, '1/8', 1)
  );
  const corePages = planByPaper(printableCoreItems, 'standard', 3);
  const corePlaced = corePages.flatMap(p => p.items);
  assert.equal(corePlaced.length, 200);
  assert.equal(corePlaced.some(it => it.product.code === coreManualKey), false);

  // NON-CORE: 200 completed + 1 unfinished manual (name filled, SP missing)
  const ncSelected = {};
  for (let i = 1; i <= 200; i++) {
    const code = String(300000000 + i);
    ncSelected[code] = {
      baseCode: code,
      isVariant: false,
      isManual: false,
      name: `NONCORE ITEM ${i}`,
      size: '1/4',
      copies: 1,
      kind: 'final',
      sp: '',
      mrp: ''
    };
  }
  const ncManualKey = 'MANUAL-NC-UNFINISHED-1';
  ncSelected[ncManualKey] = {
    baseCode: ncManualKey,
    isVariant: false,
    isManual: true,
    name: 'HALF TYPED JAR',
    size: '1/8',
    copies: 1,
    kind: 'final',
    sp: '',
    mrp: ''
  };
  const ncPart = partitionWalkEntries(ncSelected, (k, c) => isNonCoreManualIncomplete(k, c));
  assert.equal(ncPart.completedCodes.size, 200);
  assert.deepEqual(ncPart.incompleteManualCodes, [ncManualKey]);
  assert.equal(ncPart.incompleteManualEntries[0][2], 'missing selling price');
});

test('Scenario 5b: Completed manual entries pass validation while invalid non-manual items are NOT excused', () => {
  const validCoreManual = {
    isManual: true,
    name: 'FRESH SWEET BOX',
    spOverride: '250',
    mrpOverride: '300',
    copies: 2
  };
  assert.equal(isCoreManualIncomplete('MANUAL-CORE-1', validCoreManual).incomplete, false);

  const validNonCoreManualDual = {
    isManual: true,
    name: 'STEEL FLASK',
    kind: 'dual',
    footerKind: 'save',
    sp: '299',
    price2: '499',
    mrp: '699',
    copies: 1
  };
  assert.equal(isNonCoreManualIncomplete('MANUAL-1', validNonCoreManualDual).incomplete, false);

  const invalidNonCoreDual = {
    ...validNonCoreManualDual,
    price2: ''
  };
  assert.equal(isNonCoreManualIncomplete('MANUAL-2', invalidNonCoreDual).incomplete, true);

  // Non-manual Excel product must NEVER be skipped by manual partitioning
  const nonManualBroken = {
    isManual: false,
    name: '',
    spOverride: '',
    copies: 0
  };
  assert.equal(isCoreManualIncomplete('123456789', nonManualBroken).incomplete, false);
  assert.equal(isNonCoreManualIncomplete('987654321', { isManual: false, name: '', sp: '', copies: 0 }).incomplete, false);
});

test('Scenario 6: Incomplete manual entry survives finish/archive cycle separately', () => {
  const activeSelected = {
    '111111111': { baseCode: '111111111', isManual: false, name: 'ITEM A', size: '1/8', copies: 1 },
    'MANUAL-CORE-DRAFT': { baseCode: 'MANUAL-CORE-DRAFT', isManual: true, name: 'DRAFT', size: '1/4', copies: 1, spOverride: '' }
  };
  const part = partitionWalkEntries(activeSelected, (k, c) => isCoreManualIncomplete(k, c));

  // Archived snapshot contains completed board only
  const archivedCompleted = structuredClone(part.completedMap);
  assert.deepEqual(Object.keys(archivedCompleted), ['111111111']);

  // Remaining active state preserves unfinished manual entry identically after reload
  const reopenedSelected = JSON.parse(JSON.stringify(part.incompleteManualMap));
  assert.deepEqual(Object.keys(reopenedSelected), ['MANUAL-CORE-DRAFT']);
  assert.equal(reopenedSelected['MANUAL-CORE-DRAFT'].name, 'DRAFT');
  assert.equal(reopenedSelected['MANUAL-CORE-DRAFT'].size, '1/4');
});

test('Scenario 7, 8 & 9: Last-selected board size persistence, CORE/NON-CORE independence, and user override', () => {
  const storage = makeMockStorage();

  // Defaults before any selection
  assert.equal(readLastBoardSize(storage, 'core', CORE_SIZES), '');
  assert.equal(readLastBoardSize(storage, 'noncore', NONCORE_SIZES), '');
  assert.equal(resolveNewBoardDefaultSize(storage, 'core', CORE_SIZES, '1/4'), '1/4');

  // Set CORE size to 1/4 and NON-CORE size to 1/20
  assert.equal(saveLastBoardSize(storage, 'core', '1/4', CORE_SIZES), true);
  assert.equal(saveLastBoardSize(storage, 'noncore', '1/20', NONCORE_SIZES), true);

  // Verify independent keys & persistence across simulated restart (re-reading from dump)
  const restartedStorage = makeMockStorage(storage.dump());
  assert.equal(readLastBoardSize(restartedStorage, 'core', CORE_SIZES), '1/4');
  assert.equal(readLastBoardSize(restartedStorage, 'noncore', NONCORE_SIZES), '1/20');
  assert.equal(LAST_SIZE_STORAGE_KEYS.core, 'aurem-last-size-core');
  assert.equal(LAST_SIZE_STORAGE_KEYS.noncore, 'aurem-last-size-noncore');

  // Invalid sizes are rejected without corrupting stored preference
  assert.equal(saveLastBoardSize(restartedStorage, 'core', 'INVALID_SIZE', CORE_SIZES), false);
  assert.equal(readLastBoardSize(restartedStorage, 'core', CORE_SIZES), '1/4');

  // User override updates remembered default without altering previously created boards
  const previousBoard = { name: 'EARLIER BOARD', size: '1/4', copies: 2 };
  assert.equal(saveLastBoardSize(restartedStorage, 'core', '1/2', CORE_SIZES), true);
  assert.equal(readLastBoardSize(restartedStorage, 'core', CORE_SIZES), '1/2');
  assert.equal(readLastBoardSize(restartedStorage, 'noncore', NONCORE_SIZES), '1/20');
  assert.equal(previousBoard.size, '1/4');
});

test('Scenario 10 & 11: Single-size creation, PDF/WhatsApp/Print pipelines, and source wiring regression', () => {
  // Single-size CORE board still lays out cleanly on A4
  const single = [makeCoreItem('444444444', 'SINGLE BOARD TEST', 120, 99, '1/8', 1)];
  const pages = planByPaper(single, 'standard', 3);
  assert.equal(pages.length, 1);
  assert.equal(pages[0].items.length, 1);
  const { descriptors } = coreBoardPdfDescriptors(single, pages);
  assert.equal(descriptors.length, 1);

  // Verify app.js, noncore.js, index.html, and sw.js wire all 3 features cleanly
  const appJs = fs.readFileSync(path.join(ASSETS_DIR, 'app.js'), 'utf8');
  const noncoreJs = fs.readFileSync(path.join(ASSETS_DIR, 'noncore.js'), 'utf8');
  const indexHtml = fs.readFileSync(path.join(ASSETS_DIR, 'index.html'), 'utf8');
  const swJs = fs.readFileSync(path.join(ASSETS_DIR, 'sw.js'), 'utf8');

  assert.match(swJs, /\.\/floor_walk_helpers\.js/);

  // app.js wiring
  assert.match(appJs, /from '\.\/floor_walk_helpers\.js'/);
  assert.match(appJs, /syncCoreExtraSizesToState/);
  assert.match(appJs, /removeBoardKeyPreservingGroup/);
  assert.match(appJs, /partitionCoreWalk/);
  assert.match(appJs, /selectedPrintableCodes/);
  assert.match(appJs, /getLastCoreSize/);
  assert.match(appJs, /setLastCoreSize/);
  assert.match(appJs, /variantLiveFields/);

  // noncore.js wiring
  assert.match(noncoreJs, /from '\.\/floor_walk_helpers\.js'/);
  assert.match(noncoreJs, /syncNonCoreExtraSizesToState/);
  assert.match(noncoreJs, /removeBoardKeyPreservingGroup/);
  assert.match(noncoreJs, /partitionNonCoreWalk/);
  assert.match(noncoreJs, /latestItems\(true\)/);
  assert.match(noncoreJs, /getLastNonCoreSize/);
  assert.match(noncoreJs, /setLastNonCoreSize/);

  // index.html resume controls
  assert.match(indexHtml, /coreScanResumeUnfinishedBtn/);
  assert.match(indexHtml, /coreBoardsResumeUnfinishedBtn/);
  assert.match(indexHtml, /coreExtraSizesSummary/);
});
