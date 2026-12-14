/* Smart Replica 3.0 — Faithful Clean Vector SVG Renderer & A4 Sheet Planner */
import { computePageBoardPlacements, sheetDimensionsMm } from './preview.js';
import { applySafeSpacing } from './smart_replica_spacing.js';

export const REPLICA_BOARD_GRID_SIZES = {
  '1/1': [1, 1],
  '1/2': [1, 2],
  '1/3': [1, 3],
  '1/4': [2, 2],
  '1/8': [2, 4],
  '1/9': [3, 3],
  '1/20': [4, 5]
};

const rEsc = s => String(s ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]));

function fontStack(family) {
  if (family === 'serif') return "'DejaVu Serif',Georgia,serif";
  if (family === 'display') return "'Arial Black','Impact','DejaVu Sans',sans-serif";
  return "'DejaVu Sans','Arial',sans-serif";
}

function wrapTextLinesForBox(rawText, boxW, boxH, fontPx, uppercase = false) {
  const txt = (uppercase ? String(rawText || '').toUpperCase() : String(rawText || '')).trim();
  if (!txt) return [''];
  const avgCharW = fontPx * 0.56;
  const maxChars = Math.max(2, Math.floor((boxW * 0.94) / Math.max(4, avgCharW)));
  const maxLines = Math.max(1, Math.floor((boxH * 0.96) / (fontPx * 1.12)));

  const out = [];
  for (const para of txt.split(/\r?\n/)) {
    const words = para.trim().split(/\s+/).filter(Boolean);
    if (!words.length) continue;
    let cur = '';
    for (const word of words) {
      if (!cur) {
        cur = word;
      } else if ((cur.length + 1 + word.length) <= maxChars) {
        cur += ' ' + word;
      } else {
        out.push(cur);
        cur = word;
      }
    }
    if (cur) out.push(cur);
  }
  if (out.length <= maxLines) return out.length ? out : [''];
  const trimmed = out.slice(0, maxLines);
  const tail = out.slice(maxLines).join(' ');
  trimmed[maxLines - 1] = `${trimmed[maxLines - 1]} ${tail}`.trim();
  return trimmed;
}

function gradientVectorAttrs(angleDeg = 90) {
  const rad = ((Number(angleDeg) || 90) * Math.PI) / 180;
  const dx = Math.cos(rad);
  const dy = Math.sin(rad);
  const x1 = (0.5 - dx * 0.5).toFixed(3);
  const y1 = (0.5 - dy * 0.5).toFixed(3);
  const x2 = (0.5 + dx * 0.5).toFixed(3);
  const y2 = (0.5 + dy * 0.5).toFixed(3);
  return `x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"`;
}

