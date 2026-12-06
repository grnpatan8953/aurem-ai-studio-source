import test from 'node:test';
import assert from 'node:assert/strict';

if (typeof globalThis.Blob === 'undefined') {
  const { Blob } = await import('node:buffer');
  globalThis.Blob = Blob;
}
if (typeof globalThis.btoa === 'undefined') {
  globalThis.btoa = (bin) => Buffer.from(bin, 'binary').toString('base64');
}

const { boardSvg, coreBoardPdfDescriptors, jpegPdf } = await import('../../main/assets/preview.js');
const { boardFormat } = await import('../../main/assets/core.js');
const {
  isVectorSvgEligible,
  isVectorDescriptorEligible,
  computeExportKey,
  compileVectorPayload,
  exportDescriptorPdf,
  exportImageSheetWithTurbo,
  clearPreparedExportCache
} = await import('../../main/assets/turbo_export.js');

function makeCoreSelections(count = 160) {
  const selections = [];
  const perm = new Set();
  const focus = new Set();
  for (let i = 0; i < count; i++) {
    const product = {
      code: String(100000000 + i),
      name: `TEST PRODUCT ${i % 8} PACK`,
      mrp: 200 + (i % 8) * 10,
      retail: 100 + (i % 8) * 5
    };
    const manualFormat = i % 3 === 0 ? 'B1G1' : (i % 2 === 0 ? 'ONLY' : '₹ OFF');
    const choice = {
      name: product.name,
      size: '1/8',
      copies: 1,
      manualFormat
    };
    const fmt = boardFormat(product, perm, focus, manualFormat);
    selections.push({ product, choice, format: fmt });
  }
  return selections;
}

test('isVectorSvgEligible routes native vector SVGs vs WebView-only Gujarati/image SVGs', () => {
  const sampleSel = makeCoreSelections(1)[0];
  const coreArt = boardSvg(sampleSel.product, sampleSel.format, sampleSel.choice);
  assert.equal(isVectorSvgEligible(coreArt.svg), true);

  // Bilingual Gujarati SVG must route to WebView fallback (Noto Sans Gujarati shaping)
  const gujSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="705" viewBox="0 0 1000 705"><rect width="1000" height="705" fill="white"/><text x="500" y="300">ઘઉંનો લોટ</text></svg>';
  assert.equal(isVectorSvgEligible(gujSvg), false);

  // Image/Replica SVG must route to WebView raster fallback
  const imgSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="705" viewBox="0 0 1000 705"><image href="data:image/jpeg;base64,/9j/4AAQ" x="0" y="0" width="1000" height="705"/></svg>';
  assert.equal(isVectorSvgEligible(imgSvg), false);
});

test('coreBoardPdfDescriptors + compileVectorPayload deduplicates templates for 20-page A4 batch', () => {
  // 8 distinct products x 20 copies each = 160 boards = 20 x 1/8 A4 pages
  const base8 = makeCoreSelections(8).map((s) => ({
    ...s,
    choice: { ...s.choice, copies: 20 }
  }));

  const t0 = performance.now();
  const { descriptors, planningMs } = coreBoardPdfDescriptors(base8);
  const { exportKey } = computeExportKey('core', descriptors);
  const payload = compileVectorPayload(exportKey, descriptors);
  const totalMs = performance.now() - t0;

  assert.equal(descriptors.length, 20);
  assert.equal(payload.pages.length, 20);
  assert.equal(payload.templates.length, 8);
  assert.ok(isVectorDescriptorEligible(descriptors));
  assert.ok(totalMs < 1000, `Expected 20-page descriptor compile under 1s, took ${totalMs.toFixed(1)}ms`);
  assert.ok(planningMs >= 0);

  // Changing a price invalidates exportKey immediately
  const edited = makeCoreSelections(8).map((s, idx) => ({
    ...s,
    choice: { ...s.choice, copies: 20, manualPrice: idx === 0 ? '99' : '' },
    format: idx === 0 ? boardFormat({ ...s.product, retail: 99 }, new Set(), new Set(), s.choice.manualFormat) : s.format
  }));
  const editedDesc = coreBoardPdfDescriptors(edited).descriptors;
  const { exportKey: editedKey } = computeExportKey('core', editedDesc);
  assert.notEqual(exportKey, editedKey);
});

