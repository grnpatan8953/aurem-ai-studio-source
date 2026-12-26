import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  DEFAULT_STYLE20_STORAGE_KEY,
  readDefaultStyle20,
  saveDefaultStyle20
} from '../../main/assets/floor_walk_helpers.js';
import {
  buildShareableReportsList
} from '../../main/assets/report_share.js';
import {
  PORTABILITY_SCOPE_ALL,
  PORTABILITY_SCOPE_REMEMBERED,
  PORTABILITY_SCOPE_BOTH,
  encodeCsv,
  parseCsv,
  exportDataAsCsv,
  exportDataAsExcel,
  parsePortabilityBundle
} from '../../main/assets/data_portability.js';
import { readZipArchive } from '../../main/assets/backup.js';

const ROOT = path.resolve('.');
const ASSETS = path.join(ROOT, 'app/src/main/assets');
const KOTLIN_DIR = path.join(ROOT, 'app/src/main/java/com/aurem/app');

function makeMemStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(String(k), String(v)),
    removeItem: k => map.delete(k)
  };
}

test('Scenario 1: Printing and PDF do NOT depend on Focus or Permanent reports', () => {
  const appJs = fs.readFileSync(path.join(ASSETS, 'app.js'), 'utf8');
  const noncoreJs = fs.readFileSync(path.join(ASSETS, 'noncore.js'), 'utf8');

  // Ensure the old hard block is gone
  assert.ok(!appJs.includes('Import Focus and Permanent lists before PDF output.'), 'Old Focus/Permanent blocking message must be removed');
  // Ensure non-blocking optional warning exists
  assert.ok(appJs.includes('function missingOptionalReportsWarning()'), 'Non-blocking optional report warning helper must exist');
  assert.ok(appJs.includes('report not imported (optional)'), 'Warning must state missing reports are optional');
  // Ensure NON-CORE requiredValidation does not block on missing nonCoreFocus
  const reqValStart = noncoreJs.indexOf('function requiredValidation()');
  const reqValEnd = noncoreJs.indexOf('function openNonCoreDb()', reqValStart);
  const reqValBody = noncoreJs.slice(reqValStart, reqValEnd);
  assert.ok(!reqValBody.includes('nonCoreFocus'), 'NON-CORE validation must not block on missing nonCoreFocus');
});

test('Scenario 2: Share all 4 imported reports preserves originals & reconstructs fallback', () => {
  const regBytes = new TextEncoder().encode('ITEM CODE,ITEM NAME,MRP,RETAIL\n000123456,BADAM 1KG,900,850\n');
  const eanBytes = new TextEncoder().encode('EAN,ITEM CODE\n8901234567890,000123456\n');
  const monthlyBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
  const ncFocusBytes = new TextEncoder().encode('ITEM CODE\n000999111\n');

  const state = {
    master: {
      products: {
        '000123456': { code: '000123456', name: 'BADAM 1KG', mrp: '900', retail: '850' }
      },
      lookups: { '8901234567890': ['000123456'] }
    },
    stockFile: 'REG_STAT.csv',
    eanFile: 'ITEM_EANS.csv',
    monthlyFile: 'FOCUS_PERMANENT.xlsx',
    nonCoreFocusFile: 'NONCORE_FOCUS.csv',
    focus: ['000123456'],
    permanent: ['000123456'],
    nonCoreFocus: ['000999111']
  };
  const eanLibrary = { aliases: { '8901234567890': ['000123456'] }, sourceFile: 'ITEM_EANS.csv' };

  // Original cached bytes path
  const withOriginals = buildShareableReportsList({
    state,
    eanLibrary,
    storedReports: {
      reg: { kind: 'reg', fileName: 'REG_STAT.csv', mimeType: 'text/csv', bytes: regBytes },
      ean: { kind: 'ean', fileName: 'ITEM_EANS.csv', mimeType: 'text/csv', bytes: eanBytes },
      monthly: { kind: 'monthly', fileName: 'FOCUS_PERMANENT.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', bytes: monthlyBytes },
      nonCoreFocus: { kind: 'nonCoreFocus', fileName: 'NONCORE_FOCUS.csv', mimeType: 'text/csv', bytes: ncFocusBytes }
    }
  });
  assert.equal(withOriginals.length, 4);
  assert.ok(withOriginals.every(r => r.source === 'original' && r.bytes.byteLength > 0));
  assert.deepEqual(Array.from(withOriginals.find(r => r.kind === 'reg').bytes), Array.from(regBytes));

  // Fallback reconstruction path (pre-upgrade reports without cached bytes)
  const rebuilt = buildShareableReportsList({ state, eanLibrary, storedReports: {} });
  assert.equal(rebuilt.length, 4);
  assert.ok(rebuilt.every(r => r.source === 'reconstructed' && r.bytes.byteLength > 0));
  const rebuiltRegText = new TextDecoder().decode(rebuilt.find(r => r.kind === 'reg').bytes);
  assert.ok(rebuiltRegText.includes('000123456'), 'Reconstructed REG_STAT CSV must preserve leading zeros');

  // Native Android bridge wiring check
  const bridgeKt = fs.readFileSync(path.join(KOTLIN_DIR, 'AUREMAndroidBridge.kt'), 'utf8');
  assert.ok(bridgeKt.includes('fun shareMultipleFiles('));
  assert.ok(bridgeKt.includes('Intent.ACTION_SEND_MULTIPLE'));
  assert.ok(bridgeKt.includes('FileProvider.getUriForFile'));

  // HTML button check
  const html = fs.readFileSync(path.join(ASSETS, 'index.html'), 'utf8');
  assert.ok(html.includes('id="shareImportedReportsBtn"'));
  assert.ok(html.includes('Share Imported Reports'));
});

