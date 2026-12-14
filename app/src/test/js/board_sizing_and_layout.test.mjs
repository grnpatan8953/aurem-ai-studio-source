import test from 'node:test';
import assert from 'node:assert/strict';

const noopEl = {
  addEventListener: () => {},
  removeEventListener: () => {},
  querySelector: () => null,
  querySelectorAll: () => [],
  closest: () => null,
  focus: () => {},
  select: () => {},
  classList: { toggle: () => {}, add: () => {}, remove: () => {}, contains: () => true },
  setAttribute: () => {},
  appendChild: () => {},
  prepend: () => {},
  style: {},
  dataset: {},
  value: '',
  textContent: '',
  innerHTML: ''
};
globalThis.window = globalThis.window || { addEventListener: () => {} };
globalThis.document = globalThis.document || {
  getElementById: () => noopEl,
  querySelector: () => noopEl,
  querySelectorAll: () => [],
  addEventListener: () => {},
  createElement: () => noopEl,
  body: { dataset: {} },
  documentElement: { clientWidth: 390 }
};
if (typeof globalThis.location === 'undefined') {
  globalThis.location = { protocol: 'https:', href: 'https://appassets.androidplatform.net/' };
}
if (typeof globalThis.localStorage === 'undefined') {
  globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
}
if (typeof globalThis.navigator === 'undefined') {
  globalThis.navigator = { storage: {} };
}

const preview = await import('../../main/assets/preview.js');
const { boardFormat } = await import('../../main/assets/core.js');
const { buildReplicaSheetPlan } = await import('../../main/assets/smart_replica.js');
const { computeExportKey } = await import('../../main/assets/turbo_export.js');

const {
  SAFE_PAGE_INSET_MM,
  REDUCED_BOARD_SCALE,
  REDUCED_BOARD_SIZES,
  FORMAT_SIZE,
  boardSizeScale,
  sheetDimensionsMm,
  boardPhysicalSize,
  computePageBoardPlacements,
  pagePlan,
  pageSaverPlan,
  packMixedBoardsA4,
  a4Svg,
  coreBoardPdfDescriptors
} = preview;

function makeItem(size, copies = 1, codeSuffix = '1') {
  const product = {
    code: `10000000${codeSuffix}`,
    name: `SAMPLE BOARD ${size}`,
    mrp: 199,
    retail: 149
  };
  const choice = {
    name: product.name,
    size,
    copies,
    manualFormat: 'ONLY'
  };
  const format = boardFormat(product, new Set(), new Set(), 'ONLY');
  return { product, choice, format };
}

test('exactly 1/1, 1/4, 1/8, and 1/20 use 0.90x scale while other sizes remain 1.00x', () => {
  assert.equal(REDUCED_BOARD_SCALE, 0.90);
  assert.deepEqual([...REDUCED_BOARD_SIZES].sort(), ['1/1', '1/20', '1/4', '1/8']);

  for (const s of ['1/1', '1/4', '1/8', '1/20']) {
    assert.equal(boardSizeScale(s), 0.90, `Expected 0.90 scale for ${s}`);
  }
  for (const s of ['1/2', '1/3', '1/5', '1/6', '1/9']) {
    assert.equal(boardSizeScale(s), 1.0, `Expected 1.00 scale for ${s}`);
  }

  const p1 = boardPhysicalSize('1/1');
  assert.ok(Math.abs(p1.w - 267.3) < 1e-6);
  assert.ok(Math.abs(p1.h - 189.0) < 1e-6);

  const p4 = boardPhysicalSize('1/4');
  assert.ok(Math.abs(p4.w - 133.65) < 1e-6);
  assert.ok(Math.abs(p4.h - 94.5) < 1e-6);

  const p8 = boardPhysicalSize('1/8');
  assert.ok(Math.abs(p8.w - 94.5) < 1e-6);
  assert.ok(Math.abs(p8.h - 66.825) < 1e-6);

  // CORE 1/20 is landscape (4x5 on 297x210)
  const p20Core = boardPhysicalSize('1/20');
  assert.ok(Math.abs(p20Core.w - 66.825) < 1e-6);
  assert.ok(Math.abs(p20Core.h - 37.8) < 1e-6);

  // NON-CORE 1/20 is portrait (4x5 on 210x297)
  const p20NonCore = boardPhysicalSize('1/20', { cols: 4, rows: 5, portrait: true });
  assert.ok(Math.abs(p20NonCore.w - 47.25) < 1e-6);
  assert.ok(Math.abs(p20NonCore.h - 53.46) < 1e-6);
});