test('exportDescriptorPdf native vector path reuses prepared PDF across Save -> Share -> Print', async () => {
  clearPreparedExportCache();
  globalThis.window = globalThis.window || {};
  const nativeStore = new Set();
  const calls = { build: 0, exec: 0, fallback: 0 };

  const fakeNative = {
    hasPreparedExport(key) {
      return nativeStore.has(key);
    },
    buildAndExecuteVectorPdf(payloadJson, action, fileNameOrTitle, targetPackage, cbId) {
      calls.build++;
      const parsed = JSON.parse(payloadJson);
      nativeStore.add(parsed.exportKey);
      queueMicrotask(() => {
        globalThis.window.onAuremTurboExportResult(cbId, true, fileNameOrTitle, {
          engine: 'native-vector-skia',
          bytes: 24576,
          pages: parsed.pages.length,
          templates: parsed.templates.length,
          cacheHit: false
        });
      });
    },
    executePreparedExport(key, action, fileNameOrTitle, targetPackage, cbId) {
      calls.exec++;
      queueMicrotask(() => {
        globalThis.window.onAuremTurboExportResult(cbId, true, fileNameOrTitle, {
          engine: 'disk-cache-hit',
          bytes: 24576,
          cacheHit: true
        });
      });
    }
  };

  const { descriptors } = coreBoardPdfDescriptors(makeCoreSelections(8));
  const saveRes = await exportDescriptorPdf({
    keyPrefix: 'core',
    descriptors,
    action: 'save',
    fileName: 'AUREM_CORE_WHITE.pdf',
    nativeBridgeOverride: fakeNative,
    fallbackRendererOverride: async () => { calls.fallback++; return new Blob(['bad']); }
  });
  assert.equal(calls.build, 1);
  assert.equal(calls.exec, 0);
  assert.equal(calls.fallback, 0);
  assert.equal(saveRes.diagnostics.engine, 'native-vector-skia');

  const shareRes = await exportDescriptorPdf({
    keyPrefix: 'core',
    descriptors,
    action: 'share',
    fileName: 'AUREM_CORE_WHITE.pdf',
    targetPackage: 'whatsapp',
    nativeBridgeOverride: fakeNative
  });
  assert.equal(calls.build, 1);
  assert.equal(calls.exec, 1);
  assert.equal(shareRes.cached, true);

  const printRes = await exportDescriptorPdf({
    keyPrefix: 'core',
    descriptors,
    action: 'print',
    jobTitle: 'AUREM CORE',
    nativeBridgeOverride: fakeNative
  });
  assert.equal(calls.build, 1);
  assert.equal(calls.exec, 2);
  assert.equal(printRes.cached, true);
});

test('exportDescriptorPdf gracefully falls back to WebView and caches fallback PDF across actions', async () => {
  clearPreparedExportCache();
  globalThis.window = globalThis.window || {};
  const nativeDisk = new Map();
  let renderCalls = 0;

  const fakeNative = {
    hasPreparedExport: (k) => nativeDisk.has(k),
    buildAndExecuteVectorPdf(payloadJson, action, name, pkg, cbId) {
      queueMicrotask(() => {
        globalThis.window.onAuremTurboExportResult(cbId, false, 'Simulated SVG fallback', {});
      });
    },
    uploadAndExecutePreparedExport(k, b64, action, name, pkg, cbId) {
      nativeDisk.set(k, b64);
      queueMicrotask(() => {
        globalThis.window.onAuremTurboExportResult(cbId, true, name, { engine: 'disk-uploaded', bytes: b64.length });
      });
    },
    executePreparedExport(k, action, name, pkg, cbId) {
      queueMicrotask(() => {
        globalThis.window.onAuremTurboExportResult(cbId, true, name, { engine: 'disk-cache-hit', cacheHit: true, bytes: nativeDisk.get(k)?.length || 0 });
      });
    }
  };

  const { descriptors } = coreBoardPdfDescriptors(makeCoreSelections(4));
  const fallbackRendererOverride = async () => {
    renderCalls++;
    return new Blob([Uint8Array.from([37, 80, 68, 70, 45, 49, 46, 52, 10, 37, 37, 69, 79, 70])], { type: 'application/pdf' });
  };

  const r1 = await exportDescriptorPdf({
    keyPrefix: 'core',
    descriptors,
    action: 'save',
    fileName: 'TEST.pdf',
    nativeBridgeOverride: fakeNative,
    fallbackRendererOverride
  });
  assert.equal(renderCalls, 1);
  assert.equal(r1.diagnostics.engine, 'disk-uploaded');

  const r2 = await exportDescriptorPdf({
    keyPrefix: 'core',
    descriptors,
    action: 'print',
    jobTitle: 'TEST',
    nativeBridgeOverride: fakeNative,
    fallbackRendererOverride
  });
  assert.equal(renderCalls, 1);
  assert.equal(r2.cached, true);
});

