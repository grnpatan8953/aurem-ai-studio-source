/* Smart Replica 3.0 — AI-First Structural Vision Orchestrator & Heuristic Layout Fallback */
import { normalizeBlueprintV3, normalizeHexColor } from './smart_replica_blueprint.js';
import { applySafeSpacing } from './smart_replica_spacing.js';

const pendingVisionRequests = new Map();

export function registerSmartReplicaVisionHook() {
  if (typeof window === 'undefined') return;
  if (typeof window.onAuremSmartReplicaAnalyzed === 'function' && window.onAuremSmartReplicaAnalyzed.__auremHooked) {
    return;
  }
  const fn = (requestId, ok, envelopeJson, errMsg) => {
    const entry = pendingVisionRequests.get(String(requestId || ''));
    if (!entry) return;
    pendingVisionRequests.delete(String(requestId || ''));
    clearTimeout(entry.timer);
    if (!ok) {
      entry.reject(new Error(String(errMsg || 'Smart Replica AI analysis failed')));
      return;
    }
    try {
      const parsed = typeof envelopeJson === 'string' ? JSON.parse(envelopeJson) : envelopeJson;
      entry.resolve(parsed);
    } catch (e) {
      entry.reject(new Error('Invalid Smart Replica blueprint returned by AI'));
    }
  };
  fn.__auremHooked = true;
  window.onAuremSmartReplicaAnalyzed = fn;
}

export function isTokenUncertain(text, wNorm = 0.2, hNorm = 0.05) {
  const s = String(text || '').trim();
  if (!s) return { uncertain: false, reason: '' };
  if (/[?□■]/.test(s)) {
    return { uncertain: true, reason: 'Ambiguous or unreadable character detected; please verify.' };
  }
  if (/^\d{1,2}[^\w\s₹%/.()-]+/.test(s)) {
    return { uncertain: true, reason: 'Unusual symbol near price/discount numeral; confirm digits.' };
  }
  if (s.length <= 2 && !/^\d+%?$|^₹\d+$/.test(s) && hNorm < 0.06) {
    return { uncertain: true, reason: 'Short small text fragment; confirm wording or delete.' };
  }
  return { uncertain: false, reason: '' };
}

function classifyHeuristicRole(text, hNorm, yNorm) {
  const t = String(text || '').trim();
  if (/%(\s*off)?$/i.test(t) || /\bflat\s*\d+\s*%/i.test(t)) return 'discount';
  if (/^(rs\.?|₹)\s*\d+/i.test(t) || /\bonly\b/i.test(t) || (hNorm >= 0.10 && /\d/.test(t))) return 'price';
  if (/\bmrp\b/i.test(t)) return 'mrp';
  if (/warrant|guarant|year/i.test(t)) return 'warranty';
  if (/^\(.+on the product.*\)$/i.test(t) || (yNorm > 0.84 && hNorm < 0.05)) return 'footer';
  if (/^\(.+\)$|\b(pcs|set|pack|kg|gm|ltr|ml|inch)\b/i.test(t)) return 'size_qty';
  if (yNorm < 0.22 && hNorm >= 0.055) return 'heading';
  if (yNorm < 0.35 && hNorm >= 0.035) return 'subheading';
  return 'product';
}

function estimateDominantPaletteFromOcr(ocrLayers = []) {
  const bgCounts = new Map();
  for (const l of ocrLayers) {
    const bg = normalizeHexColor(l.bgColorHex, '#FFFFFF');
    bgCounts.set(bg, (bgCounts.get(bg) || 0) + 1);
  }
  let topBg = '#FFFFFF';
  let topCount = -1;
  for (const [hex, cnt] of bgCounts.entries()) {
    if (cnt > topCount) {
      topCount = cnt;
      topBg = hex;
    }
  }
  return topBg;
}

/**
 * Pure offline / fallback heuristic reconstructor from ML Kit OCR bounding boxes & palette hints.
 * Detects both single-panel & left/right split multi-panel boards cleanly without raw-photo ghost text.
 */