test('reduced boards render at exact 0.90x physical size once, centered, with >= 3mm safe edges', () => {
  const cases = [
    { size: '1/1', spec: FORMAT_SIZE['1/1'], expW: 267.3, expH: 189.0 },
    { size: '1/4', spec: FORMAT_SIZE['1/4'], expW: 133.65, expH: 94.5 },
    { size: '1/8', spec: FORMAT_SIZE['1/8'], expW: 94.5, expH: 66.825 },
    { size: '1/20', spec: FORMAT_SIZE['1/20'], expW: 66.825, expH: 37.8 },
    { size: '1/20', spec: { cols: 4, rows: 5, portrait: true }, expW: 47.25, expH: 53.46 }
  ];

  for (const c of cases) {
    const count = c.spec.cols * c.spec.rows;
    const { w: pw, h: ph } = sheetDimensionsMm(c.spec.portrait);
    const rects = computePageBoardPlacements({
      ...c.spec,
      size: c.size,
      items: Array.from({ length: count })
    });

    assert.equal(rects.length, count, `Preserved grid capacity for ${c.size}`);
    for (const r of rects) {
      assert.ok(Math.abs(r.w - c.expW) < 1e-5, `${c.size} width ${r.w} !== ${c.expW} (double-scaled?)`);
      assert.ok(Math.abs(r.h - c.expH) < 1e-5, `${c.size} height ${r.h} !== ${c.expH} (double-scaled?)`);
      assert.ok(r.x >= SAFE_PAGE_INSET_MM - 1e-6, `${c.size} left edge ${r.x} < 3mm`);
      assert.ok(r.y >= SAFE_PAGE_INSET_MM - 1e-6, `${c.size} top edge ${r.y} < 3mm`);
      assert.ok(r.x + r.w <= pw - SAFE_PAGE_INSET_MM + 1e-6, `${c.size} right overflow`);
      assert.ok(r.y + r.h <= ph - SAFE_PAGE_INSET_MM + 1e-6, `${c.size} bottom overflow`);
    }

    // Leftmost and rightmost margins on the sheet must be symmetric
    const minLeft = Math.min(...rects.map(r => r.x));
    const maxRight = Math.max(...rects.map(r => r.x + r.w));
    const minTop = Math.min(...rects.map(r => r.y));
    const maxBottom = Math.max(...rects.map(r => r.y + r.h));
    assert.ok(Math.abs(minLeft - (pw - maxRight)) < 1e-5, `${c.size} horizontal symmetry`);
    assert.ok(Math.abs(minTop - (ph - maxBottom)) < 1e-5, `${c.size} vertical symmetry`);
  }
});

test('non-reduced sizes preserve aspect ratio and stay within >= 3mm safe printable area', () => {
  for (const size of ['1/2', '1/3', '1/9']) {
    const spec = FORMAT_SIZE[size];
    const count = spec.cols * spec.rows;
    const { w: pw, h: ph } = sheetDimensionsMm(spec.portrait);
    const rects = computePageBoardPlacements({
      ...spec,
      size,
      items: Array.from({ length: count })
    });
    assert.equal(rects.length, count);

    const rawRatio = (pw / spec.cols) / (ph / spec.rows);
    for (const r of rects) {
      assert.ok(Math.abs((r.w / r.h) - rawRatio) < 1e-5, `${size} aspect ratio distorted`);
      assert.ok(r.x >= SAFE_PAGE_INSET_MM - 1e-6);
      assert.ok(r.y >= SAFE_PAGE_INSET_MM - 1e-6);
      assert.ok(r.x + r.w <= pw - SAFE_PAGE_INSET_MM + 1e-6);
      assert.ok(r.y + r.h <= ph - SAFE_PAGE_INSET_MM + 1e-6);
    }
  }
});

test('Page Saver enforces >= 3mm safe printable area even with legacy margin=0 and mixed sizes', () => {
  const mixed = [
    makeItem('1/4', 1, '1'),
    makeItem('1/8', 2, '2'),
    makeItem('1/20', 4, '3'),
    makeItem('1/2', 1, '4')
  ];
  const pages = pageSaverPlan(mixed, 0);
  assert.ok(pages.length >= 1);
  for (const pg of pages) {
    const { w: pw, h: ph } = sheetDimensionsMm(pg.portrait);
    const rects = computePageBoardPlacements(pg);
    for (const r of rects) {
      assert.ok(r.x >= SAFE_PAGE_INSET_MM - 1e-6, `Saver x=${r.x} < 3mm`);
      assert.ok(r.y >= SAFE_PAGE_INSET_MM - 1e-6, `Saver y=${r.y} < 3mm`);
      assert.ok(r.x + r.w <= pw - SAFE_PAGE_INSET_MM + 1e-6, `Saver right overflow`);
      assert.ok(r.y + r.h <= ph - SAFE_PAGE_INSET_MM + 1e-6, `Saver bottom overflow`);
    }
  }

  // Edge case: large 1/2 board packed solo with margin=0 still fits with >= 3mm safe inset
  const packedLarge = packMixedBoardsA4([{ phys: boardPhysicalSize('1/2'), choice: { size: '1/2' } }], 0);
  assert.equal(packedLarge.length, 1);
  const r0 = packedLarge[0].items[0];
  assert.ok(r0.x >= SAFE_PAGE_INSET_MM - 1e-6 && r0.y >= SAFE_PAGE_INSET_MM - 1e-6);
  assert.ok(r0.x + r0.w <= 210 - SAFE_PAGE_INSET_MM + 1e-6);
  assert.ok(r0.y + r0.h <= 297 - SAFE_PAGE_INSET_MM + 1e-6);
});

