import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  paperGroup,
  planByPaper,
  filterCoreBoardItems,
  boardPhysicalSize
} from '../../main/assets/preview.js';
import {
  compareOfferSets,
  collectOfferItemsForComparison
} from '../../main/assets/offer_manager_helpers.js';

const ASSETS = path.resolve('app/src/main/assets');
const readAsset = name => fs.readFileSync(path.join(ASSETS, name), 'utf8');

test('PINK paper takes priority over FOCUS for B1G1, B1G2, and B2G2 (auto + manual)', () => {
  for (const fmt of ['B1G1', 'B1G2', 'B2G2']) {
    assert.equal(paperGroup({ format: { format: fmt, focus: false } }), 'PINK');
    assert.equal(paperGroup({ format: { format: fmt, focus: true } }), 'PINK');
  }
  assert.equal(paperGroup({ format: { format: 'ONLY', focus: true } }), 'YELLOW');
  assert.equal(paperGroup({ format: { format: '₹ OFF', focus: true } }), 'YELLOW');
  assert.equal(paperGroup({ format: { format: '% OFF', focus: true } }), 'YELLOW');
  assert.equal(paperGroup({ format: { format: 'ONLY', focus: false } }), 'WHITE');
  assert.equal(paperGroup({ format: { format: '₹ OFF', focus: false } }), 'WHITE');
  assert.equal(paperGroup({ format: { format: '% OFF', focus: false } }), 'WHITE');
});

test('planByPaper packs PINK separately alongside WHITE and YELLOW', () => {
  const mk = (code, format, focus, size = '1/8', copies = 1) => ({
    product: { code, baseCode: code, name: `ITEM ${code}`, mrp: '100', retail: '50' },
    format: { format, focus, permanent: false, mrpCents: 10000, spCents: 5000, detail: format },
    choice: { name: `ITEM ${code}`, size, copies, style20: 'mahir', qty: '', unit: '' }
  });
  const items = [
    mk('000000001', 'ONLY', false),
    mk('000000002', 'ONLY', true),
    mk('000000003', 'B1G1', true),
    mk('000000004', 'B1G2', false),
    mk('000000005', 'B2G2', true)
  ];
  const pages = planByPaper(items, 'standard', 3);
  const papers = pages.map(p => p.paper);
  assert.deepEqual(papers, ['WHITE', 'YELLOW', 'PINK']);
  assert.equal(pages[0].items.length, 1);
  assert.equal(pages[1].items.length, 1);
  assert.equal(pages[2].items.length, 3);
});

test('CORE 1/8 keeps exact physical dimensions while UI renames label to 1/9 and hides old 1/9', () => {
  const phys = boardPhysicalSize('1/8');
  assert.ok(Math.abs(phys.w - 94.5) < 0.05, `Expected width ~94.5mm, got ${phys.w}`);
  assert.ok(Math.abs(phys.h - 66.825) < 0.05, `Expected height ~66.825mm, got ${phys.h}`);

  const html = readAsset('index.html');
  assert.ok(html.includes('value="PINK"'), 'index.html must include PINK radio option');
  for (const id of ['editSize', 'coreBulkSize', 'quickSize']) {
    const m = html.match(new RegExp(`id="${id}"[^>]*>([\\s\\S]*?)</select>`));
    assert.ok(m, `Missing #${id} select`);
    assert.ok(!m[1].includes('value="1/9"'), `#${id} must NOT contain old value="1/9"`);
    assert.ok(m[1].includes('<option value="1/8">1/9 • 8 per A4</option>'), `#${id} must label value="1/8" as 1/9`);
  }
  const appJs = readAsset('app.js');
  assert.ok(appJs.includes("const coreSizeLabel=s=>s==='1/8'?'1/9':s;"));
  assert.ok(appJs.includes("const CORE_SELECTABLE_SIZES=['1/20','1/8','1/4','1/3','1/2','1/1'];"));
  // NON-CORE must remain untouched (still no PINK paper)
  const nonCoreJs = readAsset('noncore.js');
  assert.ok(!nonCoreJs.includes("'PINK'"));
});

