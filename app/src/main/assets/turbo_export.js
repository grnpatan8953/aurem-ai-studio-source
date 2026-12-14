/* AUREM Universal Turbo Export Engine (WebView + Native Bridge + Desktop Fallback) */
import { contentDigest, renderBoardPagesPdf } from './preview.js';

const PREPARED_PDF_CACHE = new Map();
const MAX_PREPARED_PDF_CACHE = 8;
const UPLOAD_CHUNK_BYTES = 192 * 1024; // Multiple of 3 bytes for clean chunked base64 transfer
const SINGLE_SHOT_LIMIT_BYTES = 512 * 1024;

const UNSUPPORTED_SVG_RE = /<(?:radialGradient|pattern|filter|mask|clipPath|foreignObject|style)\b/i;
const ALLOWED_SVG_TAG_RE = /^\/?(?:svg|g|defs|lineargradient|stop|rect|circle|line|ellipse|polygon|path|image|text|tspan)$/i;

const exportHistory = [];
let lastDiagnostics = null;
let turboSeq = 0;
let activeTurboExports = 0;

export function isTurboExportBusy() {
  return activeTurboExports > 0;
}

const pendingNativeCallbacks = new Map();

function ensureNativeCallbackRouter() {
  if (typeof window === 'undefined') return;
  if (typeof window.onAuremTurboExportResult === 'function' && window.onAuremTurboExportResult.__auremTurboRouter) {
    return;
  }
  const handler = (callbackId, ok, message, metrics) => {
    const entry = pendingNativeCallbacks.get(String(callbackId || ''));
    if (!entry) return;
    pendingNativeCallbacks.delete(String(callbackId || ''));
    clearTimeout(entry.timer);
    entry.resolve({
      ok: !!ok,
      message: String(message || ''),
      metrics: metrics && typeof metrics === 'object' ? metrics : {}
    });
  };
  handler.__auremTurboRouter = true;
  window.onAuremTurboExportResult = handler;
}

function awaitNativeTurboCallback(callbackId, timeoutMs = 45000) {
  ensureNativeCallbackRouter();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingNativeCallbacks.delete(callbackId);
      reject(new Error('Native PDF export timed out'));
    }, timeoutMs);
    pendingNativeCallbacks.set(callbackId, { resolve, reject, timer });
  });
}

function recordDiagnostics(diag) {
  lastDiagnostics = { ...diag, timestamp: Date.now() };
  exportHistory.push(lastDiagnostics);
  if (exportHistory.length > 25) exportHistory.shift();
  if (typeof window !== 'undefined') {
    window.AUREMExportDiagnostics = {
      last: lastDiagnostics,
      history: exportHistory.slice()
    };
  }
  return lastDiagnostics;
}

export function getLastExportDiagnostics() {
  return lastDiagnostics ? { ...lastDiagnostics } : null;
}

export function getExportDiagnosticsHistory() {
  return exportHistory.slice();
}

export function clearPreparedExportCache() {
  PREPARED_PDF_CACHE.clear();
}

function getCachedPreparedPdf(exportKey, rawSig) {
  if (!PREPARED_PDF_CACHE.has(exportKey)) return null;
  const entry = PREPARED_PDF_CACHE.get(exportKey);
  if (entry.rawSig !== undefined && rawSig !== undefined && entry.rawSig !== rawSig) {
    return null;
  }
  PREPARED_PDF_CACHE.delete(exportKey);
  PREPARED_PDF_CACHE.set(exportKey, entry);
  return entry;
}

function setCachedPreparedPdf(exportKey, blob, metrics, rawSig) {
  if (!blob) return;
  if (PREPARED_PDF_CACHE.has(exportKey)) PREPARED_PDF_CACHE.delete(exportKey);
  const entry = {
    exportKey,
    blob,
    metrics: metrics || {},
    rawSig: rawSig && rawSig.length <= 65536 ? rawSig : undefined
  };
  PREPARED_PDF_CACHE.set(exportKey, entry);
  while (PREPARED_PDF_CACHE.size > MAX_PREPARED_PDF_CACHE) {
    const oldest = PREPARED_PDF_CACHE.keys().next().value;
    PREPARED_PDF_CACHE.delete(oldest);
  }
}

export function isVectorSvgEligible(svg) {
  if (typeof svg !== 'string' || !svg.length) return false;
  if (UNSUPPORTED_SVG_RE.test(svg)) return false;

  const tagMatches = svg.matchAll(/<([\/A-Za-z][A-Za-z0-9:-]*)/g);
  for (const m of tagMatches) {
    const tag = m[1];
    if (!ALLOWED_SVG_TAG_RE.test(tag)) {
      return false;
    }
  }
  return true;
}

