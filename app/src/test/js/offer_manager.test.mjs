import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  OFFER_STORAGE_KEYS,
  getLocalTodayIso,
  isValidIsoDate,
  addDaysIso,
  formatDisplayDate,
  getMonthDateRange,
  validateCampaignDates,
  getCampaignValidityStatus,
  parseOfferRows,
  detectCombinedSummarySheets,
  deduplicateImportedItems,
  detectDuplicateCampaigns,
  buildCampaignAndTasks,
  replaceCampaignTasks,
  toggleTaskStatus,
  getTaskOperationalStatus,
  computeTodaySummary,
  filterCampaignHistory,
  mergeOfferCampaigns,
  mergeOfferTasks,
  mergeOfferImportHistory
} from '../../main/assets/offer_manager_helpers.js';

import { buildXlsxBytes } from '../../main/assets/xlsx.js';
import {
  isForbiddenSecurityKey,
  summarizeBusinessData,
  buildBackupZipBytes,
  parseAndVerifyBackupBytes,
  mergeRecordValue
} from '../../main/assets/backup.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ASSETS_DIR = path.resolve(__dirname, '../../main/assets');

test('Local date calculations, FOCUS month ranges, and inclusive validity work accurately', () => {
  const localDt = new Date(2026, 11, 25, 23, 55, 0); // 25 Dec 2026 23:55 local
  assert.equal(getLocalTodayIso(localDt), '2026-12-25');
  assert.equal(formatDisplayDate('2026-12-25'), '25-12-2026');
  assert.equal(isValidIsoDate('2026-02-29'), false);
  assert.equal(isValidIsoDate('2024-02-29'), true);

  // Month-end & year-end rollover for expiry action due date (endDate + 1)
  assert.equal(addDaysIso('2026-12-31', 1), '2027-01-01');
  assert.equal(addDaysIso('2024-02-28', 1), '2024-02-29');
  assert.equal(addDaysIso('2024-02-29', 1), '2024-03-01');

  assert.deepEqual(getMonthDateRange('2026-12'), {
    startDate: '2026-12-01',
    endDate: '2026-12-31'
  });
  assert.deepEqual(getMonthDateRange('2024-02'), {
    startDate: '2024-02-01',
    endDate: '2024-02-29'
  });

  // Date validation rejects endDate < startDate
  assert.equal(validateCampaignDates('2026-12-25', '2026-12-20').ok, false);
  const ok = validateCampaignDates('2026-12-20', '2026-12-25');
  assert.equal(ok.ok, true);
  assert.equal(ok.inclusiveDays, 6);
  assert.equal(ok.expiryActionDate, '2026-12-26');

  // Inclusive validity statuses
  const camp = { startDate: '2026-12-20', endDate: '2026-12-25' };
  assert.equal(getCampaignValidityStatus(camp, '2026-12-19'), 'upcoming');
  assert.equal(getCampaignValidityStatus(camp, '2026-12-20'), 'active');
  assert.equal(getCampaignValidityStatus(camp, '2026-12-24'), 'active');
  assert.equal(getCampaignValidityStatus(camp, '2026-12-25'), 'expiring'); // inclusive last day
  assert.equal(getCampaignValidityStatus(camp, '2026-12-26'), 'expired');
});

