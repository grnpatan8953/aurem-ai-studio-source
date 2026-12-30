/* ============================================================================
 * AUREM — Shared Table-Aware OCR Parser (Offer Manager & FILE TO BOARDS)
 * ----------------------------------------------------------------------------
 * Uses ML Kit bounding boxes & element/line coordinates to reconstruct tables
 * dynamically regardless of fragment arrival order, wrapped headers (e.g.
 * "NEW" / "SP"), reordered columns, Excel toolbars, banners, or screen photos.
 * Zero hardcoded coordinates; reuses existing parseOfferInstruction() rules.
 * ============================================================================ */

import { cleanProductCode, parseOfferInstruction } from './offer_manager_helpers.js';
import { parseMoneyCents, money } from './core.js';

const HEADER_RULES = [
  { key: 'name', exact: ['ITEM NAME', 'ITEMNAME', 'PRODUCT NAME', 'DESCRIPTION', 'ITEM DESCRIPTION', 'PARTICULARS', 'PRODUCT'], words: ['ITEM', 'PRODUCT', 'NAME', 'DESCRIPTION', 'PARTICULARS'] },
  { key: 'code', exact: ['CODE', 'ITEM CODE', 'ITEMCODE', 'BANSAL CODE', 'BANSAL ITEM CODE', 'PRODUCT CODE', 'SKU', 'BARCODE', 'EAN', 'ART NO', 'ARTICLE CODE'], words: ['CODE', 'SKU', 'BARCODE', 'EAN'] },
  { key: 'cost', exact: ['COST', 'UNIT COST', 'PUR RATE', 'PURCHASE RATE', 'LANDED COST', 'CP', 'COST PRICE'], words: ['COST'] },
  { key: 'mrp', exact: ['MRP', 'M R P', 'MAX RETAIL PRICE', 'MAXIMUM RETAIL PRICE'], words: ['MRP'] },
  { key: 'sp', exact: ['NEW SP', 'SP', 'S P', 'RETAIL', 'RETAIL PRICE', 'NEW RETAIL', 'SELLING PRICE', 'SELLING RATE', 'SALE PRICE', 'SALE RATE', 'OFFER PRICE', 'NEW RATE', 'PRICE', 'RATE'], words: ['SP', 'RETAIL', 'SELLING', 'SALE', 'PRICE', 'RATE'] },
  { key: 'offer', exact: ['OFFER', 'OFFER DETAIL', 'OFFER DETAILS', 'OFFER RULE', 'SCHEME', 'PROMO', 'DISCOUNT', 'DISC'], words: ['OFFER', 'SCHEME', 'PROMO', 'DISCOUNT', 'DISC'] },
  { key: 'serial', exact: ['SR', 'SR NO', 'S NO', 'SL NO', 'SERIAL'], words: ['SR', 'SL', 'SERIAL'] }
];

const HEADER_STOP_TOKENS = new Set(['V', '▾', '▼', '▲', '▽', '|', '│', '┃', '•', '·']);
const STANDALONE_PRICE_RE = /^(?:₹|RS\.?\s*|INR\s*)?\d{1,6}(?:,\d{3})*(?:\.\d{1,2})?\s*(?:\/-)?$/i;
const DATE_ONLY_RE = /^\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}$/;
const PURE_ALPHA_RE = /^[A-Za-z]+$/;
const EXCEL_COL_LETTERS_RE = /^[A-Z]$/;
const TOOLBAR_NOISE_RE = /^(?:CALIBRI|ARIAL|WRAP\s*TEXT|GENERAL|FORMAT\s*CONVERSION|ORIENTATION|MERGE(?:\s*&\s*CENTER)?|PASTE|COPY|CUT|BOLD|ITALIC|AUTO\s*SUM|SORT\s*&\s*FILTER|CONDITIONAL|FX|INSERT|DELETE|HOME|PAGE\s*LAYOUT|FORMULAS|DATA|REVIEW|VIEW)$/i;
const OFFER_KEYWORD_RE = /\b(BUY\s+\d{1,3}\s+GET\s+\d{1,3}(?:\s+FREE)?|B\s*\d{1,3}\s*G\s*\d{1,3}|OFF|DISC(?:OUNT)?|FREE)\b|%/i;