test('Scenario 3: Export All AUREM Data as CSV bundle & re-import losslessly (security keys excluded)', async () => {
  const sampleIdb = {
    verified: {
      '000123456': { code: '000123456', name: '8 BADAM', gujaratiName: '૮ બદામ ૧ કિલો', coreSize: '1/20', qty: '1', unit: 'KG', rack: 'A-04' }
    },
    eanLibrary: {
      aliases: { '0089012345678': ['000123456'] }
    },
    session: {
      selected: { '000123456': { name: '8 BADAM', size: '1/20', style20: 'mahir', copies: 2 } },
      focus: ['000123456'],
      permanent: []
    },
    auremOfferManagerV1: {
      campaigns: [{ id: 'c1', name: 'Diwali Offer', startDate: '2026-11-01', endDate: '2026-11-15' }],
      tasks: []
    },
    auremVkf9ManagerV1: {
      records: [{ id: 'v1', code: '000123456', newSp: '799', reason: 'Price Match' }]
    },
    authToken: 'MUST_NOT_EXPORT'
  };
  const samplePrefs = {
    aurem_default_style20_v1: 'standard',
    owner_control_token: 'SECRET_TOKEN'
  };

  // Pure RFC 4180 CSV test with commas, quotes, newlines, leading zeros & Gujarati
  const csvRoundTrip = parseCsv(encodeCsv([
    ['code', 'name', 'note'],
    ['000123456', 'બદામ, "Special"', 'Line1\nLine2']
  ]));
  assert.equal(csvRoundTrip[1][0], '000123456');
  assert.equal(csvRoundTrip[1][1], 'બદામ, "Special"');
  assert.equal(csvRoundTrip[1][2], 'Line1\nLine2');

  const exported = await exportDataAsCsv({
    idbRecords: sampleIdb,
    localPrefs: samplePrefs,
    scope: PORTABILITY_SCOPE_ALL
  });
  assert.ok(exported.fileName.endsWith('.zip'));
  assert.ok(exported.bytes.byteLength > 100);

  const reimported = await parsePortabilityBundle(exported.bytes, exported.fileName);
  assert.equal(reimported.kind, 'full');
  assert.equal(reimported.format, 'CSV-BUNDLE-ZIP');
  assert.equal(reimported.remembered['000123456'].gujaratiName, '૮ બદામ ૧ કિલો');
  assert.equal(reimported.remembered['000123456'].rack, 'A-04');
  assert.equal(reimported.idbRecords.auremOfferManagerV1.campaigns[0].name, 'Diwali Offer');
  assert.equal(reimported.idbRecords.auremVkf9ManagerV1.records[0].newSp, '799');
  assert.equal(reimported.localPrefs.aurem_default_style20_v1, 'standard');
  // Security keys must be stripped
  assert.ok(!('authToken' in reimported.idbRecords));
  assert.ok(!('owner_control_token' in reimported.localPrefs));

  // Both scope check
  const bothOut = await exportDataAsCsv({ idbRecords: sampleIdb, localPrefs: samplePrefs, scope: PORTABILITY_SCOPE_BOTH });
  assert.equal(bothOut.scope, PORTABILITY_SCOPE_BOTH);
  assert.ok(bothOut.fileName.endsWith('.zip'));
});

