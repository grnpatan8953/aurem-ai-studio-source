import test from 'node:test';
import assert from 'node:assert/strict';

const noop = () => {};
if (!globalThis.window) globalThis.window = { addEventListener: noop, matchMedia: () => ({ matches: false, addEventListener: noop }) };
if (!globalThis.document) globalThis.document = { getElementById: () => null, addEventListener: noop, querySelectorAll: () => [], querySelector: () => null, body: { dataset: {}, classList: { toggle: noop } } };
if (!globalThis.localStorage) globalThis.localStorage = { getItem: () => null, setItem: noop, removeItem: noop };

const {
  REPLICA_SCHEMA_VERSION,
  normalizeBlueprintV3,
  migrateReplicaRecordV2ToV3,
  addElementToBlueprint,
  deleteElementFromBlueprint
} = await import('../../main/assets/smart_replica_blueprint.js');
const { applySafeSpacing } = await import('../../main/assets/smart_replica_spacing.js');
const { renderBlueprintSvg, buildReplicaSheetPlanV3 } = await import('../../main/assets/smart_replica_renderer.js');
const { buildHeuristicBlueprintV3, isTokenUncertain } = await import('../../main/assets/smart_replica_ai.js');
const { isVectorSvgEligible } = await import('../../main/assets/turbo_export.js');

test('Benchmark 1: Priority Hard Luggage portrait B&W blueprint reconstructs cleanly with zero ghost photo behind edited text', () => {
  const priorityBp = normalizeBlueprintV3({
    orientation: 'portrait',
    background: { type: 'solid', color: '#FFFFFF' },
    borders: [{ x: 0.02, y: 0.02, w: 0.96, h: 0.96, strokeColor: '#111111', strokeWidth: 14 }],
    artworkCrops: [{ id: 'logo-1', x: 0.34, y: 0.06, w: 0.32, h: 0.08, label: 'Priority emblem', keepInReconstruction: true }],
    elements: [
      { id: 'brand', role: 'heading', text: 'PRIORITY', x: 0.1, y: 0.16, w: 0.8, h: 0.08, fontSizePct: 7.5, fontWeight: '900', textColor: '#111111' },
      { id: 'prod', role: 'product', text: 'HARD LUGGAGE', x: 0.1, y: 0.26, w: 0.8, h: 0.07, fontSizePct: 6.0, fontWeight: '800', textColor: '#111111' },
      { id: 'war', role: 'warranty', text: 'UNDER 5 YEARS WARRANTY', x: 0.1, y: 0.36, w: 0.8, h: 0.05, fontSizePct: 3.8, fontWeight: '800', textColor: '#FFFFFF', bgFillColor: '#111111' },
      { id: 'disc-lbl', role: 'subheading', text: 'FLAT DISCOUNT', x: 0.1, y: 0.45, w: 0.8, h: 0.05, fontSizePct: 4.2, fontWeight: '800', textColor: '#111111' },
      { id: 'disc', role: 'discount', text: '69%', x: 0.12, y: 0.52, w: 0.76, h: 0.24, fontSizePct: 21, fontWeight: '900', textColor: '#111111' },
      { id: 'foot', role: 'footer', text: '(T&C APPLY)', x: 0.15, y: 0.88, w: 0.7, h: 0.04, fontSizePct: 2.8, fontWeight: '700', textColor: '#111111' }
    ]
  });

  // Edit discount from 69% -> 55% and omit artwork crop (no full raw photo underneath text)
  priorityBp.elements.find(e => e.id === 'disc').text = '55%';
  const svgPrint = renderBlueprintSvg(priorityBp, { interactive: false, cropDataUrls: {} });

  assert.equal(priorityBp.schemaVersion, REPLICA_SCHEMA_VERSION);
  assert.ok(!svgPrint.includes('69%'), 'Edited discount must completely replace old value with zero ghost text');
  assert.ok(svgPrint.includes('55%'), 'Updated discount must be rendered cleanly');
  assert.ok(!svgPrint.includes('data:image/jpeg;base64,/fullposter'), 'Must not embed full background poster underneath text');
  assert.equal(isVectorSvgEligible(svgPrint), true, 'Smart Replica 3.0 export SVG must run through Native Skia Vector PDF Engine');
});

