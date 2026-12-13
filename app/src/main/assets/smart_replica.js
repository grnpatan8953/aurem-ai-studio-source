/* AUREM Smart Replica 2.0
   1. Streamlined flow: Take Photo / Choose Image -> Create Replica -> Preview -> Save or Print.
   2. Automatic 4-corner poster quad detection & projective deskew (NO manual corner dragging).
   3. Free local enhancement (illumination balance, safe contrast stretch, gentle sharpen, low-res warning).
   4. On-device ML Kit OCR editable text overlays (non-destructive master + clean patch where bgCleanable).
   5. Touch-friendly drag & resize (`touch-action: none`), undo/reset, Portrait/Landscape synced to A4,
      sizes 1/1 (default) down to 1/20, and My Saved Designs persistence in `auremSmartReplicas`. */

import { renderBoardPagesPdf, computePageBoardPlacements, sheetDimensionsMm } from './preview.js';
import { exportDescriptorPdf } from './turbo_export.js';
import { attachAutoUppercase } from './app.js';

const R$ = id => document.getElementById(id);
const rEsc = s => String(s ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]));

const DB_KEY = 'auremSmartReplicas';

export const REPLICA_BOARD_GRID_SIZES = {
  '1/1': [1, 1],
  '1/2': [1, 2],
  '1/3': [1, 3],
  '1/4': [2, 2],
  '1/8': [2, 4],
  '1/9': [3, 3],
  '1/20': [4, 5]
};

function getDb() {
  return new Promise((yes, no) => {
    const r = indexedDB.open('AUREM_Offline_Data', 1);
    r.onupgradeneeded = () => {
      if (!r.result.objectStoreNames.contains('data')) r.result.createObjectStore('data');
    };
    r.onsuccess = () => yes(r.result);
    r.onerror = () => no(r.error);
  });
}

async function loadReplicas() {
  let db = null;
  try {
    db = await getDb();
    return await new Promise((yes, no) => {
      const tx = db.transaction('data', 'readonly');
      const r = tx.objectStore('data').get(DB_KEY);
      r.onsuccess = () => yes(Array.isArray(r.result) ? r.result : []);
      r.onerror = () => no(r.error);
    });
  } catch (_) {
    return [];
  } finally {
    db?.close();
  }
}

async function saveReplicas(list) {
  let db = null;
  try {
    db = await getDb();
    await new Promise((yes, no) => {
      const tx = db.transaction('data', 'readwrite');
      tx.objectStore('data').put(list, DB_KEY);
      tx.oncomplete = yes;
      tx.onerror = () => no(tx.error);
    });
  } finally {
    db?.close();
  }
}

// --- Pure JS Safe Image Processing & Quad Detection (browser fallback + unit testable) ---
export function enhancePixelsSafe(rgba, w, h) {
  const len = w * h * 4;
  const out = new Uint8ClampedArray(rgba);
  let sumR = 0, sumG = 0, sumB = 0, count = 0;
  const hist = new Int32Array(256);
  const step = Math.max(1, Math.floor((w * h) / 30000));
  for (let p = 0; p < w * h; p += step) {
    const i = p * 4;
    const r = out[i], g = out[i + 1], b = out[i + 2];
    sumR += r; sumG += g; sumB += b;
    const lum = Math.min(255, Math.max(0, (r * 77 + g * 150 + b * 29) >> 8));
    hist[lum]++;
    count++;
  }
  const avgR = Math.max(1, sumR / Math.max(1, count));
  const avgG = Math.max(1, sumG / Math.max(1, count));
  const avgB = Math.max(1, sumB / Math.max(1, count));
  const avgGray = (avgR + avgG + avgB) / 3;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const gainR = clamp(avgGray / avgR, 0.86, 1.16);
  const gainG = clamp(avgGray / avgG, 0.86, 1.16);
  const gainB = clamp(avgGray / avgB, 0.86, 1.16);

  const lowTarget = Math.floor(count * 0.015);
  const highTarget = Math.floor(count * 0.985);
  let acc = 0, lowLum = 0, highLum = 255;
  for (let l = 0; l < 256; l++) {
    acc += hist[l];
    if (acc >= lowTarget && lowLum === 0) lowLum = l;
    if (acc >= highTarget) { highLum = l; break; }
  }
  const span = Math.max(64, highLum - lowLum);
  const stretch = clamp(255 / span, 1.0, 1.42);
  const lift = lowLum * 0.65;

  for (let i = 0; i < len; i += 4) {
    out[i] = clamp(Math.round((out[i] * gainR - lift) * stretch), 0, 255);
    out[i + 1] = clamp(Math.round((out[i + 1] * gainG - lift) * stretch), 0, 255);
    out[i + 2] = clamp(Math.round((out[i + 2] * gainB - lift) * stretch), 0, 255);
  }
  return out;
}

function srAngleDeg(a, b, c) {
  const abx = a.x - b.x, aby = a.y - b.y;
  const cbx = c.x - b.x, cby = c.y - b.y;
  const dot = abx * cbx + aby * cby;
  const cross = abx * cby - aby * cbx;
  return Math.abs(Math.atan2(cross, dot)) * (180 / Math.PI);
}

function srEdgeGradientSupport(grad, gw, gh, x0, y0, x1, y1) {
  const steps = 12;
  let supported = 0;
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const cx = Math.round(x0 + (x1 - x0) * t);
    const cy = Math.round(y0 + (y1 - y0) * t);
    let maxLocal = 0;
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const sx = Math.max(1, Math.min(gw - 2, cx + dx));
        const sy = Math.max(1, Math.min(gh - 2, cy + dy));
        if (grad[sy * gw + sx] > maxLocal) maxLocal = grad[sy * gw + sx];
      }
    }
    if (maxLocal >= 18) supported++;
  }
  return supported / (steps - 1);
}