test('filterCoreBoardItems handles optional empty, single, combined AND/OR, and zero-match filters', () => {
  const mk = (code, size, format) => ({
    product: { code },
    choice: { size },
    format: { format }
  });
  const items = [
    mk('1', '1/8', 'B1G1'),
    mk('2', '1/4', 'B1G1'),
    mk('3', '1/8', 'ONLY'),
    mk('4', '1/2', '₹ OFF')
  ];
  assert.equal(filterCoreBoardItems(items, {}).length, 4);
  assert.equal(filterCoreBoardItems(items, { sizes: new Set(['1/8']) }).length, 2);
  assert.equal(filterCoreBoardItems(items, { types: new Set(['B1G1']) }).length, 2);
  assert.deepEqual(
    filterCoreBoardItems(items, { sizes: new Set(['1/8', '1/4']), types: new Set(['B1G1', 'ONLY']) }).map(x => x.product.code),
    ['1', '2', '3']
  );
  assert.deepEqual(
    filterCoreBoardItems(items, { sizes: new Set(['1/2']), types: new Set(['B1G1']) }),
    []
  );

  // Print filter panel must NOT contain Paper Colour filter
  const html = readAsset('index.html');
  const panel = html.match(/id="corePrintFilterPanel"[\s\S]*?<\/div>\s*<div class="preview-controls-bar">/);
  assert.ok(panel, 'Missing #corePrintFilterPanel');
  assert.ok(panel[0].includes('Board Size'));
  assert.ok(panel[0].includes('Board Type'));
  assert.ok(!/Paper Colou?r/i.test(panel[0]), 'Print filter panel must NOT include Paper Colour');
});

test('VKF9 search row CSS defeats global .action width:100% and uses compact search icon', () => {
  const vkf9Css = readAsset('vkf9_manager.css');
  assert.ok(vkf9Css.includes('.vkf9-shell .vkf9-top-search-row > input'));
  assert.ok(vkf9Css.includes('flex: 1 1 0%;'));
  assert.ok(vkf9Css.includes('.vkf9-shell .vkf9-top-search-row .action'));
  assert.ok(vkf9Css.includes('flex: 0 0 44px;'));

  const vkf9Js = readAsset('vkf9_manager.js');
  assert.ok(vkf9Js.includes('id="vkf9LookupBtn" aria-label="Search product"'));
  assert.ok(vkf9Js.includes('SEARCH_ICON_SVG'));
  assert.ok(vkf9Js.includes('id="vkf9HistorySearch"'));
});

test('Offer Manager pure comparison separates Not Updated, Updated, and Warnings accurately', () => {
  const context = {
    importedAt: '2026-12-29T08:30:00.000Z',
    master: {
      products: {
        '013012535': { code: '013012535', name: 'ARIEL LIQ 6KG PCH TL', mrp: '999', retail: '849' },
        '000045678': { code: '000045678', name: 'SURF EXCEL 1KG', mrp: '150', retail: '129.5' },
        '000099999': { code: '000099999', name: 'TEA 500G', mrp: '260', retail: '220' }
      },
      lookups: {}
    },
    focus: ['000099999'],
    nonCoreFocus: []
  };
  const offers = [
    { itemKey: 'CODE:013012535', code: '013012535', name: 'ARIEL LIQ 6KG PCH TL', retail: '789' },
    { itemKey: 'CODE:000045678', code: '000045678', name: 'SURF EXCEL 1KG', retail: '129.50' },
    { itemKey: 'CODE:777777777', code: '777777777', name: 'UNKNOWN ITEM', retail: '99' },
    { itemKey: 'CODE:013012535_OCR', code: '013012535', name: 'ARIEL LIQ OCR', retail: '849', needsReview: true }
  ];
  const res = compareOfferSets(offers, context);
  assert.equal(res.hasStock, true);
  assert.equal(res.notUpdated.length, 1);
  assert.equal(res.notUpdated[0].matchedCode, '013012535');
  assert.equal(res.updated.length, 1);
  assert.equal(res.updated[0].matchedCode, '000045678');
  assert.equal(res.warnings.length, 2, 'Unmatched and OCR-flagged lines must stay in warnings, never Updated');

  // Auto-reuse existing FOCUS items carrying prices without manual sync button
  const autoItems = collectOfferItemsForComparison([], context);
  assert.equal(autoItems.length, 1);
  assert.equal(autoItems[0].code, '000099999');

  const omJs = readAsset('offer_manager.js');
  assert.ok(!omJs.includes('DOUBLE_TICK_SVG'), 'Offer Manager must not include double-tick task buttons');
  assert.ok(!omJs.includes('Sync FOCUS'), 'Offer Manager must not include manual Sync FOCUS button');
  assert.ok(omJs.includes('aurem-master-updated'), 'Offer Manager must auto-refresh on stock report import');
  assert.ok(omJs.includes('id="omTabNotUpdated"') && omJs.includes('id="omTabUpdated"'));
});