test('Header detection skips title rows (REVISED NON CORE FOCUS style) and preserves leading zeros', () => {
  const rows = [
    ['REVISED NON CORE FOCUS DEC-2026'],
    ['Updated by Retail Desk', '', 'Effective Dec 2026'],
    [],
    ['SR NO.', 'BANSAL CODE', 'PRODUCT NAME', 'CATEGORY', 'MRP', 'SP', 'OFFER'],
    ['1', "'000456789", 'STEEL BOTTLE 1L', 'HOME', '499', '399', '₹100 OFF'],
    ['2', '001234567', 'CERAMIC MUG SET', '', '299', '', 'BUY 1 GET 1'],
    ['', '', '', '', '', '', ''], // empty row skipped
    ['SR NO.', 'BANSAL CODE', 'PRODUCT NAME', 'CATEGORY', 'MRP', 'SP', 'OFFER'], // repeated header skipped
    ['3', '000099901', 'DOOORMAT XL', 'LIVING', '', '249', 'FLAT 249']
  ];

  const parsed = parseOfferRows(rows, { sheetName: 'NON CORE FOCUS' });
  assert.equal(parsed.hasHeader, true);
  assert.equal(parsed.headerRowIndex, 3);
  assert.equal(parsed.items.length, 3);
  assert.equal(parsed.items[0].code, '000456789');
  assert.equal(parsed.items[1].code, '001234567');
  assert.equal(parsed.items[1].retail, '');
  assert.equal(parsed.items[2].code, '000099901');
  assert.equal(parsed.items[2].mrp, '');
  assert.ok(parsed.warnings.some(w => /Skipped 3 title\/blank row/.test(w)));
});

test('Variable column order, header synonyms (FOCUS PACK style), and S/B offer columns parse cleanly', () => {
  const rows = [
    ['OFFER', 'Item Description', 'MRP', 'Item Code'],
    ['20% OFF', 'ALMOND PACK 500G', '600', '000112233'],
    ['B1G1', 'CASHEW ROASTED 200G', '350', '000445566']
  ];
  const parsed = parseOfferRows(rows, { sheetName: 'FOCUS PACK' });
  assert.equal(parsed.hasHeader, true);
  assert.equal(parsed.items.length, 2);
  assert.equal(parsed.items[0].code, '000112233');
  assert.equal(parsed.items[0].name, 'ALMOND PACK 500G');
  assert.equal(parsed.items[0].mrp, '600');
  assert.equal(parsed.items[0].offer, '20% OFF');

  // Separate S and B columns
  const sbRows = [
    ['CODE', 'ITEM NAME', 'S', 'B', 'RETAIL'],
    ['000777888', 'BISCUIT COMBO', 'SAVE 10', 'BUY 2', '90']
  ];
  const sbParsed = parseOfferRows(sbRows, { sheetName: 'SB' });
  assert.equal(sbParsed.items[0].offer, 'S: SAVE 10 | B: BUY 2');
  assert.equal(sbParsed.items[0].retail, '90');
});

test('Multi-sheet CHRISTMUS & FOCUS structure flags ALL IN ONE combined sheet and deduplicates items', () => {
  const christmusSheet = {
    name: 'CHRISTMUS',
    rows: [
      ['SR', 'CODE', 'ITEM NAME', 'MRP', 'RETAIL', 'OFFER'],
      ['1', '000100001', 'PLUM CAKE 500G', '300', '249', '₹51 OFF'],
      ['2', '000100002', 'DARK CHOCOLATE BOX', '450', '399', 'FESTIVAL SPECIAL']
    ]
  };
  const focusSheet = {
    name: 'FOCUS',
    rows: [
      ['SR', 'CODE', 'ITEM NAME', 'MRP', 'RETAIL', 'OFFER'],
      ['1', '000200001', 'BASMATI RICE 5KG', '650', '549', '₹101 OFF'],
      ['2', '000200002', 'OLIVE OIL 1L', '1100', '899', '18% OFF']
    ]
  };
  const allInOneSheet = {
    name: 'ALL IN ONE',
    rows: [
      ['SR', 'CODE', 'ITEM NAME', 'MRP', 'RETAIL', 'OFFER'],
      ['1', '000100001', 'PLUM CAKE 500G', '300', '249', '₹51 OFF'],
      ['2', '000100002', 'DARK CHOCOLATE BOX', '450', '399', 'FESTIVAL SPECIAL'],
      ['3', '000200001', 'BASMATI RICE 5KG', '650', '549', '₹101 OFF'],
      ['4', '000200002', 'OLIVE OIL 1L', '1100', '899', '18% OFF']
    ]
  };

  const sheets = [christmusSheet, focusSheet, allInOneSheet];
  const analysis = detectCombinedSummarySheets(sheets);
  assert.ok(analysis.combinedSheetNames.includes('ALL IN ONE'));
  assert.ok(analysis.combinedWarnings.some(w => /ALL IN ONE/.test(w.message)));

  // Confirm xlsx.js can encode this multi-sheet workbook cleanly
  const xlsxBytes = buildXlsxBytes(sheets);
  assert.ok(xlsxBytes instanceof Uint8Array && xlsxBytes.length > 200);
  // ZIP magic bytes PK\x03\x04
  assert.equal(xlsxBytes[0], 0x50);
  assert.equal(xlsxBytes[1], 0x4b);

  // If user still picks both, deduplicateImportedItems removes duplicates
  const combinedItems = [
    ...analysis.sheetAnalyses[0].parsed.items,
    ...analysis.sheetAnalyses[2].parsed.items
  ];
  const dedup = deduplicateImportedItems(combinedItems);
  assert.equal(dedup.items.length, 4);
  assert.equal(dedup.duplicateCount, 2);
});