export function detectPosterQuadFromPixels(rgba, w, h) {
  const fallback = (warning, confidence = 0) => ({
    tl: { x: 0, y: 0 }, tr: { x: w, y: 0 }, br: { x: w, y: h }, bl: { x: 0, y: h },
    cropApplied: false,
    confidence,
    warning
  });
  if (w < 24 || h < 24 || !rgba || rgba.length < w * h * 4) {
    return fallback('Image resolution is too small for automatic border crop; kept full photo.');
  }

  const borderBand = Math.max(3, Math.floor(Math.min(w, h) / 14));
  const borderR = [], borderG = [], borderB = [];
  const lum = new Int32Array(w * h);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const r = rgba[idx], g = rgba[idx + 1], b = rgba[idx + 2];
      lum[y * w + x] = Math.floor((r * 3 + g * 6 + b) / 10);
      if (x < borderBand || x >= w - borderBand || y < borderBand || y >= h - borderBand) {
        borderR.push(r); borderG.push(g); borderB.push(b);
      }
    }
  }
  borderR.sort((a, b) => a - b);
  borderG.sort((a, b) => a - b);
  borderB.sort((a, b) => a - b);
  const mid = borderR.length >> 1;
  const bgR = borderR[mid] || 0, bgG = borderG[mid] || 0, bgB = borderB[mid] || 0;

  const borderDists = new Float64Array(borderR.length);
  for (let i = 0; i < borderR.length; i++) {
    borderDists[i] = Math.hypot(borderR[i] - bgR, borderG[i] - bgG, borderB[i] - bgB);
  }
  borderDists.sort();
  const surroundMad = borderDists[borderDists.length >> 1] || 0;

  const grad = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const gx =
        -lum[(y - 1) * w + (x - 1)] + lum[(y - 1) * w + (x + 1)] -
        2 * lum[y * w + (x - 1)] + 2 * lum[y * w + (x + 1)] -
        lum[(y + 1) * w + (x - 1)] + lum[(y + 1) * w + (x + 1)];
      const gy =
        -lum[(y - 1) * w + (x - 1)] - 2 * lum[(y - 1) * w + x] - lum[(y - 1) * w + (x + 1)] +
        lum[(y + 1) * w + (x - 1)] + 2 * lum[(y + 1) * w + x] + lum[(y + 1) * w + (x + 1)];
      grad[y * w + x] = Math.hypot(gx, gy) / 4;
    }
  }

  const distThreshold = Math.max(34, Math.min(68, surroundMad * 2.1 + 26));
  const fgMask = new Uint8Array(w * h);
  let fgCount = 0;
  for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      const i = (y * w + x) * 4;
      const dist = Math.hypot(rgba[i] - bgR, rgba[i + 1] - bgG, rgba[i + 2] - bgB);
      if (dist > distThreshold || grad[y * w + x] > 28) {
        fgMask[y * w + x] = 1;
        fgCount++;
      }
    }
  }

  const totalArea = w * h;
  const maskRatio = fgCount / totalArea;
  if (maskRatio < 0.08) {
    return fallback('Board boundaries were unclear (low border contrast); kept full photo safely.');
  }
  if (maskRatio > 0.91 && surroundMad > 28) {
    return fallback('Poster fills most of the frame without clear removable margins; kept full photo.', 0.72);
  }

  const clean = new Uint8Array(w * h);
  for (let y = 3; y < h - 3; y++) {
    for (let x = 3; x < w - 3; x++) {
      let neighbors = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (fgMask[(y + dy) * w + (x + dx)]) neighbors++;
        }
      }
      if ((fgMask[y * w + x] && neighbors >= 4) || neighbors >= 6) clean[y * w + x] = 1;
    }
  }

  const visited = new Uint8Array(w * h);
  const queueX = new Int32Array(w * h);
  const queueY = new Int32Array(w * h);
  const centerX = w * 0.5, centerY = h * 0.5;
  let bestScore = -1;
  let bestComp = null;

  for (let y = 3; y < h - 3; y++) {
    for (let x = 3; x < w - 3; x++) {
      const startIdx = y * w + x;
      if (!clean[startIdx] || visited[startIdx]) continue;
      let head = 0, tail = 0, sumX = 0, sumY = 0;
      visited[startIdx] = 1;
      queueX[tail] = x; queueY[tail] = y; tail++;
      while (head < tail) {
        const cx = queueX[head], cy = queueY[head]; head++;
        sumX += cx; sumY += cy;
        const nbs = [[cx - 1, cy], [cx + 1, cy], [cx, cy - 1], [cx, cy + 1]];
        for (let k = 0; k < 4; k++) {
          const nx = nbs[k][0], ny = nbs[k][1];
          if (nx >= 2 && nx < w - 2 && ny >= 2 && ny < h - 2) {
            const nIdx = ny * w + nx;
            if (clean[nIdx] && !visited[nIdx]) {
              visited[nIdx] = 1;
              queueX[tail] = nx; queueY[tail] = ny; tail++;
            }
          }
        }
      }
      const meanX = sumX / tail, meanY = sumY / tail;
      const distFromCenter = Math.hypot(meanX - centerX, meanY - centerY) / Math.max(w, h);
      const centrality = Math.max(0.2, Math.min(1.15, 1.15 - distFromCenter));
      const score = tail * centrality;
      if (score > bestScore) {
        bestScore = score;
        bestComp = { xs: queueX.slice(0, tail), ys: queueY.slice(0, tail), size: tail };
      }
    }
  }

  if (!bestComp || bestComp.size < totalArea * 0.08) {
    return fallback('Could not isolate a distinct board region; kept full original photo safely.');
  }

  let minSum = Infinity, maxSum = -Infinity, minDiff = Infinity, maxDiff = -Infinity;
  let tl = null, tr = null, br = null, bl = null;
  for (let i = 0; i < bestComp.size; i++) {
    const x = bestComp.xs[i], y = bestComp.ys[i];
    const s = x + y, d = x - y;
    if (s < minSum) { minSum = s; tl = { x, y }; }
    if (s > maxSum) { maxSum = s; br = { x, y }; }
    if (d > maxDiff) { maxDiff = d; tr = { x, y }; }
    if (d < minDiff) { minDiff = d; bl = { x, y }; }
  }

  const area = 0.5 * Math.abs(
    (tl.x * tr.y - tr.x * tl.y) + (tr.x * br.y - br.x * tr.y) +
    (br.x * bl.y - bl.x * br.y) + (bl.x * tl.y - tl.x * bl.y)
  );
  const areaRatio = area / totalArea;
  const topW = Math.hypot(tr.x - tl.x, tr.y - tl.y);
  const botW = Math.hypot(br.x - bl.x, br.y - bl.y);
  const leftH = Math.hypot(bl.x - tl.x, bl.y - tl.y);
  const rightH = Math.hypot(br.x - tr.x, br.y - tr.y);

  if (areaRatio < 0.14 || topW < w * 0.22 || botW < w * 0.22 || leftH < h * 0.22 || rightH < h * 0.22) {
    return fallback('Detected region is too small or partial; kept full photo safely.');
  }
  const wRatio = Math.min(topW, botW) / Math.max(1, Math.max(topW, botW));
  const hRatio = Math.min(leftH, rightH) / Math.max(1, Math.max(leftH, rightH));
  const angles = [srAngleDeg(bl, tl, tr), srAngleDeg(tl, tr, br), srAngleDeg(tr, br, bl), srAngleDeg(br, bl, tl)];
  if (wRatio < 0.50 || hRatio < 0.50 || !angles.every(a => a >= 50 && a <= 130)) {
    return fallback('Board perspective corners were irregular; kept full original photo to avoid cropping content.');
  }

  const avgSkew = Math.abs(tl.y - tr.y) + Math.abs(bl.y - br.y) + Math.abs(tl.x - bl.x) + Math.abs(tr.x - br.x);
  if (areaRatio > 0.90 && avgSkew < Math.min(w, h) * 0.045) {
    return fallback('Board already fills the camera frame; kept full photo without extra cropping.', 0.88);
  }

  const edgeSupport = (
    srEdgeGradientSupport(grad, w, h, tl.x, tl.y, tr.x, tr.y) +
    srEdgeGradientSupport(grad, w, h, tr.x, tr.y, br.x, br.y) +
    srEdgeGradientSupport(grad, w, h, br.x, br.y, bl.x, bl.y) +
    srEdgeGradientSupport(grad, w, h, bl.x, bl.y, tl.x, tl.y)
  ) * 0.25;

  const fillDensity = Math.max(0, Math.min(1, bestComp.size / Math.max(1, totalArea * areaRatio)));
  const confidence = Math.max(0, Math.min(1, fillDensity * 0.55 + edgeSupport * 0.30 + Math.min(wRatio, hRatio) * 0.15));
  if (confidence < 0.55 || edgeSupport < 0.24) {
    return fallback(`Could not reliably confirm all board borders (confidence ${Math.round(confidence * 100)}%); kept full photo safely.`, confidence);
  }
  return { tl, tr, br, bl, cropApplied: true, confidence, warning: '' };
}