test('Scenario 4: Export Remembered Data as Excel (.xlsx) preserves leading zeros & Gujarati', async () => {
  const verifiedRecords = {
    '000045678': {
      code: '000045678',
      name: 'SUGAR 5KG',
      gujaratiName: 'ખાંડ ૫ કિલો',
      coreSize: '1/20',
      qty: '5',
      unit: 'KG',
      rack: 'R-12',
      useGujarati: true
    }
  };

  const xlsxOut = exportDataAsExcel({
    verifiedRecords,
    scope: PORTABILITY_SCOPE_REMEMBERED
  });
  assert.ok(xlsxOut.fileName.endsWith('.xlsx'));
  assert.equal(xlsxOut.bytes[0], 0x50); // 'P'
  assert.equal(xlsxOut.bytes[1], 0x4b); // 'K'

  // Inspect actual OOXML inside the .xlsx archive
  const archive = await readZipArchive(xlsxOut.bytes);
  const dec = new TextDecoder('utf-8');
  const workbookXml = dec.decode(archive.get('xl/workbook.xml'));
  const stylesXml = dec.decode(archive.get('xl/styles.xml'));
  const sheetXml = dec.decode(archive.get('xl/worksheets/sheet1.xml'));

  assert.ok(workbookXml.includes('name="Remembered_Products"'), 'Workbook must contain Remembered_Products sheet');
  assert.ok(stylesXml.includes('numFmtId="49"'), 'Styles must use Text format numFmtId=49 to preserve leading zeros in Excel');
  assert.ok(sheetXml.includes('t="inlineStr"'), 'Cells must use inlineStr so UTF-8 Gujarati & leading zeros stay intact');
  assert.ok(sheetXml.includes('000045678'), 'Leading-zero product code must remain intact');
  assert.ok(sheetXml.includes('ખાંડ ૫ કિલો'), 'Gujarati text must remain intact');
  assert.ok(sheetXml.includes('R-12'), 'Audit rack location must remain intact');

  // Verify ALL-scope Excel workbook contains multi-sheet data including Offer/VKF9/raw recovery sheet
  const allXlsx = exportDataAsExcel({
    idbRecords: {
      verified: verifiedRecords,
      auremOfferManagerV1: { campaigns: [{ id: 'c1', name: 'Summer Sale' }], tasks: [] },
      auremVkf9ManagerV1: { records: [{ id: 'v1', newSp: '199', reason: 'Competitor' }] }
    },
    localPrefs: { aurem_default_style20_v1: 'mahir' },
    scope: PORTABILITY_SCOPE_ALL
  });
  const allArchive = await readZipArchive(allXlsx.bytes);
  const allWorkbookXml = dec.decode(allArchive.get('xl/workbook.xml'));
  for (const sheet of ['Remembered_Products', 'Offer_Campaigns', 'VKF9_Records', 'AUREM_RAW_RECORDS']) {
    assert.ok(allWorkbookXml.includes(`name="${sheet}"`), `Missing Excel sheet: ${sheet}`);
  }
});