test('preview SVG and PDF export descriptors share identical physical board coordinates', () => {
  const sels = [makeItem('1/4', 3, '4'), makeItem('1/8', 4, '8')];
  const pages = pagePlan(sels);
  const { descriptors } = coreBoardPdfDescriptors(sels, pages);

  assert.equal(descriptors.length, pages.length);

  for (let pIdx = 0; pIdx < pages.length; pIdx++) {
    const previewSvg = a4Svg(pages[pIdx], { watermark: false, showSafeGuide: true });
    const cleanSvg = a4Svg(pages[pIdx], { watermark: false, showSafeGuide: false });

    assert.ok(previewSvg.includes('data-preview-guide="safe-area"'), 'Preview must render safe-area guide');
    assert.ok(!cleanSvg.includes('data-preview-guide="safe-area"'), 'Clean export SVG must not include preview guide');

    const nestedRects = [...cleanSvg.matchAll(/<svg x="([0-9.]+)" y="([0-9.]+)" width="([0-9.]+)" height="([0-9.]+)"/g)]
      .map(m => ({ x: Number(m[1]), y: Number(m[2]), w: Number(m[3]), h: Number(m[4]) }));

    const descBoards = descriptors[pIdx].boards;
    assert.equal(nestedRects.length, descBoards.length);
    for (let i = 0; i < descBoards.length; i++) {
      assert.ok(Math.abs(nestedRects[i].x - descBoards[i].x) < 1e-3);
      assert.ok(Math.abs(nestedRects[i].y - descBoards[i].y) < 1e-3);
      assert.ok(Math.abs(nestedRects[i].w - descBoards[i].w) < 1e-3);
      assert.ok(Math.abs(nestedRects[i].h - descBoards[i].h) < 1e-3);
    }
  }

  // Export key uses updated v3 signature so stale pre-fix PDFs are never reused from disk cache
  const { exportKey, rawSig } = computeExportKey('core', descriptors);
  assert.ok(exportKey.startsWith('tx_core_'));
  assert.ok(rawSig.startsWith('v3:'));
});

test('Smart Replica sheet plan applies 0.90x to reduced sizes and enforces >= 3mm safe bounds', () => {
  const sampleBoardSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="705" viewBox="0 0 1000 705"><rect width="1000" height="705" fill="white"/></svg>';

  const plan1 = buildReplicaSheetPlan({ svg: sampleBoardSvg, boardSize: '1/1', orientation: 'landscape', copies: 1 });
  const b1 = plan1.descriptors[0].boards[0];
  assert.ok(Math.abs(b1.w - 267.3) < 1e-5);
  assert.ok(Math.abs(b1.h - 189.0) < 1e-5);
  assert.ok(Math.abs(b1.x - 14.85) < 1e-5);
  assert.ok(Math.abs(b1.y - 10.5) < 1e-5);

  const plan4 = buildReplicaSheetPlan({ svg: sampleBoardSvg, boardSize: '1/4', orientation: 'landscape', copies: 4 });
  assert.equal(plan4.descriptors[0].boards.length, 4);
  for (const b of plan4.descriptors[0].boards) {
    assert.ok(Math.abs(b.w - 133.65) < 1e-5);
    assert.ok(Math.abs(b.h - 94.5) < 1e-5);
    assert.ok(b.x >= 3 - 1e-6 && b.y >= 3 - 1e-6);
  }
});

