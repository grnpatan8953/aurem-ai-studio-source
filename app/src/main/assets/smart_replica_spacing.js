/* Smart Replica 3.0 — Automatic Safe-Spacing & Typography Fit Engine */
import { normalizeBlueprintV3 } from './smart_replica_blueprint.js';

function estimateTextLineCount(text, boxW, fontSizePct, isPortrait = true, uppercase = false) {
  const raw = String(text || '');
  const display = uppercase ? raw.toUpperCase() : raw;
  if (!display.trim()) return { lines: 1, maxLineChars: 1 };
  const aspectRatio = isPortrait ? 0.705 : 1.418;
  // Approximate char glyph width fraction vs board width
  const charWInBoardNorm = (fontSizePct / 100) * 0.56 / aspectRatio;
  const maxCharsPerLine = Math.max(2, Math.floor((boxW * 0.92) / Math.max(0.008, charWInBoardNorm)));
  const explicitLines = display.split(/\r?\n/);
  let totalLines = 0;
  let maxLen = 1;
  for (const para of explicitLines) {
    const words = para.trim().split(/\s+/).filter(Boolean);
    if (!words.length) {
      totalLines += 1;
      continue;
    }
    let curLen = 0;
    for (const w of words) {
      maxLen = Math.max(maxLen, w.length);
      if (curLen === 0) {
        curLen = w.length;
      } else if (curLen + 1 + w.length <= maxCharsPerLine) {
        curLen += 1 + w.length;
      } else {
        totalLines += 1;
        curLen = w.length;
      }
    }
    totalLines += 1;
  }
  return { lines: Math.max(1, totalLines), maxLineChars: maxLen, maxCharsPerLine };
}

export function fitFontSizeToBox(el, boxW, boxH, isPortrait = true) {
  let font = Math.max(1.5, Math.min(30, Number(el.fontSizePct || 5)));
  const raw = String(el.text || '').trim();
  if (!raw) return font;

  const aspectRatio = isPortrait ? 0.705 : 1.418;
  const minFont = el.role === 'footer' || el.role === 'size_qty' ? 1.5 : 1.8;

  for (let iter = 0; iter < 18; iter++) {
    const est = estimateTextLineCount(raw, boxW, font, isPortrait, el.uppercase);
    const charW = (font / 100) * 0.58 / aspectRatio;
    const neededLongWordW = est.maxLineChars * charW;
    const neededH = est.lines * (font / 100) * 1.18;
    const fitsW = neededLongWordW <= boxW * 0.94 || est.lines <= Math.max(1, Math.floor((boxH * 0.94) / ((font / 100) * 1.18)));
    const fitsH = neededH <= boxH * 0.96;
    if (fitsW && fitsH) break;
    font = Math.max(minFont, Number((font * 0.9).toFixed(2)));
    if (font <= minFont) break;
  }
  return font;
}

function resolveContainerBounds(el, blueprint, outerMargin) {
  let minX = outerMargin.left;
  let maxX = 1 - outerMargin.right;
  let minY = outerMargin.top;
  let maxY = 1 - outerMargin.bottom;

  // Bind element inside its panel if panelId matches or center point falls inside a panel
  const panels = blueprint.panels || [];
  let panel = el.panelId ? panels.find(p => p.id === el.panelId) : null;
  if (!panel && panels.length > 0) {
    const cx = el.x + el.w * 0.5;
    const cy = el.y + el.h * 0.5;
    panel = panels.find(p => cx >= p.x && cx <= p.x + p.w && cy >= p.y && cy <= p.y + p.h) || null;
  }
  if (panel) {
    const padX = 0.022;
    const padY = 0.018;
    minX = Math.max(minX, panel.x + padX);
    maxX = Math.min(maxX, panel.x + panel.w - padX);
    minY = Math.max(minY, panel.y + padY);
    maxY = Math.min(maxY, panel.y + panel.h - padY);
  }

  // Enforce clearance from horizontal and vertical dividers
  const divPad = 0.014;
  const cx = el.x + el.w * 0.5;
  const cy = el.y + el.h * 0.5;
  for (const d of blueprint.dividers || []) {
    const isVertical = Math.abs(d.x1 - d.x2) < 0.03 && Math.abs(d.y2 - d.y1) > 0.12;
    const isHorizontal = Math.abs(d.y1 - d.y2) < 0.03 && Math.abs(d.x2 - d.x1) > 0.12;
    const yLo = Math.min(d.y1, d.y2), yHi = Math.max(d.y1, d.y2);
    const xLo = Math.min(d.x1, d.x2), xHi = Math.max(d.x1, d.x2);

    if (isVertical && cy >= yLo && cy <= yHi) {
      const dx = (d.x1 + d.x2) * 0.5;
      if (cx < dx && el.x + el.w > dx - divPad && el.x < dx - 0.05) {
        maxX = Math.min(maxX, dx - divPad);
      } else if (cx >= dx && el.x < dx + divPad && el.x + el.w > dx + 0.05) {
        minX = Math.max(minX, dx + divPad);
      }
    } else if (isHorizontal && cx >= xLo && cx <= xHi) {
      const dy = (d.y1 + d.y2) * 0.5;
      if (cy < dy && el.y + el.h > dy - divPad) {
        maxY = Math.min(maxY, dy - divPad);
      } else if (cy >= dy && el.y < dy + divPad) {
        minY = Math.max(minY, dy + divPad);
      }
    }
  }

  if (maxX - minX < 0.08) {
    minX = outerMargin.left;
    maxX = 1 - outerMargin.right;
  }
  if (maxY - minY < 0.05) {
    minY = outerMargin.top;
    maxY = 1 - outerMargin.bottom;
  }
  return { minX, maxX, minY, maxY };
}