test('Duplicate campaign detection and update preserve revisions and prior task completions', () => {
  const initialItems = [
    { itemKey: 'CODE:000100001', code: '000100001', name: 'PLUM CAKE 500G', mrp: '300', retail: '249', offer: '₹51 OFF' },
    { itemKey: 'CODE:000100002', code: '000100002', name: 'CHOCO BOX', mrp: '450', retail: '399', offer: '10% OFF' },
    { itemKey: 'CODE:000100003', code: '000100003', name: 'CANDY JAR', mrp: '199', retail: '149', offer: 'B1G1' }
  ];

  const first = buildCampaignAndTasks({
    mode: 'new',
    campaignId: 'camp_xmas_2026',
    name: 'Christmas Special',
    type: 'festival',
    startDate: '2026-12-20',
    endDate: '2026-12-25',
    sourceFile: 'CHRISTMUS & FOCUS.xlsx',
    sheets: ['CHRISTMUS'],
    items: initialItems,
    nowIso: '2026-12-19T08:00:00.000Z'
  });

  assert.equal(first.campaign.expiryActionDate, '2026-12-26');
  assert.equal(first.tasks.length, 6); // 3 items * (start + expiry)
  const startTask = first.tasks.find(t => t.productCode === '000100001' && t.action === 'start');
  const expiryTask = first.tasks.find(t => t.productCode === '000100001' && t.action === 'expiry');
  assert.equal(startTask.dueDate, '2026-12-20');
  assert.equal(expiryTask.dueDate, '2026-12-26');

  // Complete one Start task
  const completedStart = toggleTaskStatus(startTask, '2026-12-20T09:30:00.000Z');
  assert.equal(completedStart.status, 'completed');
  assert.equal(completedStart.completedAt, '2026-12-20T09:30:00.000Z');
  const tasksAfterDone = first.tasks.map(t => (t.id === completedStart.id ? completedStart : t));

  // Detect duplicate on re-import
  const dupMatches = detectDuplicateCampaigns([first.campaign], {
    name: 'Christmas Special',
    type: 'festival',
    sourceFile: 'CHRISTMUS & FOCUS.xlsx',
    startDate: '2026-12-20',
    endDate: '2026-12-26',
    items: initialItems
  });
  assert.equal(dupMatches.length, 1);
  assert.equal(dupMatches[0].campaignId, 'camp_xmas_2026');

  // Update existing campaign (extend endDate by 1 day & add 4th item)
  const updated = buildCampaignAndTasks({
    existingCampaign: first.campaign,
    existingTasks: tasksAfterDone,
    mode: 'update',
    name: 'Christmas Special Extended',
    type: 'festival',
    startDate: '2026-12-20',
    endDate: '2026-12-26',
    sourceFile: 'CHRISTMUS_V2.xlsx',
    sheets: ['CHRISTMUS'],
    items: [
      ...initialItems,
      { itemKey: 'CODE:000100004', code: '000100004', name: 'COOKIE TIN', mrp: '250', retail: '199', offer: '₹51 OFF' }
    ],
    nowIso: '2026-12-21T10:00:00.000Z'
  });

  assert.equal(updated.campaign.id, 'camp_xmas_2026');
  assert.equal(updated.campaign.revisionCount, 2);
  assert.equal(updated.campaign.revisions.length, 1);
  assert.equal(updated.campaign.revisions[0].previousEndDate, '2026-12-25');
  assert.equal(updated.campaign.expiryActionDate, '2026-12-27');

  // Prior completion status & timestamp preserved!
  const preserved = updated.tasks.find(t => t.productCode === '000100001' && t.action === 'start');
  assert.equal(preserved.status, 'completed');
  assert.equal(preserved.completedAt, '2026-12-20T09:30:00.000Z');
  // Other tasks remain pending
  const newItemStart = updated.tasks.find(t => t.productCode === '000100004' && t.action === 'start');
  assert.equal(newItemStart.status, 'pending');
  assert.equal(newItemStart.completedAt, null);

  // replaceCampaignTasks leaves unrelated campaigns alone
  const otherTask = { id: 'other::CODE:1::start', campaignId: 'other', action: 'start', status: 'pending' };
  const replaced = replaceCampaignTasks([otherTask, ...tasksAfterDone], 'camp_xmas_2026', updated.tasks);
  assert.equal(replaced.length, 9);
  assert.ok(replaced.some(t => t.campaignId === 'other'));
});