export function buildHeuristicBlueprintV3({
  orientation = 'portrait',
  ocrLayers = [],
  dominantBgHex = '',
  cropApplied = false
}) {
  const layers = Array.isArray(ocrLayers) ? ocrLayers : [];
  const bgHex = normalizeHexColor(dominantBgHex || estimateDominantPaletteFromOcr(layers), '#FFFFFF');

  // Detect 2-column split panel pattern (elements clustered separately on x < 0.48 vs x > 0.52)
  const midSharedTop = [];
  const leftCols = [];
  const rightCols = [];
  for (const l of layers) {
    const x0 = Number(l.xNorm ?? l.x ?? 0.1);
    const w0 = Number(l.wNorm ?? l.w ?? 0.5);
    const y0 = Number(l.yNorm ?? l.y ?? 0.1);
    const cx = x0 + w0 * 0.5;
    if (w0 > 0.52 && y0 < 0.26) {
      midSharedTop.push(l);
    } else if (cx < 0.48 && x0 + w0 <= 0.54) {
      leftCols.push(l);
    } else if (cx > 0.52 && x0 >= 0.46) {
      rightCols.push(l);
    }
  }

  const isVerticalSplit = leftCols.length >= 2 && rightCols.length >= 2;
  const panels = [];
  const dividers = [];

  if (isVerticalSplit) {
    const panelTopY = midSharedTop.length
      ? Math.min(0.32, Math.max(0.16, Math.max(...midSharedTop.map(m => (m.yNorm || 0.1) + (m.hNorm || 0.08))) + 0.02))
      : 0.04;
    const panelH = Math.max(0.45, 0.96 - panelTopY);
    const leftBg = normalizeHexColor(estimateDominantPaletteFromOcr(leftCols), bgHex);
    const rightBg = normalizeHexColor(estimateDominantPaletteFromOcr(rightCols), bgHex);

    if (midSharedTop.length) {
      panels.push({
        id: 'panel-header',
        x: 0.025,
        y: 0.025,
        w: 0.95,
        h: Math.max(0.1, panelTopY - 0.03),
        fillColor: normalizeHexColor(midSharedTop[0].bgColorHex, bgHex),
        strokeColor: '',
        strokeWidth: 0
      });
    }
    panels.push(
      { id: 'panel-left', x: 0.025, y: panelTopY, w: 0.47, h: panelH, fillColor: leftBg, strokeColor: '', strokeWidth: 0 },
      { id: 'panel-right', x: 0.505, y: panelTopY, w: 0.47, h: panelH, fillColor: rightBg, strokeColor: '', strokeWidth: 0 }
    );
    dividers.push({ x1: 0.5, y1: panelTopY, x2: 0.5, y2: 0.975, color: '#111111', width: 8, style: 'solid' });
  }

  const elements = layers.map((l, idx) => {
    const x = Number(l.xNorm ?? l.x ?? 0.08);
    const y = Number(l.yNorm ?? l.y ?? 0.1);
    const w = Number(l.wNorm ?? l.w ?? 0.8);
    const h = Number(l.hNorm ?? l.h ?? 0.06);
    const role = l.role || classifyHeuristicRole(l.text, h, y);
    const check = isTokenUncertain(l.text, w, h);
    let panelId = '';
    if (isVerticalSplit) {
      if (midSharedTop.includes(l)) panelId = 'panel-header';
      else if (leftCols.includes(l)) panelId = 'panel-left';
      else if (rightCols.includes(l)) panelId = 'panel-right';
    }
    return {
      id: l.id || `ocr-${idx + 1}`,
      panelId,
      role,
      text: String(l.text || ''),
      x,
      y,
      w,
      h,
      align: l.align || 'center',
      fontFamily: role === 'heading' || role === 'price' || role === 'discount' ? 'display' : 'sans',
      fontWeight: role === 'price' || role === 'discount' || role === 'heading' ? '900' : '800',
      fontSizePct: Number(l.fontSizePct || Math.max(2.2, Math.min(22, h * 76))),
      textColor: normalizeHexColor(l.textColorHex || l.textColor, '#111111'),
      bgFillColor: '',
      uppercase: role === 'heading' || role === 'footer',
      uncertain: check.uncertain,
      uncertainReason: check.reason
    };
  });

  if (!elements.length) {
    elements.push({
      id: 'el-default-title',
      role: 'heading',
      text: 'SPECIAL OFFER',
      x: 0.08,
      y: 0.14,
      w: 0.84,
      h: 0.12,
      fontSizePct: 8,
      fontWeight: '900',
      align: 'center',
      textColor: '#111111',
      uncertain: true,
      uncertainReason: 'No text detected automatically; tap to edit wording.'
    });
  }

  return applySafeSpacing(normalizeBlueprintV3({
    schemaVersion: 3,
    orientation,
    sourceMeta: { provider: 'local-heuristic', cropApplied },
    background: { type: 'solid', color: bgHex },
    borders: [{ x: 0.02, y: 0.02, w: 0.96, h: 0.96, strokeColor: '#111111', strokeWidth: 10, rx: 0 }],
    panels,
    dividers,
    shapes: [],
    artworkCrops: [],
    elements
  }));
}