export function renderBlueprintSvg(rawBlueprint, options = {}) {
  const {
    interactive = false,
    selectedElementId = '',
    cropDataUrls = {},
    enforceSafeSpacing = true
  } = options;

  const bp = enforceSafeSpacing ? applySafeSpacing(rawBlueprint) : rawBlueprint;
  const isPortrait = bp.orientation === 'portrait';
  const W = isPortrait ? 705 : 1000;
  const H = isPortrait ? 1000 : 705;

  const bg = bp.background || { type: 'solid', color: '#FFFFFF' };
  const hasGrad = bg.type === 'gradient' && bg.color2 && bg.color2 !== bg.color;
  const defsSvg = hasGrad
    ? `<defs><linearGradient id="sr_bg_grad" ${gradientVectorAttrs(bg.angle)}><stop offset="0%" stop-color="${rEsc(bg.color)}"/><stop offset="100%" stop-color="${rEsc(bg.color2)}"/></linearGradient></defs>`
    : '';
  const bgSvg = `<rect width="${W}" height="${H}" fill="${hasGrad ? 'url(#sr_bg_grad)' : rEsc(bg.color || '#FFFFFF')}"/>`;

  const panelsSvg = (bp.panels || []).map(p => {
    const px = (p.x * W).toFixed(1);
    const py = (p.y * H).toFixed(1);
    const pw = (p.w * W).toFixed(1);
    const ph = (p.h * H).toFixed(1);
    const rx = p.rx ? ` rx="${Number(p.rx).toFixed(1)}"` : '';
    const stroke = p.strokeColor && p.strokeWidth > 0
      ? ` stroke="${rEsc(p.strokeColor)}" stroke-width="${Number(p.strokeWidth).toFixed(1)}"`
      : '';
    return `<rect data-panel-id="${rEsc(p.id)}" x="${px}" y="${py}" width="${pw}" height="${ph}"${rx} fill="${rEsc(p.fillColor || '#FFFFFF')}"${stroke}/>`;
  }).join('');

  const shapesSvg = (bp.shapes || []).map(s => {
    const sx = s.x * W, sy = s.y * H, sw = s.w * W, sh = s.h * H;
    const fill = s.fillColor ? rEsc(s.fillColor) : 'none';
    const stroke = s.strokeColor && s.strokeWidth > 0
      ? ` stroke="${rEsc(s.strokeColor)}" stroke-width="${Number(s.strokeWidth).toFixed(1)}"`
      : '';
    if (s.kind === 'circle') {
      const r = Math.min(sw, sh) * 0.5;
      return `<circle cx="${(sx + sw * 0.5).toFixed(1)}" cy="${(sy + sh * 0.5).toFixed(1)}" r="${r.toFixed(1)}" fill="${fill}"${stroke}/>`;
    }
    if (s.kind === 'ellipse') {
      return `<ellipse cx="${(sx + sw * 0.5).toFixed(1)}" cy="${(sy + sh * 0.5).toFixed(1)}" rx="${(sw * 0.5).toFixed(1)}" ry="${(sh * 0.5).toFixed(1)}" fill="${fill}"${stroke}/>`;
    }
    const rx = s.rx ? ` rx="${Number(s.rx).toFixed(1)}"` : '';
    return `<rect x="${sx.toFixed(1)}" y="${sy.toFixed(1)}" width="${sw.toFixed(1)}" height="${sh.toFixed(1)}"${rx} fill="${fill}"${stroke}/>`;
  }).join('');

  // Render strictly isolated non-text graphic/logo crops (never full poster photo underneath text)
  const cropsSvg = (bp.artworkCrops || []).map(c => {
    if (c.keepInReconstruction === false) return '';
    const href = cropDataUrls[c.id] || c.croppedDataUrl || '';
    if (!href) return '';
    return `<image data-crop-id="${rEsc(c.id)}" href="${href}" x="${(c.x * W).toFixed(1)}" y="${(c.y * H).toFixed(1)}" width="${(c.w * W).toFixed(1)}" height="${(c.h * H).toFixed(1)}" preserveAspectRatio="xMidYMid meet"/>`;
  }).join('');

  const dividersSvg = (bp.dividers || []).map(d =>
    `<line x1="${(d.x1 * W).toFixed(1)}" y1="${(d.y1 * H).toFixed(1)}" x2="${(d.x2 * W).toFixed(1)}" y2="${(d.y2 * H).toFixed(1)}" stroke="${rEsc(d.color || '#111111')}" stroke-width="${Number(d.width || 6).toFixed(1)}"/>`
  ).join('');

  const bordersSvg = (bp.borders || []).map(b => {
    const rx = b.rx ? ` rx="${Number(b.rx).toFixed(1)}"` : '';
    return `<rect x="${(b.x * W).toFixed(1)}" y="${(b.y * H).toFixed(1)}" width="${(b.w * W).toFixed(1)}" height="${(b.h * H).toFixed(1)}"${rx} fill="none" stroke="${rEsc(b.strokeColor || '#111111')}" stroke-width="${Number(b.strokeWidth || 8).toFixed(1)}"/>`;
  }).join('');

  const elementsSvg = (bp.elements || []).map(el => {
    if (el.visible === false) return '';
    const bx = el.x * W;
    const by = el.y * H;
    const bw = Math.max(W * 0.05, el.w * W);
    const bh = Math.max(H * 0.025, el.h * H);
    const fontPx = Math.max(10, Math.round(((el.fontSizePct || 5) / 100) * H));
    const lines = wrapTextLinesForBox(el.text, bw, bh, fontPx, el.uppercase);
    const lineHeight = fontPx * 1.14;
    const totalTextH = lines.length * lineHeight;
    const startBaseline = by + Math.max(fontPx * 0.85, (bh - totalTextH) * 0.5 + fontPx * 0.82);

    const anchor = el.align === 'left' ? 'start' : el.align === 'right' ? 'end' : 'middle';
    const tx = el.align === 'left' ? bx + 4 : el.align === 'right' ? bx + bw - 4 : bx + bw * 0.5;
    const fam = fontStack(el.fontFamily);
    const wt = rEsc(el.fontWeight || '800');
    const fill = rEsc(el.textColor || '#111111');

    const pillBg = el.bgFillColor
      ? `<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="6" fill="${rEsc(el.bgFillColor)}"/>`
      : '';

    const textLinesSvg = lines.map((line, idx) => {
      const ly = startBaseline + idx * lineHeight;
      return `<text x="${tx.toFixed(1)}" y="${ly.toFixed(1)}" text-anchor="${anchor}" font-family="${fam}" font-size="${fontPx}" font-weight="${wt}" fill="${fill}">${rEsc(line)}</text>`;
    }).join('');

    if (!interactive) {
      return `${pillBg}${textLinesSvg}`;
    }

    const isSel = el.id === selectedElementId;
    const strokeCol = isSel ? '#F0B91E' : (el.uncertain ? '#F59E0B' : 'rgba(59,130,246,0.42)');
    const strokeW = isSel ? 3 : 1.5;
    const dash = isSel ? '' : ' stroke-dasharray="5 3"';
    const uncertainPill = el.uncertain
      ? `<g data-uncertain-badge="${rEsc(el.id)}"><rect x="${Math.max(4, bx + bw - 22).toFixed(1)}" y="${Math.max(4, by - 8).toFixed(1)}" width="22" height="18" rx="9" fill="#F59E0B"/><text x="${Math.max(15, bx + bw - 11).toFixed(1)}" y="${Math.max(17, by + 5).toFixed(1)}" text-anchor="middle" font-family="sans-serif" font-size="12" font-weight="900" fill="#090E18">?</text></g>`
      : '';
    const resizeHandle = isSel
      ? `<rect data-resize-handle="${rEsc(el.id)}" x="${(bx + bw - 15).toFixed(1)}" y="${(by + bh - 15).toFixed(1)}" width="16" height="16" rx="3" fill="#F0B91E" stroke="#0C1B36" stroke-width="2" style="cursor:nwse-resize;"/>`
      : '';

    return `<g data-layer-id="${rEsc(el.id)}" style="cursor:move;">
      ${pillBg}
      ${textLinesSvg}
      <rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" fill="transparent" stroke="${strokeCol}" stroke-width="${strokeW}"${dash} rx="3"/>
      ${uncertainPill}
      ${resizeHandle}
    </g>`;
  }).join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${defsSvg}${bgSvg}${panelsSvg}${shapesSvg}${cropsSvg}${dividersSvg}${bordersSvg}${elementsSvg}</svg>`;
}

export function buildReplicaSheetPlanV3({ svg, boardSize = '1/1', orientation = 'portrait', copies = 1 }) {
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