test('Overdue tasks never auto-complete and Today Summary distinguishes validity vs task status', () => {
  const activeCamp = buildCampaignAndTasks({
    mode: 'new',
    campaignId: 'camp_active',
    name: 'Active Promo',
    type: 'core_focus',
    startDate: '2026-12-20',
    endDate: '2026-12-25',
    items: [{ itemKey: 'CODE:000000001', code: '000000001', name: 'TEA 1KG', offer: '₹40 OFF' }],
    nowIso: '2026-12-20T06:00:00.000Z'
  });
  const expiringCamp = buildCampaignAndTasks({
    mode: 'new',
    campaignId: 'camp_ending',
    name: 'Ending Today',
    type: 'festival',
    startDate: '2026-12-23',
    endDate: '2026-12-25',
    items: [{ itemKey: 'CODE:000000002', code: '000000002', name: 'SUGAR 5KG', offer: '₹20 OFF' }],
    nowIso: '2026-12-23T06:00:00.000Z'
  });
  const expiredCamp = buildCampaignAndTasks({
    mode: 'new',
    campaignId: 'camp_ended',
    name: 'Ended Yesterday',
    type: 'other',
    startDate: '2026-12-10',
    endDate: '2026-12-24', // expiry due = 2026-12-25!
    items: [{ itemKey: 'CODE:000000003', code: '000000003', name: 'SOAP PACK', offer: 'B2G1' }],
    nowIso: '2026-12-10T06:00:00.000Z'
  });
  const upcomingCamp = buildCampaignAndTasks({
    mode: 'new',
    campaignId: 'camp_next',
    name: 'New Year Sale',
    type: 'festival',
    startDate: '2026-12-28',
    endDate: '2027-01-02',
    items: [{ itemKey: 'CODE:000000004', code: '000000004', name: 'OIL 5L', offer: '₹100 OFF' }],
    nowIso: '2026-12-25T06:00:00.000Z'
  });

  // Mark ending campaign's start task completed today
  const allTasks = [
    ...activeCamp.tasks,
    ...expiringCamp.tasks.map(t => (t.action === 'start'
      ? toggleTaskStatus(t, new Date(2026, 11, 25, 10, 0, 0).toISOString())
      : t)),
    ...expiredCamp.tasks,
    ...upcomingCamp.tasks
  ];
  const allCampaigns = [activeCamp.campaign, expiringCamp.campaign, expiredCamp.campaign, upcomingCamp.campaign];

  const today = '2026-12-25';
  const summary = computeTodaySummary(allCampaigns, allTasks, today);

  assert.equal(summary.metrics.activeCampaigns, 2); // active + expiring today (inclusive)
  assert.equal(summary.metrics.activeOfferItems, 2);
  assert.equal(summary.metrics.campaignsStartingToday, 0);
  assert.equal(summary.metrics.campaignsEndingToday, 2); // activeCamp & expiringCamp both end 2026-12-25
  assert.equal(summary.metrics.expiryActionsDueToday, 1); // expiredCamp ended 2026-12-24 -> expiry due 2026-12-25
  assert.equal(summary.metrics.pendingTasksToday, 1); // expiredCamp's expiry action
  assert.equal(summary.metrics.completedTasksToday, 1);
  // Overdue: activeCamp start (2026-12-20) + expiredCamp start (2026-12-10) = 2
  assert.equal(summary.metrics.overdueIncompleteTasks, 2);
  assert.equal(summary.metrics.upcomingCampaigns, 1);

  // Verify expired campaign still has overdue start task (never auto-completed!)
  const overdueExpiredStart = summary.tasks.find(t => t.campaignId === 'camp_ended' && t.action === 'start');
  assert.equal(overdueExpiredStart.validityStatus, 'expired');
  assert.equal(overdueExpiredStart.operationalStatus, 'overdue');
  assert.equal(getTaskOperationalStatus(overdueExpiredStart, today), 'overdue');

  // Campaign History filtering
  assert.equal(filterCampaignHistory(allCampaigns, { status: 'active' }, today).length, 2);
  assert.equal(filterCampaignHistory(allCampaigns, { status: 'upcoming' }, today).length, 1);
  assert.equal(filterCampaignHistory(allCampaigns, { status: 'expired' }, today).length, 1);
  assert.equal(filterCampaignHistory(allCampaigns, { type: 'core_focus' }, today).length, 1);
  assert.equal(filterCampaignHistory(allCampaigns, { search: 'new year' }, today).length, 1);
});