export function isVectorDescriptorEligible(descriptors) {
  if (!Array.isArray(descriptors) || !descriptors.length) return false;
  const checked = new Map();
  for (const page of descriptors) {
    if (!page || !(Number(page.pwmm) > 0) || !(Number(page.phmm) > 0)) return false;
    const boards = Array.isArray(page.boards) ? page.boards : [];
    for (const brd of boards) {
      if (!brd || typeof brd.svg !== 'string') return false;
      let ok = checked.get(brd.svg);
      if (ok === undefined) {
        ok = isVectorSvgEligible(brd.svg);
        checked.set(brd.svg, ok);
      }
      if (!ok) return false;
    }
  }
  return true;
}

export function computeExportKey(prefix, descriptors) {
  const safePrefix = String(prefix || 'pdf').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 18) || 'pdf';
  const tplMap = new Map();
  const sigParts = [`v3:${safePrefix}:${descriptors.length}`];
  for (const page of descriptors) {
    const pw = Math.round(Number(page.pwmm) * 100) / 100;
    const ph = Math.round(Number(page.phmm) * 100) / 100;
    const boardSig = [];
    for (const brd of page.boards || []) {
      let idx = tplMap.get(brd.svg);
      if (idx === undefined) {
        idx = tplMap.size;
        tplMap.set(brd.svg, idx);
        sigParts.push(`T${idx}:${contentDigest(brd.svg)}`);
      }
      const x = Math.round(Number(brd.x) * 100) / 100;
      const y = Math.round(Number(brd.y) * 100) / 100;
      const w = Math.round(Number(brd.w) * 100) / 100;
      const h = Math.round(Number(brd.h) * 100) / 100;
      boardSig.push(`${x},${y},${w},${h}@${idx}`);
    }
    sigParts.push(`P:${pw}x${ph}:${boardSig.join('|')}`);
  }
  const rawSig = sigParts.join(';');
  const digest = contentDigest(rawSig).replace(/[^a-zA-Z0-9_-]/g, '_');
  const exportKey = `tx_${safePrefix}_${digest}`.slice(0, 90);
  return { exportKey, rawSig };
}

export function compileVectorPayload(exportKey, descriptors) {
  const tplIndex = new Map();
  const templates = [];
  const pages = descriptors.map(page => ({
    pwmm: Number(page.pwmm),
    phmm: Number(page.phmm),
    boards: (page.boards || []).map(brd => {
      let t = tplIndex.get(brd.svg);
      if (t === undefined) {
        t = templates.length;
        tplIndex.set(brd.svg, t);
        templates.push(brd.svg);
      }
      return {
        x: Number(brd.x),
        y: Number(brd.y),
        w: Number(brd.w),
        h: Number(brd.h),
        t
      };
    })
  }));
  return { exportKey, templates, pages };
}

function uint8ToBase64(bytes) {
  const chunk = 0x8000;
  let bin = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(i + chunk, bytes.length)));
  }
  return btoa(bin);
}

export async function blobToBase64Fast(blob) {
  if (typeof FileReader !== 'undefined' && blob && blob.size <= SINGLE_SHOT_LIMIT_BYTES) {
    try {
      return await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '');
        reader.onerror = () => reject(reader.error || new Error('Base64 encode failed'));
        reader.readAsDataURL(blob);
      });
    } catch (_) {}
  }
  const buf = await blob.arrayBuffer();
  return uint8ToBase64(new Uint8Array(buf));
}