test('exportImageSheetWithTurbo dispatches native image sheet builder once then hits disk cache', async () => {
  clearPreparedExportCache();
  globalThis.window = globalThis.window || {};
  const disk = new Set();
  let imgCalls = 0;
  let execCalls = 0;

  const fakeNative = {
    hasPreparedExport: (k) => disk.has(k),
    buildAndExecuteImageSheetPdf(k, dataUrl, orientation, boardSize, copies, action, title, pkg, cbId) {
      imgCalls++;
      disk.add(k);
      queueMicrotask(() => {
        globalThis.window.onAuremTurboExportResult(cbId, true, title, { engine: 'native-image-sheet', bytes: 12000, copies });
      });
    },
    executePreparedExport(k, action, title, pkg, cbId) {
      execCalls++;
      queueMicrotask(() => {
        globalThis.window.onAuremTurboExportResult(cbId, true, title, { engine: 'disk-cache-hit', cacheHit: true, bytes: 12000 });
      });
    }
  };

  const first = await exportImageSheetWithTurbo({
    keyPrefix: 'studio',
    imageDataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/',
    orientation: 'landscape',
    boardSize: '1/4',
    copies: 80,
    action: 'save',
    fileName: 'STUDIO.pdf',
    nativeBridgeOverride: fakeNative
  });
  assert.equal(imgCalls, 1);
  assert.equal(first.diagnostics.engine, 'native-image-sheet');

  const second = await exportImageSheetWithTurbo({
    keyPrefix: 'studio',
    imageDataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/',
    orientation: 'landscape',
    boardSize: '1/4',
    copies: 80,
    action: 'print',
    jobTitle: 'STUDIO',
    nativeBridgeOverride: fakeNative
  });
  assert.equal(imgCalls, 1);
  assert.equal(execCalls, 1);
  assert.equal(second.cached, true);
});

test('jpegPdf builds structurally valid multi-page A4 PDF with deduplicated Image XObjects across 20 pages', async () => {
  // Minimal valid SOF0 JPEG header bytes carrying 200x140 geometry
  const fakeJpeg = new Uint8Array([
    0xFF, 0xD8, 0xFF, 0xC0, 0x00, 0x11, 0x08, 0x00, 0x8C, 0x00, 0xC8,
    0x03, 0x01, 0x11, 0x00, 0xFF, 0xD9
  ]);
  const pages = Array.from({ length: 20 }, (_, i) => ({
    wPt: i % 2 === 0 ? 595.28 : 841.89,
    hPt: i % 2 === 0 ? 841.89 : 595.28,
    wPx: 200,
    hPx: 140,
    jpeg: fakeJpeg
  }));
  const t0 = performance.now();
  const blob = jpegPdf(pages);
  const ms = performance.now() - t0;
  const text = Buffer.from(await blob.arrayBuffer()).toString('latin1');

  assert.ok(text.startsWith('%PDF-1.4\n'), 'Missing PDF header');
  assert.ok(text.includes('/Count 20'), 'Expected exact 20 page count');
  assert.ok(text.includes('/MediaBox [0 0 595.280 841.890]'), 'Expected A4 Portrait MediaBox');
  assert.ok(text.includes('/MediaBox [0 0 841.890 595.280]'), 'Expected A4 Landscape MediaBox');
  const xobjectCount = (text.match(/\/Subtype \/Image/g) || []).length;
  assert.equal(xobjectCount, 1, 'Identical JPEG buffer across 20 pages should emit only 1 Image XObject');
  assert.ok(text.trimEnd().endsWith('%%EOF'), 'Missing EOF trailer');
  assert.ok(ms < 500, `Expected jpegPdf assembly under 500ms, took ${ms.toFixed(1)}ms`);
});