test('Benchmark 2: Ladies Kurti 2-panel yellow split board heuristic detects split columns, divider & paired pricing', () => {
  const ocrLayers = [
    { id: 'o1', text: 'NEW ARRIVAL', xNorm: 0.12, yNorm: 0.05, wNorm: 0.76, hNorm: 0.10, bgColorHex: '#F9D423', textColorHex: '#111111', fontSizePct: 8.5 },
    { id: 'o2', text: 'LADIES KURTI PLAZO DUPATTA SET', xNorm: 0.05, yNorm: 0.24, wNorm: 0.41, hNorm: 0.12, bgColorHex: '#FFF066', textColorHex: '#111111', fontSizePct: 4.5 },
    { id: 'o3', text: '₹1099 ONLY', xNorm: 0.06, yNorm: 0.44, wNorm: 0.39, hNorm: 0.16, bgColorHex: '#FFF066', textColorHex: '#111111', fontSizePct: 11 },
    { id: 'o4', text: '(3 PCS SET)', xNorm: 0.08, yNorm: 0.66, wNorm: 0.35, hNorm: 0.05, bgColorHex: '#FFF066', textColorHex: '#111111', fontSizePct: 3.5 },
    { id: 'o5', text: 'LADIES KURTI SET', xNorm: 0.54, yNorm: 0.24, wNorm: 0.41, hNorm: 0.12, bgColorHex: '#FFF066', textColorHex: '#111111', fontSizePct: 4.5 },
    { id: 'o6', text: '₹899 ONLY', xNorm: 0.55, yNorm: 0.44, wNorm: 0.39, hNorm: 0.16, bgColorHex: '#FFF066', textColorHex: '#111111', fontSizePct: 11 },
    { id: 'o7', text: '(FINAL PRICE ON THE PRODUCT)', xNorm: 0.53, yNorm: 0.84, wNorm: 0.42, hNorm: 0.04, bgColorHex: '#FFF066', textColorHex: '#111111', fontSizePct: 2.6 }
  ];

  const bp = buildHeuristicBlueprintV3({ orientation: 'landscape', ocrLayers, dominantBgHex: '#FFF066' });
  assert.ok(bp.panels.length >= 2, 'Should detect split left/right panels');
  assert.equal(bp.dividers.length, 1, 'Should insert vertical center divider between split columns');
  assert.ok(Math.abs(bp.dividers[0].x1 - 0.5) < 0.02);

  // Verify left column items stay cleanly left of x=0.5 divider and right column stay right of x=0.5
  const leftEl = bp.elements.find(e => e.text.includes('1099'));
  const rightEl = bp.elements.find(e => e.text.includes('899'));
  assert.ok(leftEl.x + leftEl.w < 0.5, 'Left panel text must not touch center divider');
  assert.ok(rightEl.x > 0.5, 'Right panel text must start cleanly after center divider');

  const svg = renderBlueprintSvg(bp, { interactive: false });
  assert.equal(isVectorSvgEligible(svg), true);
  assert.ok(svg.includes('<line '), 'Split board export SVG should emit crisp divider line');
});