function horizontalOverlapRatio(a, b) {
  const overlap = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  if (overlap <= 0) return 0;
  return overlap / Math.max(0.01, Math.min(a.w, b.w));
}

export function applySafeSpacing(rawBlueprint, options = {}) {
  const bp = normalizeBlueprintV3(rawBlueprint);
  const isPortrait = bp.orientation === 'portrait';
  const borderPad = clampBoardInset(bp.borders);

  const spaced = bp.elements.map(rawEl => {
    if (rawEl.visible === false) return { ...rawEl };
    const el = { ...rawEl };
    const bounds = resolveContainerBounds(el, bp, borderPad);
    el.w = Math.min(el.w, Math.max(0.06, bounds.maxX - bounds.minX));
    el.h = Math.min(el.h, Math.max(0.025, bounds.maxY - bounds.minY));
    el.x = Math.max(bounds.minX, Math.min(bounds.maxX - el.w, el.x));
    el.y = Math.max(bounds.minY, Math.min(bounds.maxY - el.h, el.y));
    el.fontSizePct = fitFontSizeToBox(el, el.w, el.h, isPortrait);
    el._bounds = bounds;
    return el;
  });

  // Resolve vertical overlaps among elements sharing horizontal span & panel
  const minGap = options.minGap ?? 0.01;
  const visible = spaced.filter(e => e.visible !== false).sort((a, b) => a.y - b.y);
  for (let i = 1; i < visible.length; i++) {
    const cur = visible[i];
    for (let j = 0; j < i; j++) {
      const prev = visible[j];
      if (prev.panelId && cur.panelId && prev.panelId !== cur.panelId) continue;
      if (horizontalOverlapRatio(prev, cur) < 0.25) continue;
      const neededTop = prev.y + prev.h + minGap;
      if (cur.y < neededTop) {
        const bounds = cur._bounds;
        const maxBottom = bounds.maxY;
        if (neededTop + cur.h <= maxBottom) {
          cur.y = neededTop;
        } else {
          // Compact height cleanly while staying inside bounds and refitting font
          const availH = Math.max(0.028, maxBottom - neededTop);
          if (availH >= 0.032) {
            cur.y = neededTop;
            cur.h = availH;
            cur.fontSizePct = fitFontSizeToBox(cur, cur.w, cur.h, isPortrait);
          } else {
            cur.y = Math.max(bounds.minY, maxBottom - cur.h);
          }
        }
      }
    }
  }

  for (const el of spaced) {
    delete el._bounds;
  }

  return {
    ...bp,
    elements: spaced
  };
}

function clampBoardInset(borders = []) {
  let left = 0.035;
  let right = 0.035;
  let top = 0.032;
  let bottom = 0.032;
  for (const b of borders) {
    const strokeInset = Math.max(0.012, ((Number(b.strokeWidth) || 8) / 1000) * 1.4);
    left = Math.max(left, (b.x || 0) + strokeInset + 0.012);
    right = Math.max(right, 1 - ((b.x || 0) + (b.w || 1)) + strokeInset + 0.012);
    top = Math.max(top, (b.y || 0) + strokeInset + 0.012);
    bottom = Math.max(bottom, 1 - ((b.y || 0) + (b.h || 1)) + strokeInset + 0.012);
  }
  return {
    left: Math.min(0.12, left),
    right: Math.min(0.12, right),
    top: Math.min(0.12, top),
    bottom: Math.min(0.12, bottom)
  };
}