function warpQuadrilateralFallback(sourceCanvas, corners, outW, outH) {
  const destCanvas = document.createElement('canvas');
  destCanvas.width = outW;
  destCanvas.height = outH;
  const dCtx = destCanvas.getContext('2d');
  const { tl, tr, br, bl } = corners;

  function drawTri(s0, s1, s2, d0, d1, d2) {
    dCtx.save();
    dCtx.beginPath();
    dCtx.moveTo(d0.x, d0.y); dCtx.lineTo(d1.x, d1.y); dCtx.lineTo(d2.x, d2.y);
    dCtx.closePath();
    dCtx.clip();
    const denom = s0.x * (s1.y - s2.y) - s1.x * (s0.y - s2.y) + s2.x * (s0.y - s1.y);
    if (Math.abs(denom) < 1e-5) { dCtx.restore(); return; }
    const a = -(s0.y * (d1.x - d2.x) - s1.y * (d0.x - d2.x) + s2.y * (d0.x - d1.x)) / denom;
    const b = (s0.y * (d1.y - d2.y) - s1.y * (d0.y - d2.y) + s2.y * (d0.y - d1.y)) / denom;
    const c = (s0.x * (d1.x - d2.x) - s1.x * (d0.x - d2.x) + s2.x * (d0.x - d1.x)) / denom;
    const d = -(s0.x * (d1.y - d2.y) - s1.x * (d0.y - d2.y) + s2.x * (d0.y - d1.y)) / denom;
    const e = (s0.x * (s1.y * d2.x - s2.y * d1.x) - s1.x * (s0.y * d2.x - s2.y * d0.x) + s2.x * (s0.y * d1.x - s1.y * d0.x)) / denom;
    const f = (s0.x * (s1.y * d2.y - s2.y * d1.y) - s1.x * (s0.y * d2.y - s2.y * d0.y) + s2.x * (s0.y * d1.y - s1.y * d0.y)) / denom;
    dCtx.transform(a, b, c, d, e, f);
    dCtx.drawImage(sourceCanvas, 0, 0);
    dCtx.restore();
  }

  drawTri(tl, tr, bl, { x: 0, y: 0 }, { x: outW, y: 0 }, { x: 0, y: outH });
  drawTri(tr, br, bl, { x: outW, y: 0 }, { x: outW, y: outH }, { x: 0, y: outH });
  return destCanvas;
}

async function processReplicaBrowserFallback(dataUrl) {
  const res = await fetch(dataUrl);
  const blob = await res.blob();
  const bmp = await createImageBitmap(blob);
  const origW = bmp.width, origH = bmp.height;
  const scale = Math.min(1, 1800 / Math.max(origW, origH));
  const w = Math.max(1, Math.round(origW * scale));
  const h = Math.max(1, Math.round(origH * scale));
  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = w; srcCanvas.height = h;
  const sCtx = srcCanvas.getContext('2d');
  sCtx.drawImage(bmp, 0, 0, w, h);
  bmp.close();

  // Sample down for quad detection
  const gw = Math.max(32, Math.min(160, w));
  const gh = Math.max(32, Math.round((gw * h) / w));
  const smallCanvas = document.createElement('canvas');
  smallCanvas.width = gw; smallCanvas.height = gh;
  const smCtx = smallCanvas.getContext('2d');
  smCtx.drawImage(srcCanvas, 0, 0, gw, gh);
  const smallPixels = smCtx.getImageData(0, 0, gw, gh).data;
  const quadSmall = detectPosterQuadFromPixels(smallPixels, gw, gh);

  let workCanvas = srcCanvas;
  if (quadSmall.cropApplied) {
    const sx = w / gw, sy = h / gh;
    const corners = {
      tl: { x: quadSmall.tl.x * sx, y: quadSmall.tl.y * sy },
      tr: { x: quadSmall.tr.x * sx, y: quadSmall.tr.y * sy },
      br: { x: quadSmall.br.x * sx, y: quadSmall.br.y * sy },
      bl: { x: quadSmall.bl.x * sx, y: quadSmall.bl.y * sy }
    };
    const outW = Math.max(32, Math.round(Math.max(
      Math.hypot(corners.tr.x - corners.tl.x, corners.tr.y - corners.tl.y),
      Math.hypot(corners.br.x - corners.bl.x, corners.br.y - corners.bl.y)
    )));
    const outH = Math.max(32, Math.round(Math.max(
      Math.hypot(corners.bl.x - corners.tl.x, corners.bl.y - corners.tl.y),
      Math.hypot(corners.br.x - corners.tr.x, corners.br.y - corners.tr.y)
    )));
    workCanvas = warpQuadrilateralFallback(srcCanvas, corners, outW, outH);
  }

  const wCtx = workCanvas.getContext('2d');
  const imgData = wCtx.getImageData(0, 0, workCanvas.width, workCanvas.height);
  const enhanced = enhancePixelsSafe(imgData.data, workCanvas.width, workCanvas.height);
  imgData.data.set(enhanced);
  wCtx.putImageData(imgData, 0, 0);

  const lowResWarning = Math.max(origW, origH) < 600 || Math.max(workCanvas.width, workCanvas.height) < 600;
  return {
    ok: true,
    width: workCanvas.width,
    height: workCanvas.height,
    origWidth: origW,
    origHeight: origH,
    naturalOrientation: workCanvas.width >= workCanvas.height ? 'landscape' : 'portrait',
    cropApplied: quadSmall.cropApplied,
    cropConfidence: quadSmall.confidence,
    cropWarning: quadSmall.warning,
    lowResWarning,
    qualityNote: lowResWarning ? `Low source resolution (${workCanvas.width}x${workCanvas.height}px). Fine text may print softly.` : '',
    enhancedMasterDataUrl: workCanvas.toDataURL('image/jpeg', 0.92),
    ocrLayers: []
  };
}