test('1/20 partial A4 sheet (1 or 2 boards) centers symmetrically in both preview SVG and PDF descriptors', () => {
  const single = [makeItem('1/20', 1, '1')];
  const pages1 = pagePlan(single);
  assert.equal(pages1.length, 1);
  const { descriptors: desc1 } = coreBoardPdfDescriptors(single, pages1);
  const r1 = desc1[0].boards[0];
  assert.ok(Math.abs(r1.w - 66.825) < 1e-5);
  assert.ok(Math.abs(r1.h - 37.8) < 1e-5);
  // Dead center of 297x210 A4 sheet
  assert.ok(Math.abs(r1.x - (297 - 66.825) / 2) < 1e-4, `Expected centered X, got ${r1.x}`);
  assert.ok(Math.abs(r1.y - (210 - 37.8) / 2) < 1e-4, `Expected centered Y, got ${r1.y}`);

  const clean1 = a4Svg(pages1[0], { watermark: false, showSafeGuide: false });
  const m = clean1.match(/<svg x="([0-9.]+)" y="([0-9.]+)" width="([0-9.]+)" height="([0-9.]+)"/);
  assert.ok(m, 'Missing nested SVG rect');
  assert.ok(Math.abs(Number(m[1]) - r1.x) < 1e-3);
  assert.ok(Math.abs(Number(m[2]) - r1.y) < 1e-3);

  // Two 1/20 boards center as a horizontal pair vertically centered on A4
  const two = [makeItem('1/20', 2, '2')];
  const pages2 = pagePlan(two);
  const rects2 = computePageBoardPlacements(pages2[0]);
  assert.equal(rects2.length, 2);
  assert.ok(Math.abs(rects2[0].y - rects2[1].y) < 1e-5);
  assert.ok(Math.abs(rects2[0].x - (297 - (rects2[1].x + rects2[1].w))) < 1e-4, '2-board 1/20 pair must be horizontally symmetric');
  assert.ok(Math.abs(rects2[0].y - (210 - (rects2[0].y + rects2[0].h))) < 1e-4, '2-board 1/20 pair must be vertically symmetric');

  // NON-CORE portrait 1/20 single board also centers at 0.90x scale
  const ncSingle = computePageBoardPlacements({ cols: 4, rows: 5, portrait: true, size: '1/20', items: [{}] });
  assert.ok(Math.abs(ncSingle[0].w - 47.25) < 1e-5);
  assert.ok(Math.abs(ncSingle[0].h - 53.46) < 1e-5);
  assert.ok(Math.abs(ncSingle[0].x - (210 - 47.25) / 2) < 1e-4);
  assert.ok(Math.abs(ncSingle[0].y - (297 - 53.46) / 2) < 1e-4);
});

test('1/20 compactBoardSvg aligns ONLY footer to center, matches Rupee/ONLY baselines, and centers product name', () => {
  const { boardSvg } = preview;
  const badam = { code: '100000088', name: '8 BADAM-1 KG', mrp: 1400, retail: 1099 };
  const fmtOnly = boardFormat(badam, new Set(), new Set(), 'ONLY');
  const resOnly = boardSvg(badam, fmtOnly, { name: badam.name, size: '1/20', copies: 1, manualFormat: 'ONLY' });

  assert.equal(resOnly.overflow, false);
  // Centered product name at x=700 without artificial full-width stretching for short names
  assert.ok(resOnly.svg.includes('x="700.00"'), 'Product name should be centered at W/2=700');
  assert.ok(resOnly.svg.includes('data-zone="product-name"'));

  // Centered MRP footer on ONLY board
  const footMatch = resOnly.svg.match(/<text[^>]*data-zone="compact-footer"[^>]*>/);
  assert.ok(footMatch, 'Expected compact-footer node');
  assert.ok(footMatch[0].includes('x="700.00"'), `Expected centered ONLY footer at x=700, got ${footMatch[0]}`);
  assert.ok(footMatch[0].includes('text-anchor="middle"'), `Expected middle anchor on ONLY footer, got ${footMatch[0]}`);

  // Qualifier baseline aligned with numeric artwork bottom edge (~377)
  const qualMatch = resOnly.svg.match(/<text[^>]*y="([0-9.]+)"[^>]*data-zone="qualifier"/);
  assert.ok(qualMatch, 'Expected qualifier node');
  const qualY = Number(qualMatch[1]);
  assert.ok(qualY >= 365 && qualY <= 380, `Expected aligned qualifier baseline ~376, got ${qualY}`);

  // ₹ OFF keeps left MRP + right Price balanced
  const fmtOff = boardFormat(badam, new Set(), new Set(), '₹ OFF');
  const resOff = boardSvg(badam, fmtOff, { name: badam.name, size: '1/20', copies: 1, manualFormat: '₹ OFF' });
  const offFootMatches = [...resOff.svg.matchAll(/<text[^>]*data-zone="compact-footer"[^>]*>/g)];
  assert.equal(offFootMatches.length, 2, '₹ OFF should show both MRP and Price footers');
  assert.ok(offFootMatches[0][0].includes('text-anchor="start"'));
  assert.ok(offFootMatches[1][0].includes('text-anchor="end"'));
});