function triggerBrowserDownload(blob, fileName) {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

async function uploadAndExecuteBlobNative(native, exportKey, blob, action, fileNameOrTitle, targetPackage) {
  const cbId = `tx_${Date.now()}_${++turboSeq}`;
  if (native.uploadAndExecutePreparedExport && blob.size <= SINGLE_SHOT_LIMIT_BYTES) {
    const b64 = await blobToBase64Fast(blob);
    const waitPromise = awaitNativeTurboCallback(cbId);
    native.uploadAndExecutePreparedExport(exportKey, b64, action, fileNameOrTitle, targetPackage || '', cbId);
    const res = await waitPromise;
    if (!res.ok) throw new Error(res.message || 'Native PDF export failed');
    return res;
  }

  if (native.beginPreparedExportUpload && native.appendPreparedExportChunk &&
      native.finishPreparedExportUpload && native.executePreparedExport) {
    if (!native.beginPreparedExportUpload(exportKey)) {
      throw new Error('Could not initialize PDF upload staging');
    }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    for (let offset = 0; offset < bytes.length; offset += UPLOAD_CHUNK_BYTES) {
      const slice = bytes.subarray(offset, Math.min(bytes.length, offset + UPLOAD_CHUNK_BYTES));
      const ok = native.appendPreparedExportChunk(exportKey, uint8ToBase64(slice));
      if (!ok) throw new Error('Chunked PDF upload failed');
    }
    if (!native.finishPreparedExportUpload(exportKey)) {
      throw new Error('Could not finalize staged PDF upload');
    }
    const waitPromise = awaitNativeTurboCallback(cbId);
    native.executePreparedExport(exportKey, action, fileNameOrTitle, targetPackage || '', cbId);
    const res = await waitPromise;
    if (!res.ok) throw new Error(res.message || 'Native PDF export failed');
    return res;
  }

  // Legacy bridge fallback if needed
  const b64 = await blobToBase64Fast(blob);
  if (action === 'print' && native.printPdf) {
    native.printPdf(b64, fileNameOrTitle);
  } else if (action === 'share' && native.sharePdf) {
    native.sharePdf(b64, fileNameOrTitle, targetPackage || 'whatsapp');
  } else if (native.saveFile) {
    native.saveFile(b64, fileNameOrTitle, 'application/pdf');
  }
  return { ok: true, message: fileNameOrTitle, metrics: { engine: 'legacy-bridge' } };
}

export async function exportDescriptorPdf({
  keyPrefix = 'pdf',
  descriptors,
  planningMs = 0,
  onProgress = () => {},
  action = 'save',
  fileName = 'AUREM_EXPORT.pdf',
  jobTitle = 'AUREM Print Job',
  targetPackage = 'whatsapp',
  forceWebViewFallback = false,
  nativeBridgeOverride = undefined,
  fallbackRendererOverride = undefined
}) {
  const started = performance.now();
  if (!Array.isArray(descriptors) || !descriptors.length) {
    throw new Error('Nothing to export.');
  }
  if (descriptors.length > 150) {
    throw new Error('Maximum 150 A4 pages per PDF');
  }

  const native = nativeBridgeOverride !== undefined
    ? nativeBridgeOverride
    : (typeof window !== 'undefined' ? window.AUREMNative : null);
  const fileNameOrTitle = action === 'print' ? jobTitle : fileName;
  const { exportKey, rawSig } = computeExportKey(keyPrefix, descriptors);
  activeTurboExports++;
  try {

  // 1. Native Disk Cache Hit (instant cross-action reuse across Save / Share / Print)
  if (native?.hasPreparedExport && native?.executePreparedExport && native.hasPreparedExport(exportKey)) {
    const cbId = `tx_${Date.now()}_${++turboSeq}`;
    const waitPromise = awaitNativeTurboCallback(cbId);
    native.executePreparedExport(exportKey, action, fileNameOrTitle, targetPackage || '', cbId);
    const res = await waitPromise;
    if (!res.ok) throw new Error(res.message || 'Cached PDF execution failed');
    const totalMs = performance.now() - started;
    const diag = recordDiagnostics({
      module: keyPrefix,
      action,
      exportKey,
      engine: res.metrics?.engine || 'disk-cache-hit',
      cacheHit: true,
      pages: descriptors.length,
      planningMs,
      totalMs,
      bytes: res.metrics?.bytes || 0,
      nativeMetrics: res.metrics || {}
    });
    onProgress(descriptors.length, descriptors.length, { stage: 'complete', cached: true, ...diag });
    return { exportKey, cached: true, diagnostics: diag };
  }

  // 2. Native Vector Engine Fast Path (CORE, Round, Notebook, non-Gujarati/non-photo NON-CORE)
  const vectorEligible = !forceWebViewFallback && isVectorDescriptorEligible(descriptors);
  if (vectorEligible && native?.buildAndExecuteVectorPdf) {
    try {
      const packStart = performance.now();
      const payload = compileVectorPayload(exportKey, descriptors);
      const payloadJson = JSON.stringify(payload);
      const packMs = performance.now() - packStart;

      const cbId = `tx_${Date.now()}_${++turboSeq}`;
      const waitPromise = awaitNativeTurboCallback(cbId);
      native.buildAndExecuteVectorPdf(payloadJson, action, fileNameOrTitle, targetPackage || '', cbId);
      const res = await waitPromise;
      if (res.ok) {
        const totalMs = performance.now() - started;
        const diag = recordDiagnostics({
          module: keyPrefix,
          action,
          exportKey,
          engine: res.metrics?.engine || 'native-vector',
          cacheHit: !!res.metrics?.cacheHit,
          pages: descriptors.length,
          templates: payload.templates.length,
          planningMs,
          packMs,
          totalMs,
          bytes: res.metrics?.bytes || 0,
          nativeMetrics: res.metrics || {}
        });
        onProgress(descriptors.length, descriptors.length, { stage: 'complete', ...diag });
        return { exportKey, cached: !!res.metrics?.cacheHit, diagnostics: diag };
      }
      console.warn('AUREM Turbo Vector fallback triggered:', res.message);
    } catch (err) {
      console.warn('AUREM Turbo Vector fallback after error:', err?.message || err);
    }
  }

  // 3. Optimized WebView / Browser Pipeline + Prepared Cache Reuse
  let cachedEntry = getCachedPreparedPdf(exportKey, rawSig);
  let renderMetrics = cachedEntry?.metrics || {};
  let cacheHit = !!cachedEntry;

  if (!cachedEntry) {
    const renderer = fallbackRendererOverride || renderBoardPagesPdf;
    const blob = await renderer(descriptors, (cur, total, m) => {
      if (m) renderMetrics = m;
      onProgress(cur, total, m);
    }, planningMs);
    setCachedPreparedPdf(exportKey, blob, renderMetrics, rawSig);
    cachedEntry = { exportKey, blob, metrics: renderMetrics };
  } else {
    onProgress(descriptors.length, descriptors.length, {
      stage: 'complete',
      cached: true,
      bytes: cachedEntry.blob.size,
      totalMs: performance.now() - started
    });
  }

  if (native && (native.uploadAndExecutePreparedExport || native.beginPreparedExportUpload || native.saveFile || native.sharePdf || native.printPdf)) {
    const res = await uploadAndExecuteBlobNative(native, exportKey, cachedEntry.blob, action, fileNameOrTitle, targetPackage);
    const totalMs = performance.now() - started;
    const diag = recordDiagnostics({
      module: keyPrefix,
      action,
      exportKey,
      engine: res.metrics?.engine || 'webview-fallback-cached',
      cacheHit,
      pages: descriptors.length,
      planningMs,
      renderMetrics,
      totalMs,
      bytes: cachedEntry.blob.size,
      nativeMetrics: res.metrics || {}
    });
    return { exportKey, blob: cachedEntry.blob, cached: cacheHit, diagnostics: diag };
  }

  // Pure Browser / Desktop environment
  if (action === 'save' || action === 'share') {
    triggerBrowserDownload(cachedEntry.blob, fileName);
  }
  const totalMs = performance.now() - started;
  const diag = recordDiagnostics({
    module: keyPrefix,
    action,
    exportKey,
    engine: 'browser-pdf',
    cacheHit,
    pages: descriptors.length,
    planningMs,
    renderMetrics,
    totalMs,
    bytes: cachedEntry.blob.size
  });
  return { exportKey, blob: cachedEntry.blob, cached: cacheHit, diagnostics: diag };
  } finally {
    activeTurboExports = Math.max(0, activeTurboExports - 1);
    if (typeof window !== 'undefined') window.auremMaybePresentUpdateModal?.();
  }
}

export async function exportImageSheetWithTurbo({
  keyPrefix = 'studio',
  imageDataUrl,
  orientation = 'landscape',
  boardSize = '1/1',
  copies = 1,
  action = 'save',
  fileName = 'AUREM_AI_BOARD.pdf',
  jobTitle = 'AUREM AI Board',
  targetPackage = 'whatsapp',
  browserFallbackBuilder,
  nativeBridgeOverride = undefined
}) {
  const started = performance.now();
  if (!imageDataUrl) throw new Error('Select an artwork first.');
  const native = nativeBridgeOverride !== undefined
    ? nativeBridgeOverride
    : (typeof window !== 'undefined' ? window.AUREMNative : null);

  const safePrefix = String(keyPrefix || 'studio').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 18) || 'studio';
  const rawSig = `img2:${safePrefix}:${contentDigest(imageDataUrl)}:${orientation}:${boardSize}:${copies}`;
  const digest = contentDigest(rawSig).replace(/[^a-zA-Z0-9_-]/g, '_');
  const exportKey = `tx_${safePrefix}_${digest}`.slice(0, 90);
  const fileNameOrTitle = action === 'print' ? jobTitle : fileName;
  activeTurboExports++;
  try {

  if (native?.hasPreparedExport && native?.executePreparedExport && native.hasPreparedExport(exportKey)) {
    const cbId = `tx_${Date.now()}_${++turboSeq}`;
    const waitPromise = awaitNativeTurboCallback(cbId);
    native.executePreparedExport(exportKey, action, fileNameOrTitle, targetPackage || '', cbId);
    const res = await waitPromise;
    if (!res.ok) throw new Error(res.message || 'Cached image-sheet PDF failed');
    const diag = recordDiagnostics({
      module: keyPrefix,
      action,
      exportKey,
      engine: res.metrics?.engine || 'native-image-cache-hit',
      cacheHit: true,
      totalMs: performance.now() - started,
      bytes: res.metrics?.bytes || 0,
      nativeMetrics: res.metrics || {}
    });
    return { exportKey, cached: true, diagnostics: diag };
  }

  if (native?.buildAndExecuteImageSheetPdf) {
    try {
      const cbId = `tx_${Date.now()}_${++turboSeq}`;
      const waitPromise = awaitNativeTurboCallback(cbId);
      native.buildAndExecuteImageSheetPdf(
        exportKey,
        imageDataUrl,
        orientation,
        boardSize,
        Number(copies) || 1,
        action,
        fileNameOrTitle,
        targetPackage || '',
        cbId
      );
      const res = await waitPromise;
      if (res.ok) {
        const diag = recordDiagnostics({
          module: keyPrefix,
          action,
          exportKey,
          engine: res.metrics?.engine || 'native-image-sheet',
          cacheHit: !!res.metrics?.cacheHit,
          totalMs: performance.now() - started,
          bytes: res.metrics?.bytes || 0,
          nativeMetrics: res.metrics || {}
        });
        return { exportKey, cached: !!res.metrics?.cacheHit, diagnostics: diag };
      }
    } catch (err) {
      console.warn('Native image sheet fallback:', err?.message || err);
    }
  }

  if (typeof browserFallbackBuilder !== 'function') {
    throw new Error('No PDF sheet builder available');
  }

  let cachedEntry = getCachedPreparedPdf(exportKey, rawSig);
  const cacheHit = !!cachedEntry;
  if (!cachedEntry) {
    const blob = await browserFallbackBuilder();
    setCachedPreparedPdf(exportKey, blob, {}, rawSig);
    cachedEntry = { exportKey, blob, metrics: {} };
  }

  if (native && (native.uploadAndExecutePreparedExport || native.beginPreparedExportUpload || native.saveFile || native.sharePdf || native.printPdf)) {
    const res = await uploadAndExecuteBlobNative(native, exportKey, cachedEntry.blob, action, fileNameOrTitle, targetPackage);
    const diag = recordDiagnostics({
      module: keyPrefix,
      action,
      exportKey,
      engine: res.metrics?.engine || 'studio-fallback-cached',
      cacheHit,
      totalMs: performance.now() - started,
      bytes: cachedEntry.blob.size,
      nativeMetrics: res.metrics || {}
    });
    return { exportKey, blob: cachedEntry.blob, cached: cacheHit, diagnostics: diag };
  }

  if (action === 'save' || action === 'share') {
    triggerBrowserDownload(cachedEntry.blob, fileName);
  } else if (action === 'print' && typeof window !== 'undefined' && typeof URL !== 'undefined') {
    const url = URL.createObjectURL(cachedEntry.blob);
    window.open(url, '_blank');
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  const diag = recordDiagnostics({
    module: keyPrefix,
    action,
    exportKey,
    engine: 'studio-browser-pdf',
    cacheHit,
    totalMs: performance.now() - started,
    bytes: cachedEntry.blob.size
  });
  return { exportKey, blob: cachedEntry.blob, cached: cacheHit, diagnostics: diag };
  } finally {
    activeTurboExports = Math.max(0, activeTurboExports - 1);
    if (typeof window !== 'undefined') window.auremMaybePresentUpdateModal?.();
  }
}

if (typeof window !== 'undefined') {
  window.AUREMExportPipeline = {
    exportDescriptorPdf,
    exportImageSheetWithTurbo,
    isVectorSvgEligible,
    isVectorDescriptorEligible,
    clearPreparedExportCache,
    getLastExportDiagnostics,
    getExportDiagnosticsHistory
  };
}