test('Scenario 5: Fixed bundled AUREM fonts wired across assets, CSS, SVGs, SW & Native PDF engine', () => {
  const fontFiles = ['noto_sans.ttf', 'noto_sans_gujarati.ttf', 'oswald.ttf', 'merriweather.ttf'];
  for (const f of fontFiles) {
    const assetFont = path.join(ASSETS, 'fonts', f);
    assert.ok(fs.existsSync(assetFont), `Missing bundled asset font: ${f}`);
    assert.ok(fs.statSync(assetFont).size > 10_000, `Bundled asset font looks empty: ${f}`);
  }

  const fontCss = fs.readFileSync(path.join(ASSETS, 'aurem_fonts.css'), 'utf8');
  for (const fam of ['AuremSans', 'AuremCondensed', 'AuremSerif', 'AuremGujarati']) {
    assert.ok(fontCss.includes(`font-family: '${fam}'`), `Missing @font-face for ${fam}`);
  }
  assert.ok(fontCss.includes('text-size-adjust: 100%'));

  const html = fs.readFileSync(path.join(ASSETS, 'index.html'), 'utf8');
  assert.ok(html.includes('href="aurem_fonts.css"'));

  const previewJs = fs.readFileSync(path.join(ASSETS, 'preview.js'), 'utf8');
  assert.ok(previewJs.includes("'AuremSerif"));
  assert.ok(previewJs.includes("'AuremCondensed"));
  assert.ok(previewJs.includes("'AuremSans"));

  const noncoreJs = fs.readFileSync(path.join(ASSETS, 'noncore.js'), 'utf8');
  assert.ok(noncoreJs.includes("'AuremGujarati'"));
  assert.ok(noncoreJs.includes('AuremCondensed'));

  const swJs = fs.readFileSync(path.join(ASSETS, 'sw.js'), 'utf8');
  assert.ok(swJs.includes('./aurem_fonts.css'));
  for (const f of fontFiles) assert.ok(swJs.includes(`./fonts/${f}`), `SW missing ${f}`);

  const pdfKt = fs.readFileSync(path.join(KOTLIN_DIR, 'NativeTurboPdfEngine.kt'), 'utf8');
  assert.ok(pdfKt.includes('fonts/noto_sans.ttf'));
  assert.ok(pdfKt.includes('fonts/noto_sans_gujarati.ttf'));
  assert.ok(pdfKt.includes('fonts/oswald.ttf'));
  assert.ok(pdfKt.includes('fonts/merriweather.ttf'));
  assert.ok(pdfKt.includes('assetManager: AssetManager? = null'));
});

test('Scenario 6: CORE 1/20 boards default to Mahir’s Style — PER PCS & persist user choice', () => {
  const storage = makeMemStorage();
  assert.equal(readDefaultStyle20(storage), 'mahir', 'Fresh install must default to mahir');
  assert.equal(saveDefaultStyle20(storage, 'standard'), true);
  assert.equal(storage.getItem(DEFAULT_STYLE20_STORAGE_KEY), 'standard');
  assert.equal(readDefaultStyle20(storage), 'standard', 'Explicit standard choice must persist');
  assert.equal(saveDefaultStyle20(storage, 'invalid'), false, 'Invalid style must be rejected');
  assert.equal(readDefaultStyle20(storage), 'standard');
  assert.equal(saveDefaultStyle20(storage, 'mahir'), true);
  assert.equal(readDefaultStyle20(storage), 'mahir');

  const html = fs.readFileSync(path.join(ASSETS, 'index.html'), 'utf8');
  assert.ok(html.includes('<option value="mahir" selected>'), 'index.html #editStyle20 must select mahir by default');

  const appJs = fs.readFileSync(path.join(ASSETS, 'app.js'), 'utf8');
  assert.ok(appJs.includes('style20:getDefaultStyle20()'), 'initialChoice/manual/history must use getDefaultStyle20()');
  assert.ok(appJs.includes("setDefaultStyle20($('editStyle20').value)"), 'Changing #editStyle20 must persist user preference');
});

test('Scenario 7: Existing Phase 1/2/3 modules & SW registration remain intact', () => {
  const swJs = fs.readFileSync(path.join(ASSETS, 'sw.js'), 'utf8');
  for (const required of [
    './offer_manager.js',
    './vkf9_manager.js',
    './backup.js',
    './migration.js',
    './data_portability.js',
    './report_share.js',
    './tutorials.js'
  ]) {
    assert.ok(swJs.includes(required), `SW missing ${required}`);
  }
  const whatsNew = fs.readFileSync(path.join(ROOT, 'AUREM_WHATS_NEW.md'), 'utf8');
  assert.ok(whatsNew.includes('Interactive Guided Tutorials'));
  assert.ok(whatsNew.includes('Share Imported Reports'));
});
