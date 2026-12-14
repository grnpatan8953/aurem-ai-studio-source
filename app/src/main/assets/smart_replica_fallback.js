/* Smart Replica 3.0 — Pure JS Local Enhancement & Poster Quad Fallback Processor */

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
  const span = (Math.max(64, highLum - lowLum));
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

export async function processReplicaBrowserFallback(dataUrl) {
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