export async function extractArtworkCropsFromMaster(masterDataUrl, artworkCrops = []) {
  const result = {};
  if (!masterDataUrl || !Array.isArray(artworkCrops) || !artworkCrops.length) return result;
  if (typeof document === 'undefined' || typeof Image === 'undefined') return result;

  const activeCrops = artworkCrops.filter(c => c.keepInReconstruction !== false);
  if (!activeCrops.length) return result;

  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = masterDataUrl;
    });
    const iw = img.naturalWidth || img.width;
    const ih = img.naturalHeight || img.height;
    if (!iw || !ih) return result;

    for (const crop of activeCrops) {
      const sx = Math.max(0, Math.round(crop.x * iw));
      const sy = Math.max(0, Math.round(crop.y * ih));
      const sw = Math.max(8, Math.min(iw - sx, Math.round(crop.w * iw)));
      const sh = Math.max(8, Math.min(ih - sy, Math.round(crop.h * ih)));
      const canvas = document.createElement('canvas');
      const maxCropPx = 512;
      const scale = Math.min(1, maxCropPx / Math.max(sw, sh));
      canvas.width = Math.max(8, Math.round(sw * scale));
      canvas.height = Math.max(8, Math.round(sh * scale));
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
      result[crop.id] = canvas.toDataURL('image/jpeg', 0.9);
    }
  } catch (_) {
    // Non-fatal; return whatever crops decoded
  }
  return result;
}

export async function sampleDominantBgFromImageDataUrl(dataUrl) {
  if (!dataUrl || typeof document === 'undefined' || typeof Image === 'undefined') return '#FFFFFF';
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = dataUrl;
    });
    const canvas = document.createElement('canvas');
    canvas.width = 48;
    canvas.height = 48;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, 48, 48);
    const data = ctx.getImageData(0, 0, 48, 48).data;
    const rs = [], gs = [], bs = [];
    for (let y = 2; y < 46; y += 2) {
      for (let x = 2; x < 46; x += 2) {
        const i = (y * 48 + x) * 4;
        const r = data[i], g = data[i + 1], b = data[i + 2];
        const lum = r * 0.299 + g * 0.587 + b * 0.114;
        if (lum > 110) {
          rs.push(r); gs.push(g); bs.push(b);
        }
      }
    }
    if (!rs.length) return '#FFFFFF';
    rs.sort((a, b) => a - b);
    gs.sort((a, b) => a - b);
    bs.sort((a, b) => a - b);
    const mid = rs.length >> 1;
    return `#${[rs[mid], gs[mid], bs[mid]].map(v => v.toString(16).padStart(2, '0')).join('')}`.toUpperCase();
  } catch (_) {
    return '#FFFFFF';
  }
}

export async function analyzeSmartReplicaWithAi({
  enhancedMasterDataUrl,
  orientation = 'portrait',
  ocrLayers = [],
  cropApplied = false,
  idToken = '',
  nativeBridge = undefined
}) {
  const native = nativeBridge !== undefined
    ? nativeBridge
    : (typeof window !== 'undefined' ? window.AUREMNative : null);

  if (native?.analyzeSmartReplicaVision && enhancedMasterDataUrl) {
    registerSmartReplicaVisionHook();
    const reqId = `sr3-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    try {
      const envelope = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingVisionRequests.delete(reqId);
          reject(new Error('Smart Replica AI request timed out'));
        }, 45000);
        pendingVisionRequests.set(reqId, { resolve, reject, timer });
        native.analyzeSmartReplicaVision(
          enhancedMasterDataUrl,
          JSON.stringify(ocrLayers || []),
          idToken || '',
          reqId
        );
      });

      const normalized = normalizeBlueprintV3(envelope.blueprint, {
        orientation,
        cropApplied,
        provider: envelope.provider || 'ai-vision',
        model: envelope.model || ''
      });
      const spaced = applySafeSpacing(normalized);
      const cropDataUrls = await extractArtworkCropsFromMaster(enhancedMasterDataUrl, spaced.artworkCrops);
      return {
        blueprint: spaced,
        cropDataUrls,
        usedAi: true,
        provider: envelope.provider || 'ai-vision',
        model: envelope.model || '',
        note: ''
      };
    } catch (err) {
      const dominantBgHex = await sampleDominantBgFromImageDataUrl(enhancedMasterDataUrl);
      const heuristic = buildHeuristicBlueprintV3({
        orientation,
        ocrLayers,
        dominantBgHex,
        cropApplied
      });
      return {
        blueprint: heuristic,
        cropDataUrls: {},
        usedAi: false,
        provider: 'local-heuristic',
        model: '',
        note: err?.message || 'AI Vision unavailable; built editable layout locally.'
      };
    }
  }

  const dominantBgHex = await sampleDominantBgFromImageDataUrl(enhancedMasterDataUrl);
  const heuristic = buildHeuristicBlueprintV3({
    orientation,
    ocrLayers,
    dominantBgHex,
    cropApplied
  });
  return {
    blueprint: heuristic,
    cropDataUrls: {},
    usedAi: false,
    provider: 'local-heuristic',
    model: '',
    note: ''
  };
}