test('Offer Manager data persists across IndexedDB reopen and round-trips through Backup/Restore (replace + merge)', async () => {
  // Minimal in-memory IndexedDB verification matching AUREM_Offline_Data / data store
  const storeBacking = new Map();
  const putRecord = (k, v) => storeBacking.set(k, structuredClone(v));
  const getRecord = k => structuredClone(storeBacking.get(k));

  const built = buildCampaignAndTasks({
    mode: 'new',
    campaignId: 'camp_bk_1',
    name: 'Diwali Offer',
    type: 'festival',
    startDate: '2026-11-01',
    endDate: '2026-11-10',
    sourceFile: 'DIWALI.xlsx',
    sheets: ['MAIN'],
    items: [
      { itemKey: 'CODE:000012345', code: '000012345', name: 'SWEETS BOX', mrp: '500', retail: '399', offer: '20% OFF' }
    ],
    nowIso: '2026-10-30T12:00:00.000Z'
  });

  const doneStart = toggleTaskStatus(built.tasks[0], '2026-11-01T09:00:00.000Z');
  const tasksV1 = [doneStart, built.tasks[1]];

  putRecord(OFFER_STORAGE_KEYS.campaigns, [built.campaign]);
  putRecord(OFFER_STORAGE_KEYS.tasks, tasksV1);
  putRecord(OFFER_STORAGE_KEYS.imports, [built.importRecord]);

  // Simulate reopen read
  const idbSnapshot = {
    [OFFER_STORAGE_KEYS.campaigns]: getRecord(OFFER_STORAGE_KEYS.campaigns),
    [OFFER_STORAGE_KEYS.tasks]: getRecord(OFFER_STORAGE_KEYS.tasks),
    [OFFER_STORAGE_KEYS.imports]: getRecord(OFFER_STORAGE_KEYS.imports),
    // Must be stripped by backup security guard
    googleIdToken: 'SECRET_SHOULD_NOT_EXPORT',
    ownerControlLease: 'SECRET_LEASE'
  };

  for (const k of Object.values(OFFER_STORAGE_KEYS)) {
    assert.equal(isForbiddenSecurityKey(k), false, `Offer key ${k} must NOT be excluded from backups`);
  }

  const counts = summarizeBusinessData(idbSnapshot, {});
  assert.equal(counts.offerCampaigns, 1);
  assert.equal(counts.offerTasks, 2);
  assert.equal(counts.offerImports, 1);

  const { zipBytes } = await buildBackupZipBytes({ idbRecords: idbSnapshot, localPrefs: {} }, { appVersion: '8.0' });
  const parsed = await parseAndVerifyBackupBytes(zipBytes);

  assert.equal(parsed.idbRecords.googleIdToken, undefined);
  assert.equal(parsed.idbRecords.ownerControlLease, undefined);
  assert.equal(parsed.idbRecords[OFFER_STORAGE_KEYS.campaigns][0].id, 'camp_bk_1');
  assert.equal(parsed.idbRecords[OFFER_STORAGE_KEYS.campaigns][0].items[0].code, '000012345');

  // Verify merge preserves completion state & revision history from both sides
  const updatedCampaign = {
    ...built.campaign,
    endDate: '2026-11-12',
    updatedAt: '2026-11-05T10:00:00.000Z',
    revisionCount: 2,
    revisions: [{ revisionNumber: 1, savedAt: '2026-11-05T10:00:00.000Z', previousEndDate: '2026-11-10', previousItemCount: 1 }]
  };
  const mergedCamps = mergeRecordValue(
    OFFER_STORAGE_KEYS.campaigns,
    [updatedCampaign],
    parsed.idbRecords[OFFER_STORAGE_KEYS.campaigns]
  );
  assert.equal(mergedCamps.length, 1);
  assert.equal(mergedCamps[0].endDate, '2026-11-12');
  assert.equal(mergedCamps[0].revisions.length, 1);

  const pendingVersionOfSameTask = { ...built.tasks[0], status: 'pending', completedAt: null, updatedAt: '2026-10-30T12:00:00.000Z' };
  const mergedTasks = mergeRecordValue(
    OFFER_STORAGE_KEYS.tasks,
    [pendingVersionOfSameTask],
    parsed.idbRecords[OFFER_STORAGE_KEYS.tasks]
  );
  const kept = mergedTasks.find(t => t.action === 'start');
  assert.equal(kept.status, 'completed');
  assert.equal(kept.completedAt, '2026-11-01T09:00:00.000Z');

  // Direct merge helpers sanity check
  assert.equal(mergeOfferCampaigns([built.campaign], [updatedCampaign]).length, 1);
  assert.equal(mergeOfferTasks([pendingVersionOfSameTask], tasksV1).find(t => t.action === 'start').status, 'completed');
  assert.equal(mergeOfferImportHistory([built.importRecord], [built.importRecord]).length, 1);
});

test('Offer Manager assets are wired cleanly into index.html, app.js, backup.js, and sw.js', () => {
  const indexHtml = fs.readFileSync(path.join(ASSETS_DIR, 'index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ASSETS_DIR, 'app.js'), 'utf8');
  const swJs = fs.readFileSync(path.join(ASSETS_DIR, 'sw.js'), 'utf8');
  const omJs = fs.readFileSync(path.join(ASSETS_DIR, 'offer_manager.js'), 'utf8');

  assert.ok(indexHtml.includes('id="switchOffers"'));
  assert.ok(indexHtml.includes('id="offerManagerMount"'));
  assert.ok(indexHtml.includes('offer_manager.css'));

  assert.ok(appJs.includes('mountOfferManager'));
  assert.ok(appJs.includes("targetMode==='offers'"));

  assert.ok(swJs.includes('./offer_manager_helpers.js'));
  assert.ok(swJs.includes('./offer_manager.js'));
  assert.ok(swJs.includes('./offer_manager.css'));

  assert.ok(omJs.includes('escapeHtml('));
  assert.ok(omJs.includes('parseXlsxAll'));
  assert.ok(omJs.includes('parseDelimited'));
  assert.ok(omJs.includes('AUREM_Offline_Data'));
});