test('Safe-Spacing Engine enforces border clearance, resolves vertical collisions, and shrinks long edited text', () => {
  const crowded = normalizeBlueprintV3({
    orientation: 'portrait',
    borders: [{ x: 0.02, y: 0.02, w: 0.96, h: 0.96, strokeColor: '#000000', strokeWidth: 16 }],
    elements: [
      {
        id: 'top',
        role: 'heading',
        text: 'EXTRA LONG SUPERMARKET PROMOTIONAL HEADER WORDING THAT MUST FIT INSIDE THE BORDER',
        x: 0.005, // intentionally colliding with outer border!
        y: 0.01,
        w: 0.99,
        h: 0.08,
        fontSizePct: 14
      },
      {
        id: 'second',
        role: 'product',
        text: 'ITEM DESCRIPTION',
        x: 0.08,
        y: 0.06, // intentionally overlapping 'top'
        w: 0.84,
        h: 0.08,
        fontSizePct: 8
      }
    ]
  });

  const spaced = applySafeSpacing(crowded);
  const top = spaced.elements[0];
  const second = spaced.elements[1];

  assert.ok(top.x >= 0.035, `Expected border safe left inset, got x=${top.x}`);
  assert.ok(top.x + top.w <= 0.965, 'Expected border safe right inset');
  assert.ok(top.fontSizePct < 14, `Expected long headline font size to scale down, got ${top.fontSizePct}`);
  assert.ok(second.y >= top.y + top.h, `Expected vertical overlap resolved (second.y=${second.y}, topBottom=${top.y + top.h})`);
});

test('Uncertainty detection flags ambiguous tokens and hides review badges during export', () => {
  assert.equal(isTokenUncertain('₹1?9 ONLY', 0.3, 0.08).uncertain, true);
  assert.equal(isTokenUncertain('₹199 ONLY', 0.3, 0.08).uncertain, false);

  const bp = normalizeBlueprintV3({
    orientation: 'portrait',
    elements: [
      { id: 'u1', role: 'price', text: '₹?99', x: 0.2, y: 0.4, w: 0.6, h: 0.14, uncertain: true, uncertainReason: 'Unclear first digit' }
    ]
  });

  const interactiveSvg = renderBlueprintSvg(bp, { interactive: true, selectedElementId: 'u1' });
  const exportSvg = renderBlueprintSvg(bp, { interactive: false });

  assert.ok(interactiveSvg.includes('data-uncertain-badge="u1"'), 'Interactive preview must show ? badge on uncertain text');
  assert.ok(interactiveSvg.includes('data-resize-handle="u1"'), 'Interactive preview must show touch resize handle');
  assert.ok(!exportSvg.includes('data-uncertain-badge'), 'Export SVG must NEVER show uncertainty badges');
  assert.ok(!exportSvg.includes('data-resize-handle'), 'Export SVG must NEVER show editor resize handles');
});

test('Auto-migrates saved Smart Replica v2 records cleanly to v3 Blueprint and supports Add/Delete elements', () => {
  const legacyV2 = {
    id: 'rep-old',
    title: 'LEGACY BOARD',
    orientation: 'portrait',
    boardSize: '1/4',
    enhancedMasterDataUrl: 'data:image/jpeg;base64,/9j/4AAQ',
    layers: [
      { id: 'l1', text: 'BUY 1 GET 1 FREE', xNorm: 0.1, yNorm: 0.2, wNorm: 0.8, hNorm: 0.15, fontSizePct: 8, textColorHex: '#000000' }
    ]
  };
  const migrated = migrateReplicaRecordV2ToV3(legacyV2);
  assert.equal(migrated.schemaVersion, 3);
  assert.equal(migrated.elements.length, 1);
  assert.equal(migrated.elements[0].text, 'BUY 1 GET 1 FREE');

  const { blueprint: withExtra, addedId } = addElementToBlueprint(migrated, { text: 'LIMITED STOCK', role: 'footer' });
  assert.equal(withExtra.elements.length, 2);
  const afterDelete = deleteElementFromBlueprint(withExtra, addedId);
  assert.equal(afterDelete.elements.length, 1);

  // Sheet sizing preserves 0.90x on 1/20 & >= 3mm margin
  const plan20 = buildReplicaSheetPlanV3({
    svg: renderBlueprintSvg(afterDelete, { interactive: false }),
    boardSize: '1/20',
    orientation: 'portrait',
    copies: 5
  });
  assert.equal(plan20.descriptors.length, 1);
  assert.equal(plan20.descriptors[0].boards.length, 5);
  assert.ok(plan20.descriptors[0].boards[0].x >= 3, 'Expected >= 3mm safe edge inset');
});