// --- Pure Board SVG & A4 Print Sheet Builders (Exported for Testing) ---
export function buildReplicaSvg({ enhancedMasterDataUrl = '', orientation = 'portrait', layers = [], selectedLayerId = '', interactive = false }) {
  const isPortrait = orientation === 'portrait';
  const W = isPortrait ? 705 : 1000;
  const H = isPortrait ? 1000 : 705;

  const normalizeLayer = l => {
    const xOrig = l.xOrig ?? l.xNorm ?? 0.1;
    const yOrig = l.yOrig ?? l.yNorm ?? 0.1;
    const wOrig = l.wOrig ?? l.wNorm ?? 0.4;
    const hOrig = l.hOrig ?? l.hNorm ?? 0.1;
    const xNorm = l.xNorm ?? xOrig;
    const yNorm = l.yNorm ?? yOrig;
    const wNorm = l.wNorm ?? wOrig;
    const hNorm = l.hNorm ?? hOrig;
    const changedText = String(l.text || '') !== String(l.originalText || '');
    const moved = Math.abs(xNorm - xOrig) > 0.006 || Math.abs(yNorm - yOrig) > 0.006;
    return { ...l, xOrig, yOrig, wOrig, hOrig, xNorm, yNorm, wNorm, hNorm, changedText, moved };
  };

  const normLayers = (Array.isArray(layers) ? layers : []).map(normalizeLayer);

  // Clean background patch ONLY for original OCR slots that were edited/moved/hidden cleanly
  const patchesSvg = normLayers.map(l => {
    if (!l.originalText) return ''; // manual added label has no baked text behind it
    const needsClean = !l.visible || l.changedText || l.moved || l.forcePatch;
    if (!needsClean) return '';
    if (!l.bgCleanable && !l.forcePatch) return '';
    const padX = Math.max(4, W * 0.008);
    const padY = Math.max(3, H * 0.006);
    const px = Math.max(0, l.xOrig * W - padX);
    const py = Math.max(0, l.yOrig * H - padY);
    const pw = Math.min(W - px, l.wOrig * W + padX * 2);
    const ph = Math.min(H - py, l.hOrig * H + padY * 2);
    return `<rect x="${px.toFixed(1)}" y="${py.toFixed(1)}" width="${pw.toFixed(1)}" height="${ph.toFixed(1)}" rx="3" fill="${rEsc(l.bgColorHex || '#FFFFFF')}"/>`;
  }).join('');

  const textSvg = normLayers.map(l => {
    if (l.visible === false) return '';
    const shouldRenderOverlay = interactive || !l.originalText || l.changedText || l.moved || l.forcePatch || l.edited;
    if (!shouldRenderOverlay) return '';

    const bx = l.xNorm * W;
    const by = l.yNorm * H;
    const bw = Math.max(W * 0.06, l.wNorm * W);
    const bh = Math.max(H * 0.03, l.hNorm * H);
    const anchor = l.align === 'left' ? 'start' : l.align === 'right' ? 'end' : 'middle';
    const tx = l.align === 'left' ? bx + 2 : l.align === 'right' ? bx + bw - 2 : bx + bw / 2;
    const fontSize = Math.max(10, Math.round(((l.fontSizePct || 5) / 100) * H));
    const ty = by + bh * 0.78;
    const isSel = interactive && l.id === selectedLayerId;

    // In preview mode without edits yet, show subtle selection dashed box only so master text shows crisply underneath
    const showText = !l.originalText || l.changedText || l.moved || l.forcePatch || l.edited;
    return `<g data-layer-id="${rEsc(l.id)}" style="${interactive ? 'cursor:move;' : ''}">
      ${interactive ? `<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" fill="transparent" stroke="${isSel ? '#f0b91e' : 'rgba(29,78,216,0.45)'}" stroke-width="${isSel ? 3 : 1.5}" stroke-dasharray="${isSel ? 'none' : '5 3'}" rx="3"/>` : ''}
      ${showText ? `<text x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" text-anchor="${anchor}" font-family="Arial Black,DejaVu Sans,sans-serif" font-size="${fontSize}" font-weight="${rEsc(l.fontWeight || '800')}" fill="${rEsc(l.textColorHex || '#111111')}">${rEsc(l.text || '')}</text>` : ''}
      ${isSel ? `<rect data-resize-handle="${rEsc(l.id)}" x="${(bx + bw - 14).toFixed(1)}" y="${(by + bh - 14).toFixed(1)}" width="16" height="16" rx="3" fill="#f0b91e" stroke="#0c1b36" stroke-width="2" style="cursor:nwse-resize;"/>` : ''}
    </g>`;
  }).join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
    <rect width="${W}" height="${H}" fill="white"/>
    ${enhancedMasterDataUrl ? `<image href="${enhancedMasterDataUrl}" x="0" y="0" width="${W}" height="${H}" preserveAspectRatio="xMidYMid meet"/>` : ''}
    ${patchesSvg}
    ${textSvg}
  </svg>`;
}

export function buildReplicaSheetPlan({ svg, boardSize = '1/1', orientation = 'portrait', copies = 1 }) {
  const [cols, rows] = REPLICA_BOARD_GRID_SIZES[boardSize] || [1, 1];
  const perPage = cols * rows;
  const totalCopies = Math.max(1, Math.min(100, Number(copies) || 1));
  const isPortrait = orientation === 'portrait';
  const { w: pwmm, h: phmm } = sheetDimensionsMm(isPortrait);
  const bw = isPortrait ? 705 : 1000;
  const bh = isPortrait ? 1000 : 705;

  const pagesCount = Math.ceil(totalCopies / perPage);
  const descriptors = [];
  const svgs = [];

  for (let p = 0; p < pagesCount; p++) {
    const startIdx = p * perPage;
    const countOnPage = Math.min(perPage, totalCopies - startIdx);
    const rects = computePageBoardPlacements({
      portrait: isPortrait,
      cols,
      rows,
      size: boardSize,
      items: Array.from({ length: countOnPage })
    });
    const boards = [];
    const sheetChunks = [];
    for (let i = 0; i < countOnPage; i++) {
      const r = rects[i];
      boards.push({ x: r.x, y: r.y, w: r.w, h: r.h, svg });
      sheetChunks.push(svg.replace(
        /^<svg[^>]*>/,
        `<svg x="${r.x.toFixed(4)}" y="${r.y.toFixed(4)}" width="${r.w.toFixed(4)}" height="${r.h.toFixed(4)}" viewBox="0 0 ${bw} ${bh}" preserveAspectRatio="xMidYMid meet">`
      ));
    }
    descriptors.push({ prefix: 'replica', pwmm, phmm, boards });
    svgs.push(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${pwmm}mm" height="${phmm}mm" viewBox="0 0 ${pwmm} ${phmm}"><rect width="${pwmm}" height="${phmm}" fill="white"/>${sheetChunks.join('')}</svg>`
    );
  }
  return { descriptors, svgs, pagesCount, cols, rows, pwmm, phmm, orientation, boardSize };
}

export function mountSmartReplica({ containerId, nToast, saveBlob, printPdf, renderPdf }) {
  const mount = R$(containerId);
  if (!mount) return;

  let activeId = null;
  let sourceImageDataUrl = '';
  let enhancedMasterDataUrl = '';
  let boardWidth = 0;
  let boardHeight = 0;
  let cropApplied = false;
  let cropWarning = '';
  let lowResWarning = false;
  let qualityNote = '';
  let orientation = 'portrait';
  let boardSize = '1/1';
  let copies = 1;
  let designTitle = 'SMART REPLICA';
  let layers = [];
  let undoStack = [];
  let selectedLayerId = '';
  let savedProjects = [];
  let busy = false;
  let previewZoom = 1;

  const pushUndo = () => {
    undoStack.push(JSON.stringify(layers));
    if (undoStack.length > 25) undoStack.shift();
  };

  mount.innerHTML = `
    <section class="card smart-replica-card">
      <div class="section-title">
        <h2>Smart Replica 2.0</h2>
        <span class="tag">Auto Crop · OCR Layers</span>
      </div>

      <div class="action-grid">
        <button type="button" id="repTakePhotoBtn" class="action primary">Take Photo</button>
        <label class="upload compact-upload">Choose Image<input type="file" id="repFileInput" accept="image/png,image/jpeg,image/webp"></label>
      </div>
      <input type="file" id="repCameraFallbackInput" class="hidden" accept="image/*" capture="environment">
      <div id="repStatusNotice" class="notice compact-pill">Take photo or choose image to create a replica.</div>

      <div class="input-grid">
        <label class="field">Design Name<input type="text" id="repDesignTitle" value="SMART REPLICA"></label>
        <label class="field">Board Size<select id="repBoardSize">
          <option value="1/1" selected>1/1 (Full A4)</option>
          <option value="1/2">1/2</option>
          <option value="1/3">1/3</option>
          <option value="1/4">1/4</option>
          <option value="1/8">1/8</option>
          <option value="1/9">1/9</option>
          <option value="1/20">1/20</option>
        </select></label>
        <label class="field">Orientation<select id="repOrientation">
          <option value="portrait">Portrait</option>
          <option value="landscape">Landscape</option>
        </select></label>
        <label class="field">Copies<input type="number" id="repCopies" min="1" max="100" value="1"></label>
      </div>

      <div class="action-grid">
        <button type="button" id="repCreateBtn" class="action primary">Create Replica</button>
        <button type="button" id="repUndoBtn" class="action ghost" disabled>Undo Layer</button>
      </div>

      <div class="section-title n-stage-heading">
        <h3>Interactive Replica Preview</h3>
        <div class="rep-zoom-row">
          <button type="button" id="repZoomOut" class="action ghost compact-action" aria-label="Zoom out">−</button>
          <span id="repZoomLabel" class="tag">100%</span>
          <button type="button" id="repZoomIn" class="action ghost compact-action" aria-label="Zoom in">+</button>
        </div>
      </div>

      <div id="repPreviewStage" class="sheet-stage rep-interactive-stage">
        <p class="quiet">Upload or take a photo of any board to create an enhanced replica.</p>
      </div>

      <details id="repLayerEditorBox" class="bulk-mapping-box">
        <summary>Edit Text Layers (Optional) · <span id="repLayerCountBadge">0</span> layers</summary>
        <div class="action-grid" style="margin-top:8px">
          <button type="button" id="repAddTextBtn" class="action ghost compact-action">+ Add Label</button>
          <button type="button" id="repResetLayerBtn" class="action ghost compact-action">Reset Selected</button>
        </div>
        <div id="repLayerChips" class="rep-layer-chips"></div>
        <div id="repLayerControls" class="hidden">
          <label class="field">Text Content<input type="text" id="repLayerText"></label>
          <div class="input-grid">
            <label class="field">Font Size %<input type="number" id="repLayerFontSize" min="1.5" max="30" step="0.5"></label>
            <label class="field">Align<select id="repLayerAlign"><option value="center">Center</option><option value="left">Left</option><option value="right">Right</option></select></label>
            <label class="field">Text Color<input type="color" id="repLayerColor" value="#111111"></label>
            <label class="field">Clean Fill<input type="color" id="repLayerBgColor" value="#FFFFFF"></label>
          </div>
          <label class="field checkbox-label"><span><input type="checkbox" id="repLayerForcePatch"> Mask background behind text</span></label>
          <label class="field checkbox-label"><span><input type="checkbox" id="repLayerVisible" checked> Visible</span></label>
          <div id="repLayerWarn" class="notice warn hidden"></div>
        </div>
      </details>

      <div class="custom-cta-stack">
        <button type="button" id="repSaveProjectBtn" class="action primary cta-full">Save to My Saved Designs</button>
        <button type="button" id="repSaveCopyBtn" class="action ghost">Save Copy / Duplicate</button>
        <button type="button" id="repSavePdfBtn" class="action ghost">Save A4 PDF</button>
        <button type="button" id="repPrintBtn" class="action ghost">Print Board</button>
      </div>

      <div class="section-title n-stage-heading">
        <h3>My Saved Designs</h3>
        <span id="repSavedCount" class="tag">0 saved</span>
      </div>
      <div id="repSavedList" class="saved-replicas-list">
        <p class="quiet">No saved designs yet.</p>
      </div>
    </section>
  `;

  attachAutoUppercase(R$('repDesignTitle'));

  function setStatus(msg, kind = '') {
    const el = R$('repStatusNotice');
    if (!el) return;
    el.textContent = msg;
    el.className = 'notice compact-pill' + (kind ? ' ' + kind : '');
  }

  function currentLayer() {
    return layers.find(l => l.id === selectedLayerId) || null;
  }

  function syncLayerControls() {
    R$('repLayerCountBadge').textContent = String(layers.length);
    R$('repUndoBtn').disabled = undoStack.length === 0;
    const chipsEl = R$('repLayerChips');
    if (chipsEl) {
      chipsEl.innerHTML = layers.length
        ? layers.map(l => `<button type="button" class="action ghost compact-action ${l.id === selectedLayerId ? 'active' : ''}" data-select-layer="${rEsc(l.id)}">${rEsc((l.text || 'Label').slice(0, 18))}</button>`).join('')
        : '<span class="mini">Tap + Add Label or tap detected text after creating replica.</span>';
    }
    const sel = currentLayer();
    const box = R$('repLayerControls');
    if (!sel || !box) {
      box?.classList.add('hidden');
      return;
    }
    box.classList.remove('hidden');
    R$('repLayerText').value = sel.text || '';
    R$('repLayerFontSize').value = String(sel.fontSizePct || 5);
    R$('repLayerAlign').value = sel.align || 'center';
    R$('repLayerColor').value = sel.textColorHex || '#111111';
    R$('repLayerBgColor').value = sel.bgColorHex || '#FFFFFF';
    R$('repLayerForcePatch').checked = !!sel.forcePatch;
    R$('repLayerVisible').checked = sel.visible !== false;

    const warnEl = R$('repLayerWarn');
    if (warnEl) {
      const showTexWarn = !!sel.originalText && !sel.bgCleanable && !sel.forcePatch;
      warnEl.classList.toggle('hidden', !showTexWarn);
      if (showTexWarn) {
        warnEl.textContent = 'Background has artwork/texture; original artwork kept unmasked by default. Enable "Mask background behind text" if replacing text.';
      }
    }
  }

  function renderPreview() {
    const stage = R$('repPreviewStage');
    if (!stage) return;
    if (!enhancedMasterDataUrl) {
      stage.innerHTML = '<p class="quiet">Take a photo or choose an image to create an enhanced replica.</p>';
      syncLayerControls();
      return;
    }
    const svg = buildReplicaSvg({
      enhancedMasterDataUrl,
      orientation,
      layers,
      selectedLayerId,
      interactive: true
    });
    stage.innerHTML = `<div class="rep-zoom-wrap" style="transform:scale(${previewZoom});transform-origin:top center;">${svg}</div>`;
    syncLayerControls();
  }

  // Touch & pointer drag / resize on interactive SVG overlay (`touch-action: none`)
  let dragState = null;
  function setupStageDrag() {
    const stage = R$('repPreviewStage');
    if (!stage) return;

    const getSvgCoords = ev => {
      const svgEl = stage.querySelector('svg');
      if (!svgEl) return null;
      const rect = svgEl.getBoundingClientRect();
      if (!rect.width || !rect.height) return null;
      return {
        nx: Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width)),
        ny: Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height))
      };
    };

    stage.addEventListener('pointerdown', ev => {
      const resizeTarget = ev.target.closest('[data-resize-handle]');
      const layerTarget = ev.target.closest('[data-layer-id]');
      if (!resizeTarget && !layerTarget) return;
      const id = resizeTarget?.dataset.resizeHandle || layerTarget?.dataset.layerId;
      const layer = layers.find(l => l.id === id);
      const pt = getSvgCoords(ev);
      if (!layer || !pt) return;
      ev.preventDefault();
      try { stage.setPointerCapture(ev.pointerId); } catch (_) {}
      selectedLayerId = id;
      pushUndo();
      dragState = {
        mode: resizeTarget ? 'resize' : 'move',
        layerId: id,
        startNx: pt.nx,
        startNy: pt.ny,
        origX: layer.xNorm,
        origY: layer.yNorm,
        origW: layer.wNorm,
        origH: layer.hNorm,
        origFont: layer.fontSizePct || 5
      };
      renderPreview();
    });

    stage.addEventListener('pointermove', ev => {
      if (!dragState) return;
      const layer = layers.find(l => l.id === dragState.layerId);
      const pt = getSvgCoords(ev);
      if (!layer || !pt) return;
      ev.preventDefault();
      const dx = pt.nx - dragState.startNx;
      const dy = pt.ny - dragState.startNy;
      if (dragState.mode === 'move') {
        layer.xNorm = Math.max(0.01, Math.min(0.98 - layer.wNorm, dragState.origX + dx));
        layer.yNorm = Math.max(0.01, Math.min(0.98 - layer.hNorm, dragState.origY + dy));
      } else {
        layer.wNorm = Math.max(0.06, Math.min(0.96 - layer.xNorm, dragState.origW + dx));
        layer.hNorm = Math.max(0.03, Math.min(0.96 - layer.yNorm, dragState.origH + dy));
        const ratio = layer.hNorm / Math.max(0.02, dragState.origH);
        layer.fontSizePct = Math.max(1.8, Math.min(28, Number((dragState.origFont * ratio).toFixed(1))));
      }
      layer.edited = true;
      renderPreview();
    });

    const endDrag = ev => {
      if (!dragState) return;
      try { stage.releasePointerCapture(ev.pointerId); } catch (_) {}
      dragState = null;
      syncLayerControls();
    };
    stage.addEventListener('pointerup', endDrag);
    stage.addEventListener('pointercancel', endDrag);
  }
  setupStageDrag();

  const pendingNativeProcess = new Map();
  if (typeof window !== 'undefined') {
    window.onAuremSmartReplicaProcessed = (requestId, result) => {
      const entry = pendingNativeProcess.get(requestId);
      if (!entry) return;
      pendingNativeProcess.delete(requestId);
      if (result && result.ok) entry.resolve(result);
      else entry.reject(Error(result?.error || 'Smart Replica processing failed'));
    };
  }

  async function runCreateReplica() {
    if (!sourceImageDataUrl) return nToast('Take a photo or choose an image first.');
    if (busy) return;
    busy = true;
    R$('repCreateBtn').disabled = true;
    setStatus('Auto-cropping, enhancing image, and scanning text…');
    try {
      let res;
      if (window.AUREMNative?.processSmartReplica) {
        const reqId = 'rep-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6);
        res = await new Promise((resolve, reject) => {
          pendingNativeProcess.set(reqId, { resolve, reject });
          setTimeout(() => {
            if (pendingNativeProcess.has(reqId)) {
              pendingNativeProcess.delete(reqId);
              reject(Error('Smart Replica timed out'));
            }
          }, 30000);
          window.AUREMNative.processSmartReplica(sourceImageDataUrl, reqId);
        });
      } else {
        res = await processReplicaBrowserFallback(sourceImageDataUrl);
      }

      enhancedMasterDataUrl = res.enhancedMasterDataUrl || sourceImageDataUrl;
      boardWidth = res.width || 0;
      boardHeight = res.height || 0;
      cropApplied = !!res.cropApplied;
      cropWarning = res.cropWarning || '';
      lowResWarning = !!res.lowResWarning;
      qualityNote = res.qualityNote || '';
      orientation = res.naturalOrientation === 'landscape' ? 'landscape' : 'portrait';
      if (R$('repOrientation')) R$('repOrientation').value = orientation;

      layers = Array.isArray(res.ocrLayers) ? res.ocrLayers.map((l, idx) => ({
        ...l,
        id: l.id || `ocr-${idx + 1}`,
        xOrig: l.xNorm,
        yOrig: l.yNorm,
        wOrig: l.wNorm,
        hOrig: l.hNorm
      })) : [];
      undoStack = [];
      selectedLayerId = layers[0]?.id || '';

      if (layers[0]?.text && (!R$('repDesignTitle').value || R$('repDesignTitle').value === 'SMART REPLICA')) {
        designTitle = layers[0].text.toUpperCase().slice(0, 40);
        R$('repDesignTitle').value = designTitle;
      }

      renderPreview();
      const notes = [];
      if (cropApplied) notes.push('Auto-cropped');
      else if (cropWarning) notes.push(cropWarning);
      if (lowResWarning) notes.push(qualityNote);
      if (!notes.length) notes.push(`Replica ready (${layers.length} text layer(s) detected).`);
      setStatus(notes.join(' · '), (cropWarning || lowResWarning) ? 'warn' : 'good');
    } catch (e) {
      setStatus('Replica failed: ' + e.message, 'error');
    } finally {
      busy = false;
      R$('repCreateBtn').disabled = false;
    }
  }

  async function ingestSourceDataUrl(dataUrl) {
    sourceImageDataUrl = dataUrl;
    activeId = null;
    await runCreateReplica();
  }

  async function handleFileInput(file) {
    if (!file) return;
    try {
      const reader = new FileReader();
      const dataUrl = await new Promise((resolve, reject) => {
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(reader.error || Error('Could not read image file.'));
        reader.readAsDataURL(file);
      });
      await ingestSourceDataUrl(dataUrl);
    } catch (e) {
      setStatus('Could not load photo: ' + e.message, 'warn');
    }
  }

  if (typeof window !== 'undefined') {
    window.onAuremReplicaPhotoCaptured = dataUrl => { ingestSourceDataUrl(dataUrl); };
    window.onAuremReplicaPhotoError = msg => { setStatus(msg || 'Camera failed', 'warn'); };
    window.onAuremReplicaPhotoCancelled = () => { setStatus('Camera capture cancelled.'); };
  }

  R$('repTakePhotoBtn')?.addEventListener('click', () => {
    if (window.AUREMNative?.launchSmartReplicaCamera) {
      window.AUREMNative.launchSmartReplicaCamera();
    } else {
      R$('repCameraFallbackInput')?.click();
    }
  });

  R$('repCameraFallbackInput')?.addEventListener('change', e => {
    const f = e.target.files?.[0];
    e.target.value = '';
    handleFileInput(f);
  });

  R$('repFileInput')?.addEventListener('change', e => {
    const f = e.target.files?.[0];
    e.target.value = '';
    handleFileInput(f);
  });

  R$('repCreateBtn')?.addEventListener('click', runCreateReplica);

  R$('repDesignTitle')?.addEventListener('input', e => {
    designTitle = (e.target.value || 'SMART REPLICA').trim().toUpperCase();
  });

  R$('repBoardSize')?.addEventListener('change', e => {
    boardSize = REPLICA_BOARD_GRID_SIZES[e.target.value] ? e.target.value : '1/1';
    renderPreview();
  });

  R$('repOrientation')?.addEventListener('change', e => {
    orientation = e.target.value === 'landscape' ? 'landscape' : 'portrait';
    renderPreview();
  });

  R$('repCopies')?.addEventListener('change', e => {
    copies = Math.max(1, Math.min(100, parseInt(e.target.value, 10) || 1));
    e.target.value = String(copies);
  });

  R$('repZoomIn')?.addEventListener('click', () => {
    previewZoom = Math.min(2.0, Number((previewZoom + 0.2).toFixed(1)));
    R$('repZoomLabel').textContent = Math.round(previewZoom * 100) + '%';
    renderPreview();
  });

  R$('repZoomOut')?.addEventListener('click', () => {
    previewZoom = Math.max(0.6, Number((previewZoom - 0.2).toFixed(1)));
    R$('repZoomLabel').textContent = Math.round(previewZoom * 100) + '%';
    renderPreview();
  });

  R$('repUndoBtn')?.addEventListener('click', () => {
    if (!undoStack.length) return;
    layers = JSON.parse(undoStack.pop());
    if (selectedLayerId && !layers.some(l => l.id === selectedLayerId)) {
      selectedLayerId = layers[0]?.id || '';
    }
    renderPreview();
  });

  R$('repAddTextBtn')?.addEventListener('click', () => {
    if (!enhancedMasterDataUrl) return nToast('Create a replica first.');
    pushUndo();
    const id = 'lbl-' + Date.now().toString(36);
    layers.push({
      id,
      text: 'NEW LABEL',
      originalText: '',
      xNorm: 0.25, yNorm: 0.42, wNorm: 0.5, hNorm: 0.1,
      xOrig: 0.25, yOrig: 0.42, wOrig: 0.5, hOrig: 0.1,
      bgColorHex: '#FFFFFF',
      textColorHex: '#111111',
      bgCleanable: true,
      forcePatch: false,
      fontSizePct: 6,
      fontWeight: '800',
      align: 'center',
      visible: true,
      edited: true
    });
    selectedLayerId = id;
    renderPreview();
  });

  R$('repResetLayerBtn')?.addEventListener('click', () => {
    const sel = currentLayer();
    if (!sel) return;
    pushUndo();
    sel.xNorm = sel.xOrig;
    sel.yNorm = sel.yOrig;
    sel.wNorm = sel.wOrig;
    sel.hNorm = sel.hOrig;
    if (sel.originalText) sel.text = sel.originalText;
    sel.visible = true;
    sel.edited = false;
    sel.forcePatch = false;
    renderPreview();
  });

  R$('repLayerChips')?.addEventListener('click', e => {
    const btn = e.target.closest('[data-select-layer]');
    if (!btn) return;
    selectedLayerId = btn.dataset.selectLayer;
    renderPreview();
  });

  const bindLayerEdit = (elId, prop, xform = v => v) => {
    R$(elId)?.addEventListener('input', e => {
      const sel = currentLayer();
      if (!sel) return;
      sel[prop] = xform(e.target.type === 'checkbox' ? e.target.checked : e.target.value);
      sel.edited = true;
      renderPreview();
    });
  };
  bindLayerEdit('repLayerText', 'text', v => String(v || ''));
  bindLayerEdit('repLayerFontSize', 'fontSizePct', v => Math.max(1.5, Math.min(30, Number(v) || 5)));
  bindLayerEdit('repLayerAlign', 'align', v => String(v || 'center'));
  bindLayerEdit('repLayerColor', 'textColorHex', v => String(v || '#111111'));
  bindLayerEdit('repLayerBgColor', 'bgColorHex', v => String(v || '#FFFFFF'));
  bindLayerEdit('repLayerForcePatch', 'forcePatch', Boolean);
  bindLayerEdit('repLayerVisible', 'visible', Boolean);

  function renderSavedProjectsList() {
    const listEl = R$('repSavedList');
    if (!listEl) return;
    R$('repSavedCount').textContent = `${savedProjects.length} saved`;
    if (!savedProjects.length) {
      listEl.innerHTML = '<p class="quiet">No saved designs yet.</p>';
      return;
    }
    listEl.innerHTML = savedProjects.slice().reverse().map((p, revIdx) => {
      const idx = savedProjects.length - 1 - revIdx;
      const title = p.title || p.editableData?.title || 'SMART REPLICA';
      const orient = (p.orientation || 'portrait').toUpperCase();
      const sz = p.boardSize || '1/1';
      return `<div class="board-item">
        <div>
          <strong>${rEsc(title)}</strong>
          <div class="subline">${rEsc(sz)} · ${rEsc(orient)} · ${new Date(p.updatedAt || p.savedAt || Date.now()).toLocaleDateString('en-IN')}</div>
        </div>
        <div class="board-actions">
          <button type="button" data-open-rep="${idx}">Open</button>
          <button type="button" data-dup-rep="${idx}">Copy</button>
          <button type="button" data-del-rep="${idx}" class="danger-text">Delete</button>
        </div>
      </div>`;
    }).join('');
  }

  async function persistDesign(asNewCopy = false) {
    if (!enhancedMasterDataUrl) return nToast('Create a replica first before saving.');
    const now = Date.now();
    const record = {
      id: (!asNewCopy && activeId) ? activeId : ('rep-' + now.toString(36) + '-' + Math.random().toString(36).slice(2, 5)),
      title: (R$('repDesignTitle')?.value || designTitle || 'SMART REPLICA').trim().toUpperCase(),
      orientation,
      boardSize,
      copies,
      width: boardWidth,
      height: boardHeight,
      cropApplied,
      cropWarning,
      lowResWarning,
      qualityNote,
      sourceImageDataUrl,
      enhancedMasterDataUrl,
      layers: structuredClone(layers),
      savedAt: now,
      updatedAt: now
    };
    if (!asNewCopy && activeId) {
      const existingIdx = savedProjects.findIndex(p => p.id === activeId);
      if (existingIdx >= 0) {
        record.savedAt = savedProjects[existingIdx].savedAt || now;
        savedProjects[existingIdx] = record;
      } else {
        savedProjects.push(record);
      }
    } else {
      if (asNewCopy && !record.title.endsWith('COPY')) record.title = `${record.title} COPY`.slice(0, 48);
      activeId = record.id;
      savedProjects.push(record);
    }
    await saveReplicas(savedProjects);
    renderSavedProjectsList();
    nToast(asNewCopy ? 'Saved a duplicate copy.' : 'Saved to My Saved Designs.');
  }

  R$('repSaveProjectBtn')?.addEventListener('click', () => persistDesign(false).catch(e => nToast(e.message)));
  R$('repSaveCopyBtn')?.addEventListener('click', () => persistDesign(true).catch(e => nToast(e.message)));

  function openProjectRecord(proj, cloneCopy = false) {
    activeId = cloneCopy ? null : proj.id;
    designTitle = (proj.title || proj.editableData?.title || 'SMART REPLICA') + (cloneCopy ? ' COPY' : '');
    orientation = proj.orientation === 'landscape' ? 'landscape' : 'portrait';
    boardSize = REPLICA_BOARD_GRID_SIZES[proj.boardSize] ? proj.boardSize : '1/1';
    copies = Math.max(1, Math.min(100, Number(proj.copies) || 1));
    enhancedMasterDataUrl = proj.enhancedMasterDataUrl || proj.restoredDataUrl || '';
    sourceImageDataUrl = proj.sourceImageDataUrl || enhancedMasterDataUrl;
    boardWidth = proj.width || 0;
    boardHeight = proj.height || 0;
    cropApplied = !!proj.cropApplied;
    cropWarning = proj.cropWarning || '';
    lowResWarning = !!proj.lowResWarning;
    qualityNote = proj.qualityNote || '';

    if (Array.isArray(proj.layers)) {
      layers = structuredClone(proj.layers);
    } else if (proj.editableData) {
      layers = [
        { id: 'legacy-title', text: proj.editableData.title || '', originalText: '', xNorm: 0.1, yNorm: 0.15, wNorm: 0.8, hNorm: 0.12, xOrig: 0.1, yOrig: 0.15, wOrig: 0.8, hOrig: 0.12, bgColorHex: '#FFFFFF', textColorHex: '#111111', bgCleanable: true, fontSizePct: 6, fontWeight: '900', align: 'center', visible: true, edited: true },
        { id: 'legacy-price', text: proj.editableData.price ? `₹${proj.editableData.price}` : '', originalText: '', xNorm: 0.2, yNorm: 0.42, wNorm: 0.6, hNorm: 0.22, xOrig: 0.2, yOrig: 0.42, wOrig: 0.6, hOrig: 0.22, bgColorHex: '#FFFFFF', textColorHex: '#111111', bgCleanable: true, fontSizePct: 16, fontWeight: '900', align: 'center', visible: true, edited: true }
      ].filter(x => x.text);
    } else {
      layers = [];
    }
    undoStack = [];
    selectedLayerId = layers[0]?.id || '';

    if (R$('repDesignTitle')) R$('repDesignTitle').value = designTitle;
    if (R$('repOrientation')) R$('repOrientation').value = orientation;
    if (R$('repBoardSize')) R$('repBoardSize').value = boardSize;
    if (R$('repCopies')) R$('repCopies').value = String(copies);
    renderPreview();
    setStatus(cloneCopy ? 'Opened editable copy.' : `Opened saved design: ${designTitle}`, 'good');
  }

  R$('repSavedList')?.addEventListener('click', async e => {
    const openBtn = e.target.closest('[data-open-rep]');
    if (openBtn) {
      const proj = savedProjects[parseInt(openBtn.dataset.openRep, 10)];
      if (proj) openProjectRecord(proj, false);
      return;
    }
    const dupBtn = e.target.closest('[data-dup-rep]');
    if (dupBtn) {
      const proj = savedProjects[parseInt(dupBtn.dataset.dupRep, 10)];
      if (proj) openProjectRecord(proj, true);
      return;
    }
    const delBtn = e.target.closest('[data-del-rep]');
    if (delBtn) {
      const idx = parseInt(delBtn.dataset.delRep, 10);
      if (!confirm('Delete this saved Smart Replica design?')) return;
      savedProjects.splice(idx, 1);
      await saveReplicas(savedProjects);
      renderSavedProjectsList();
      nToast('Saved design deleted.');
    }
  });

  function currentPrintPlan() {
    const exportSvg = buildReplicaSvg({
      enhancedMasterDataUrl,
      orientation,
      layers,
      selectedLayerId: '',
      interactive: false
    });
    return buildReplicaSheetPlan({ svg: exportSvg, boardSize, orientation, copies });
  }

  R$('repSavePdfBtn')?.addEventListener('click', async () => {
    const btn = R$('repSavePdfBtn');
    if (btn?.disabled) return;
    if (btn) btn.disabled = true;
    try {
      if (!enhancedMasterDataUrl) throw Error('Create or open a replica before saving PDF.');
      if (typeof window !== 'undefined' && typeof window.auremEnsureOwnerAccess === 'function') {
        const ok = await window.auremEnsureOwnerAccess();
        if (!ok) return;
      }
      nToast('Preparing Smart Replica A4 PDF…');
      const t0 = performance.now();
      const { descriptors } = currentPrintPlan();
      await exportDescriptorPdf({
        keyPrefix: 'smartrep',
        descriptors,
        planningMs: performance.now() - t0,
        action: 'save',
        fileName: `AUREM_REPLICA_${boardSize.replace('/', '-')}_${orientation.toUpperCase()}.pdf`
      });
      nToast('Smart Replica PDF saved.');
    } catch (e) {
      nToast('PDF error: ' + e.message);
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  R$('repPrintBtn')?.addEventListener('click', async () => {
    const btn = R$('repPrintBtn');
    if (btn?.disabled) return;
    if (btn) btn.disabled = true;
    try {
      if (!enhancedMasterDataUrl) throw Error('Create or open a replica before printing.');
      if (typeof window !== 'undefined' && typeof window.auremEnsureOwnerAccess === 'function') {
        const ok = await window.auremEnsureOwnerAccess();
        if (!ok) return;
      }
      const t0 = performance.now();
      const { descriptors, svgs } = currentPrintPlan();
      const title = `AUREM SMART REPLICA (${boardSize} ${orientation.toUpperCase()} × ${copies})`;
      if (window.AUREMNative?.printPdf) {
        await exportDescriptorPdf({
          keyPrefix: 'smartrep',
          descriptors,
          planningMs: performance.now() - t0,
          action: 'print',
          jobTitle: title
        });
      } else {
        await printPdf(svgs, title, { button: btn });
      }
    } catch (e) {
      nToast('Print error: ' + e.message);
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  loadReplicas().then(list => {
    savedProjects = list;
    renderSavedProjectsList();
  });
}