function normHeaderText(raw) {
  return String(raw ?? '')
    .toUpperCase()
    .replace(/[._\-\/:()\[\]|│┃▾▼▲]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanCellEdge(raw) {
  return String(raw ?? '')
    .replace(/^[\s|│┃]+|[\s|│┃▾▼▲]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function boxObj(rawBox) {
  if (Array.isArray(rawBox) && rawBox.length === 4) {
    const [l, t, r, b] = rawBox.map(Number);
    if ([l, t, r, b].every(Number.isFinite)) {
      return { l, t, r, b, w: Math.max(1, r - l), h: Math.max(1, b - t), cx: (l + r) / 2, cy: (t + b) / 2 };
    }
  }
  if (rawBox && typeof rawBox === 'object') {
    const l = Number(rawBox.left ?? rawBox.l);
    const t = Number(rawBox.top ?? rawBox.t);
    const r = Number(rawBox.right ?? rawBox.r);
    const b = Number(rawBox.bottom ?? rawBox.b);
    if ([l, t, r, b].every(Number.isFinite)) {
      return { l, t, r, b, w: Math.max(1, r - l), h: Math.max(1, b - t), cx: (l + r) / 2, cy: (t + b) / 2 };
    }
  }
  return null;
}

function median(nums, fallback = 18) {
  const arr = nums.filter(n => Number.isFinite(n) && n > 0).sort((a, b) => a - b);
  if (!arr.length) return fallback;
  const mid = Math.floor(arr.length / 2);
  return arr.length % 2 ? arr[mid] : (arr[mid - 1] + arr[mid]) / 2;
}

function isStandalonePriceText(raw) {
  const s = cleanCellEdge(raw);
  if (!s) return false;
  return STANDALONE_PRICE_RE.test(s);
}

function parsePositivePriceText(raw) {
  const cleaned = cleanCellEdge(raw)
    .replace(/^[₹]|^(?:RS\.?|INR)\s*/gi, '')
    .replace(/\/-$/g, '')
    .replace(/,/g, '')
    .trim();
  if (!cleaned || !/^\d+(?:\.\d{1,2})?$/.test(cleaned)) return '';
  const cents = parseMoneyCents(cleaned);
  if (cents === null || cents <= 0) return '';
  return money(cents);
}

function extractCodeFromCell(raw) {
  const s = cleanCellEdge(raw).replace(/^'+/, '');
  if (!s) return '';
  // Reject pure alphabetic words / product names immediately
  if (/[A-Za-z]/.test(s)) return '';
  const compact = s.replace(/\s+/g, '');
  if (/^\d{5,14}(?:\.0+)?$/.test(compact)) {
    return cleanProductCode(compact);
  }
  return '';
}

function classifyHeaderText(raw) {
  const h = normHeaderText(raw);
  if (!h || h.length > 28) return '';
  if (TOOLBAR_NOISE_RE.test(h)) return '';
  // Never confuse "NEW RETAIL" with "RETAIL" only? Actually in OCR tables NEW SP / NEW RETAIL IS the SP column!
  for (const rule of HEADER_RULES) {
    if (rule.exact.includes(h)) return rule.key;
  }
  return '';
}

function isHeaderPair(topNorm, botNorm) {
  const joined = `${topNorm} ${botNorm}`.replace(/\s+/g, ' ').trim();
  return classifyHeaderText(joined);
}

function extractTokensFromLayout(layout) {
  const tokens = [];
  const blocks = Array.isArray(layout?.blocks) ? layout.blocks : [];
  for (const block of blocks) {
    const lines = Array.isArray(block?.lines) ? block.lines : [];
    for (const line of lines) {
      const elements = Array.isArray(line?.elements) ? line.elements : [];
      const lineBox = boxObj(line?.box);
      const lineText = cleanCellEdge(line?.text);
      if (!lineText) continue;

      // Split into element tokens when ML Kit gave separate elements with big horizontal gaps
      // (ML Kit sometimes merges two adjacent table cells like "002004658 1400" into one line).
      if (elements.length >= 2) {
        const validEls = elements
          .map(el => ({ text: cleanCellEdge(el?.text), box: boxObj(el?.box) }))
          .filter(el => el.text && el.box && !HEADER_STOP_TOKENS.has(el.text));
        if (validEls.length) {
          validEls.sort((a, b) => a.box.l - b.box.l);
          const avgH = median(validEls.map(e => e.box.h), lineBox?.h || 18);
          let cur = { text: validEls[0].text, l: validEls[0].box.l, t: validEls[0].box.t, r: validEls[0].box.r, b: validEls[0].box.b };
          const pushCur = () => {
            const cleaned = cleanCellEdge(cur.text);
            if (!cleaned || HEADER_STOP_TOKENS.has(cleaned)) return;
            tokens.push({
              text: cleaned,
              box: {
                l: cur.l, t: cur.t, r: cur.r, b: cur.b,
                w: Math.max(1, cur.r - cur.l), h: Math.max(1, cur.b - cur.t),
                cx: (cur.l + cur.r) / 2, cy: (cur.t + cur.b) / 2
              }
            });
          };
          for (let i = 1; i < validEls.length; i++) {
            const el = validEls[i];
            const gap = el.box.l - cur.r;
            // Split if clear table-column whitespace gap OR if a numeric code/price sits far from text
            const isCodeOrPriceBoundary = (
              (extractCodeFromCell(el.text) && !extractCodeFromCell(cur.text) && gap > avgH * 0.45) ||
              (isStandalonePriceText(el.text) && isStandalonePriceText(cur.text) && gap > avgH * 0.5) ||
              (extractCodeFromCell(cur.text) && isStandalonePriceText(el.text) && gap > avgH * 0.45)
            );
            if (gap > avgH * 1.15 || isCodeOrPriceBoundary) {
              pushCur();
              cur = { text: el.text, l: el.box.l, t: el.box.t, r: el.box.r, b: el.box.b };
            } else {
              cur.text += ' ' + el.text;
              cur.l = Math.min(cur.l, el.box.l);
              cur.t = Math.min(cur.t, el.box.t);
              cur.r = Math.max(cur.r, el.box.r);
              cur.b = Math.max(cur.b, el.box.b);
            }
          }
          pushCur();
          continue;
        }
      }

      if (lineBox) {
        tokens.push({ text: lineText, box: lineBox });
      }
    }
  }
  return tokens;
}

function clusterRows(tokens, rowTol) {
  const sorted = [...tokens].sort((a, b) => a.box.cy - b.box.cy || a.box.l - b.box.l);
  const rows = [];
  for (const tok of sorted) {
    let bestRow = null;
    let bestDist = Infinity;
    for (const row of rows) {
      const dist = Math.abs(tok.box.cy - row.cy);
      if (dist <= rowTol && dist < bestDist) {
        bestDist = dist;
        bestRow = row;
      }
    }
    if (bestRow) {
      bestRow.tokens.push(tok);
      // Running average centerY keeps horizontal alignment robust on multi-column rows
      bestRow.cy = bestRow.tokens.reduce((s, x) => s + x.box.cy, 0) / bestRow.tokens.length;
      bestRow.top = Math.min(bestRow.top, tok.box.t);
      bestRow.bottom = Math.max(bestRow.bottom, tok.box.b);
    } else {
      rows.push({
        cy: tok.box.cy,
        top: tok.box.t,
        bottom: tok.box.b,
        tokens: [tok]
      });
    }
  }
  for (const row of rows) {
    row.tokens.sort((a, b) => a.box.l - b.box.l);
  }
  rows.sort((a, b) => a.cy - b.cy);
  return rows;
}

function findHeaderBands(rows, medH) {
  let best = null;

  const tryEvaluate = (rowIdx, consumeNextRow = false) => {
    const baseRow = rows[rowIdx];
    const nextRow = consumeNextRow ? rows[rowIdx + 1] : null;
    const cols = [];
    const usedNext = new Set();

    // Check pairs inside baseRow and vertically adjacent wrapped header lines in nextRow
    for (const tok of baseRow.tokens) {
      const topNorm = normHeaderText(tok.text);
      if (!topNorm || HEADER_STOP_TOKENS.has(topNorm) || EXCEL_COL_LETTERS_RE.test(topNorm) || TOOLBAR_NOISE_RE.test(topNorm)) continue;

      let key = '';
      let box = { ...tok.box };
      let label = tok.text;

      if (nextRow && (nextRow.cy - baseRow.cy) <= medH * 2.2) {
        // Look for a wrapped second line right below this token (e.g. "NEW" above "SP")
        const matchIdx = nextRow.tokens.findIndex((nt, ni) => {
          if (usedNext.has(ni)) return false;
          const horizOverlap = Math.min(tok.box.r, nt.box.r) - Math.max(tok.box.l, nt.box.l);
          const nearCenter = Math.abs(nt.box.cx - tok.box.cx) <= Math.max(medH * 2.2, tok.box.w * 0.9);
          return horizOverlap > -medH * 0.6 || nearCenter;
        });
        if (matchIdx >= 0) {
          const nt = nextRow.tokens[matchIdx];
          const botNorm = normHeaderText(nt.text);
          const pairedKey = isHeaderPair(topNorm, botNorm);
          if (pairedKey) {
            key = pairedKey;
            usedNext.add(matchIdx);
            label = `${tok.text} ${nt.text}`;
            box = {
              l: Math.min(tok.box.l, nt.box.l),
              t: Math.min(tok.box.t, nt.box.t),
              r: Math.max(tok.box.r, nt.box.r),
              b: Math.max(tok.box.b, nt.box.b)
            };
            box.w = Math.max(1, box.r - box.l);
            box.h = Math.max(1, box.b - box.t);
            box.cx = (box.l + box.r) / 2;
            box.cy = (box.t + box.b) / 2;
          }
        }
      }

      if (!key) key = classifyHeaderText(tok.text);
      if (key) {
        // Avoid duplicating the same column key twice unless one is stronger
        const existingIdx = cols.findIndex(c => c.key === key);
        if (existingIdx >= 0) continue;
        cols.push({ key, label, box });
      }
    }

    // Also pick up single-line headers that landed on nextRow when baseRow started a wrapped header
    if (nextRow && usedNext.size > 0) {
      nextRow.tokens.forEach((nt, ni) => {
        if (usedNext.has(ni)) return;
        const k = classifyHeaderText(nt.text);
        if (k && !cols.some(c => c.key === k)) {
          cols.push({ key: k, label: nt.text, box: { ...nt.box } });
          usedNext.add(ni);
        }
      });
    }

    const coreCount = cols.filter(c => c.key !== 'serial').length;
    const hasAnchor = cols.some(c => ['code', 'name', 'sp', 'mrp', 'offer'].includes(c.key));
    if (coreCount < 2 || !hasAnchor) return;

    // Score prefers rows with CODE + NAME + SP/MRP/OFFER and penalizes Excel toolbar rows
    let score = coreCount * 10;
    if (cols.some(c => c.key === 'code')) score += 12;
    if (cols.some(c => c.key === 'name')) score += 8;
    if (cols.some(c => c.key === 'sp')) score += 8;
    if (cols.some(c => c.key === 'mrp')) score += 6;
    if (cols.some(c => c.key === 'offer')) score += 6;
    if (cols.some(c => c.key === 'cost')) score += 4;
    if (usedNext.size > 0) score += 4;
    // Penalize rows containing many toolbar words
    const toolbarHits = baseRow.tokens.filter(t => TOOLBAR_NOISE_RE.test(normHeaderText(t.text))).length;
    score -= toolbarHits * 15;

    // Also compute bottom Y of the consumed header band
    const bottomY = (nextRow && usedNext.size > 0) ? Math.max(baseRow.bottom, nextRow.bottom) : baseRow.bottom;
    const endRowIdx = (nextRow && usedNext.size > 0) ? rowIdx + 1 : rowIdx;

    if (!best || score > best.score) {
      best = {
        score,
        startRowIdx: rowIdx,
        endRowIdx,
        headerBottomY: bottomY,
        columns: cols.sort((a, b) => a.box.cx - b.box.cx)
      };
    }
  };

  const scanLimit = Math.min(rows.length, 18);
  for (let i = 0; i < scanLimit; i++) {
    tryEvaluate(i, false);
    if (i + 1 < rows.length) tryEvaluate(i, true);
  }
  return best;
}

function buildColumnBands(columns, dataTokens, layoutWidth) {
  // Refine each column center slightly using actual data tokens that clearly match column types
  // (e.g. a left-aligned ITEM NAME column whose header is centered inside a wide cell!).
  const sortedCols = [...columns].sort((a, b) => a.box.cx - b.box.cx);
  const maxW = Math.max(layoutWidth || 0, ...sortedCols.map(c => c.box.r), ...dataTokens.map(t => t.box.r), 100);

  // Initial boundaries = midpoints between adjacent header box edges / centers
  const boundaries = sortedCols.map((col, idx) => {
    const prev = idx > 0 ? sortedCols[idx - 1] : null;
    const next = idx < sortedCols.length - 1 ? sortedCols[idx + 1] : null;
    const left = prev ? (prev.box.cx + col.box.cx) / 2 : 0;
    const right = next ? (col.box.cx + next.box.cx) / 2 : maxW * 1.05;
    return { ...col, left, right };
  });

  // Refine boundary between `name` and adjacent `code` (or other right neighbor) using
  // actual CODE x-left positions so left-aligned long product names inside a wide column
  // never spill into CODE, and CODE cells always stay strictly inside CODE!
  const codeBand = boundaries.find(b => b.key === 'code');
  if (codeBand) {
    const codeSamples = dataTokens.filter(t => extractCodeFromCell(t.text).length >= 6);
    if (codeSamples.length) {
      const codeLeft = Math.min(...codeSamples.map(t => t.box.l));
      const codeRight = Math.max(...codeSamples.map(t => t.box.r));
      const codeCenter = median(codeSamples.map(t => t.box.cx), codeBand.box.cx);
      const codeIdx = boundaries.indexOf(codeBand);
      codeBand.box.cx = codeCenter;
      if (codeIdx > 0) {
        const prev = boundaries[codeIdx - 1];
        const prevMaxRight = prev.key === 'name'
          ? Math.max(prev.box.r, codeLeft - Math.max(4, median(codeSamples.map(t => t.box.h), 16) * 0.25))
          : (prev.box.r + codeLeft) / 2;
        const cut = Math.min(codeLeft - 2, prevMaxRight);
        if (cut > prev.box.l) {
          prev.right = cut;
          codeBand.left = cut;
        }
      }
      if (codeIdx < boundaries.length - 1) {
        const next = boundaries[codeIdx + 1];
        const nextSamples = dataTokens.filter(t =>
          t.box.l > codeRight - 4 &&
          (next.key === 'mrp' || next.key === 'sp' || next.key === 'cost' ? isStandalonePriceText(t.text) : true)
        );
        const nextLeft = nextSamples.length
          ? Math.min(...nextSamples.filter(t => t.box.cx < (next.right + 40)).map(t => t.box.l))
          : next.box.l;
        if (Number.isFinite(nextLeft) && nextLeft > codeRight - 4) {
          const cut = (codeRight + Math.max(codeRight, nextLeft)) / 2;
          codeBand.right = cut;
          next.left = cut;
        }
      }
    }
  }

  return boundaries;
}

function assignColumn(tok, bands) {
  let best = null;
  let bestScore = Infinity;
  for (const band of bands) {
    if (tok.box.cx >= band.left && tok.box.cx < band.right) {
      return band.key;
    }
    const dist = tok.box.cx < band.left ? (band.left - tok.box.cx) : (tok.box.cx - band.right);
    if (dist < bestScore) {
      bestScore = dist;
      best = band.key;
    }
  }
  return best;
}

function isLikelyNoiseRow(cells, rawLineText) {
  const joined = cleanCellEdge(rawLineText);
  if (!joined) return true;
  if (DATE_ONLY_RE.test(joined)) return true;
  if (TOOLBAR_NOISE_RE.test(normHeaderText(joined))) return true;
  // Single Excel column header letter row (B, C, D, E, F, G, H, I)
  const toks = joined.split(/\s+/).filter(Boolean);
  if (toks.length >= 2 && toks.every(t => EXCEL_COL_LETTERS_RE.test(t) || /^\d{1,2}$/.test(t))) return true;
  // Repeated table header row
  const hHits = toks.filter(t => ['ITEM', 'NAME', 'CODE', 'MRP', 'RETAIL', 'NEW', 'SP', 'OFFER', 'COST'].includes(t.toUpperCase())).length;
  if (hHits >= 2 && !Object.values(cells).some(v => /\d{5,}/.test(v) || /\d{2,}/.test(v))) return true;
  // Pure footer total row
  if (/^(GRAND\s+)?TOTAL\b/i.test(joined) && !cells.code) return true;
  return false;
}

/**
 * Shared table-aware OCR parser converting ML Kit layout JSON (or plain text
 * fallback) into normalized product/offer items.
 */
export function parseOcrTablePayload(payload) {
  let layout = null;
  if (typeof payload === 'string') {
    const trimmed = payload.trim();
    if (trimmed.startsWith('{') && trimmed.includes('"blocks"')) {
      try { layout = JSON.parse(trimmed); } catch { layout = null; }
    }
  } else if (payload && typeof payload === 'object' && Array.isArray(payload.blocks)) {
    layout = payload;
  }

  // Fallback to conservative plain-text parsing ONLY when no bounding-box layout exists
  if (!layout || !Array.isArray(layout.blocks) || !layout.blocks.length) {
    const rawText = typeof payload === 'string' ? payload : String(payload?.text || '');
    return parsePlainTextOcrFallback(rawText);
  }

  const tokens = extractTokensFromLayout(layout);
  if (!tokens.length) {
    return { items: [], columns: [], headerDetected: false, detectedDate: '', rawRowCount: 0, warnings: ['No readable text detected in image.'] };
  }

  // Extract date from anywhere above header if present (e.g. "Patan Oil Rate 29-12-2026")
  const allText = tokens.map(t => t.text).join(' ');
  let detectedDate = '';
  const dm = allText.match(/\b(\d{1,2})[\/\-.](\d{1,2})[\/\-.](20\d{2})\b/);
  if (dm) {
    detectedDate = `${dm[3]}-${String(dm[2]).padStart(2, '0')}-${String(dm[1]).padStart(2, '0')}`;
  }

  const medH = median(tokens.map(t => t.box.h), 18);
  const rowTol = Math.max(8, medH * 0.65);
  const rows = clusterRows(tokens, rowTol);

  const header = findHeaderBands(rows, medH);
  if (!header) {
    return parseUnheadedLayoutFallback(rows, medH, detectedDate);
  }

  // Keep strictly rows BELOW the detected header band (ignores banners, titles, dates, Excel toolbar!)
  const dataRows = rows.slice(header.endRowIdx + 1).filter(r => r.cy > header.headerBottomY - medH * 0.15);
  const dataTokens = dataRows.flatMap(r => r.tokens);
  const bands = buildColumnBands(header.columns, dataTokens, Number(layout.width) || 0);

  const items = [];
  const warnings = [];
  const colKeys = bands.map(b => b.key);

  for (let ri = 0; ri < dataRows.length; ri++) {
    const row = dataRows[ri];
    const buckets = {};
    for (const tok of row.tokens) {
      const colKey = assignColumn(tok, bands);
      if (!colKey) continue;
      if (!buckets[colKey]) buckets[colKey] = [];
      buckets[colKey].push(tok);
    }

    const cells = {};
    for (const [k, list] of Object.entries(buckets)) {
      list.sort((a, b) => a.box.l - b.box.l);
      cells[k] = cleanCellEdge(list.map(x => x.text).join(' '));
    }

    const rawLineText = row.tokens.map(t => t.text).join(' ');
    if (isLikelyNoiseRow(cells, rawLineText)) continue;

    // Extract fields strictly from their column cells (never steal prices as names or names as codes!)
    const rawCode = cells.code || '';
    const code = extractCodeFromCell(rawCode);
    const rawName = cells.name || '';
    const nameClean = (!isStandalonePriceText(rawName) && !DATE_ONLY_RE.test(rawName)) ? rawName : '';
    const mrp = cells.mrp ? parsePositivePriceText(cells.mrp) : '';
    const retail = cells.sp ? parsePositivePriceText(cells.sp) : '';
    const cost = cells.cost ? parsePositivePriceText(cells.cost) : '';
    let offer = cells.offer ? cleanCellEdge(cells.offer) : '';

    // Skip rows that have zero valid product data (e.g. empty Excel grid borders or stray cursor symbol)
    if (!code && !nameClean && !retail && !offer && !mrp) continue;
    // Skip rows with only a lone price / number and no code, no name, no offer
    if (!code && !nameClean && !offer) continue;
    // Skip stray Excel column-letter / toolbar remnants with no code and no price/offer
    if (!code && !retail && !offer && !mrp) continue;

    // Validate offer text if present (only keep genuine offer instructions, never random text)
    if (offer) {
      const parsedOffer = parseOfferInstruction(offer);
      if (!parsedOffer.ok && !OFFER_KEYWORD_RE.test(offer)) {
        offer = '';
      }
    }

    // If table has an OFFER column with e.g. "61/- RS OFF", keep offer intact so shared engine calculates SP from Stock MRP.
    // Do NOT overwrite offer with `Offer ₹...` when an explicit offer instruction already exists!
    const finalOffer = offer || '';

    const reviewReasons = [];
    if (colKeys.includes('code') && !code) {
      reviewReasons.push(rawCode ? `Unclear CODE "${rawCode}"` : 'Missing product CODE');
    }
    if (!retail && !finalOffer) {
      reviewReasons.push('Missing selling price / offer instruction');
    }
    if (finalOffer) {
      const checkInstr = parseOfferInstruction(finalOffer);
      if (!checkInstr.ok) {
        reviewReasons.push(checkInstr.reason || `Check offer "${finalOffer}"`);
      }
    }
    if (!code && !nameClean) {
      reviewReasons.push('Missing product name');
    }

    const needsReview = reviewReasons.length > 0;
    items.push({
      itemKey: code ? `CODE:${code.toUpperCase()}` : `NAME:${nameClean.toUpperCase() || `ROW_${ri + 1}`}`,
      code,
      name: nameClean || code || `Row ${ri + 1}`,
      category: 'OCR TABLE',
      mrp,
      retail,
      cost,
      offer: finalOffer,
      sheetName: 'OCR Table',
      rowNumber: ri + 1,
      needsReview,
      reviewReason: reviewReasons.join(' · ')
    });
  }

  return {
    items,
    columns: colKeys,
    headerDetected: true,
    detectedDate,
    rawRowCount: dataRows.length,
    warnings
  };
}

function parseUnheadedLayoutFallback(rows, medH, detectedDate) {
  const items = [];
  for (let i = 0; i < rows.length; i++) {
    const toks = rows[i].tokens;
    const text = cleanCellEdge(toks.map(t => t.text).join(' '));
    if (!text || text.length < 4 || DATE_ONLY_RE.test(text) || TOOLBAR_NOISE_RE.test(normHeaderText(text))) continue;
    // Require a clear product code (5-14 digits) in unheaded mode so headings/prices never turn into junk rows
    const codeTok = toks.find(t => extractCodeFromCell(t.text).length >= 5);
    if (!codeTok) continue;
    const code = extractCodeFromCell(codeTok.text);
    const afterCode = toks.filter(t => t.box.l > codeTok.box.r - 2);
    const beforeCode = toks.filter(t => t.box.r < codeTok.box.l + 2 && !isStandalonePriceText(t.text));
    const name = cleanCellEdge(beforeCode.map(t => t.text).join(' '));
    const priceToks = afterCode.filter(t => isStandalonePriceText(t.text)).map(t => parsePositivePriceText(t.text)).filter(Boolean);
    const offerToks = afterCode.filter(t => OFFER_KEYWORD_RE.test(t.text));
    const offer = offerToks.length ? cleanCellEdge(offerToks.map(t => t.text).join(' ')) : '';
    let mrp = '';
    let retail = '';
    if (priceToks.length >= 2) {
      const a = Number(priceToks[priceToks.length - 2]);
      const b = Number(priceToks[priceToks.length - 1]);
      mrp = String(Math.max(a, b));
      retail = String(Math.min(a, b));
    } else if (priceToks.length === 1) {
      retail = priceToks[0];
    }
    const needsReview = !retail && !offer;
    items.push({
      itemKey: `CODE:${code.toUpperCase()}`,
      code,
      name: name || code,
      category: 'OCR TABLE',
      mrp,
      retail,
      cost: '',
      offer,
      sheetName: 'OCR Capture',
      rowNumber: i + 1,
      needsReview,
      reviewReason: needsReview ? 'No clear SP or offer rule detected next to CODE.' : ''
    });
  }
  return {
    items,
    columns: [],
    headerDetected: false,
    detectedDate,
    rawRowCount: rows.length,
    warnings: items.length ? ['Table header was not clearly detected — please verify extracted columns.'] : ['Could not detect a product table header in this image.']
  };
}

function parsePlainTextOcrFallback(rawText = '') {
  const lines = String(rawText || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const items = [];
  let detectedDate = '';
  const dm = String(rawText || '').match(/\b(\d{1,2})[\/\-.](\d{1,2})[\/\-.](20\d{2})\b/);
  if (dm) detectedDate = `${dm[3]}-${String(dm[2]).padStart(2, '0')}-${String(dm[1]).padStart(2, '0')}`;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.length < 4) continue;
    if (DATE_ONLY_RE.test(line) || TOOLBAR_NOISE_RE.test(normHeaderText(line))) continue;
    if (/^(?:SR\.?\s*NO|ITEM\s+NAME|PRODUCT|MRP|OFFER|TOTAL|PAGE|DATE|NEW\s+SP|CODE)\b/i.test(line) && !/\d{5,}/.test(line)) continue;
    if (isStandalonePriceText(line)) continue;

    const codeMatch = line.match(/\b(\d{5,14})\b/);
    if (!codeMatch) continue;
    const code = cleanProductCode(codeMatch[1]);
    const withoutCode = (line.slice(0, codeMatch.index) + ' ' + line.slice(codeMatch.index + codeMatch[0].length)).trim();

    const ruleHit = withoutCode.match(/\b(BUY\s+\d{1,3}\s+GET\s+\d{1,3}(?:\s+FREE)?|B\s*\d{1,3}\s*G\s*\d{1,3}|(?:FLAT\s+)?\d+(?:\.\d{1,4})?\s*%\s*(?:OFF|DISC(?:OUNT)?)?(?:\s+ON\s+MRP)?|(?:FLAT\s+)?(?:₹|RS\.?\s*|INR\s*)?\d+(?:\.\d{1,2})?\s*(?:\/-)?\s*(?:RS\.?\s*)?(?:OFF|DISC(?:OUNT)?)(?:\s+ON\s+MRP)?)/i);
    const offer = ruleHit ? ruleHit[1].trim().replace(/\s+/g, ' ') : '';
    const prices = [...withoutCode.matchAll(/(?:₹|RS\.?\s*)?(\d+(?:\.\d{1,2})?)/gi)]
      .map(m => m[1])
      .filter(p => p.length <= 6 && Number(p) > 0 && Number(p) < 100000);
    let mrp = '';
    let retail = '';
    if (!ruleHit && prices.length >= 2) {
      const a = Number(prices[prices.length - 2]);
      const b = Number(prices[prices.length - 1]);
      mrp = String(Math.max(a, b));
      retail = String(Math.min(a, b));
    } else if (!ruleHit && prices.length === 1) {
      retail = prices[0];
    }

    const namePart = withoutCode
      .replace(/(?:₹|RS\.?\s*)?\d+(?:\.\d{1,2})?(?:\s*\/-)?(?:\s*RS\.?)?(?:\s*OFF)?/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const nameClean = (!isStandalonePriceText(namePart) && !PURE_ALPHA_RE.test(namePart) || namePart.length > 2) ? namePart : '';
    const needsReview = !retail && !offer;
    items.push({
      itemKey: `CODE:${code.toUpperCase()}`,
      code,
      name: nameClean || code,
      category: 'OCR TABLE',
      mrp,
      retail,
      cost: '',
      offer,
      sheetName: 'OCR Capture',
      rowNumber: i + 1,
      needsReview,
      reviewReason: needsReview ? 'No clear SP or offer rule detected.' : ''
    });
  }
  return {
    items,
    columns: [],
    headerDetected: false,
    detectedDate,
    rawRowCount: lines.length,
    warnings: ['OCR bounding-box layout was unavailable; used line fallback. Please review rows carefully.']
  };
}

/**
 * Shared Android ML Kit invocation. Prefers structured bounding-box JSON
 * (`recognizeTableLayout`), falling back to `recognizeFullText` on older APKs.
 */
export function runTableOcr(rawBase64, prefix = 'tbl-ocr') {
  const native = typeof window !== 'undefined' ? window.AUREMNative : null;
  const hasLayout = typeof native?.recognizeTableLayout === 'function';
  const hasText = typeof native?.recognizeFullText === 'function';
  if (!hasLayout && !hasText) {
    return Promise.reject(Error('Photo OCR requires the AUREM Android app (ML Kit text recognition).'));
  }
  const id = `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (window._auremOcrPending?.id === id) window._auremOcrPending = null;
      reject(Error('OCR timed out. Try a clearer, closer photo.'));
    }, 20000);
    window._auremOcrPending = {
      id,
      resolve: payload => {
        clearTimeout(timer);
        resolve(String(payload || ''));
      }
    };
    try {
      if (hasLayout) native.recognizeTableLayout(rawBase64, id);
      else native.recognizeFullText(rawBase64, id);
    } catch (err) {
      clearTimeout(timer);
      if (window._auremOcrPending?.id === id) window._auremOcrPending = null;
      reject(err);
    }
  });
}
