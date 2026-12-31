/* AUREM Notebook Boards — Original Multi-Piece Price Boards
   Faithful reproduction of original black-and-white retail notebook price board family.
   Reuses existing REG-STAT and ITEM_EANS lookup via Bansal CODE.
   Minimal-typing photo OCR workflow. */

import {resolveCode, productMatches, normalizeBansal, barcodeText, money} from './core.js';
import {renderBoardPagesPdf} from './preview.js';
import {exportDescriptorPdf} from './turbo_export.js';
import {attachAutoUppercase} from './app.js';

const B$ = id => document.getElementById(id);
const bEsc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

async function blobToBase64(blob) {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const chunk = 0x8000;
  let bin = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(i + chunk, bytes.length)));
  }
  return btoa(bin);
}

const DB_KEY = 'auremNotebookBoards';

function getDb() {
  return new Promise((yes, no) => {
    const r = indexedDB.open('AUREM_Offline_Data', 1);
    r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('data')) r.result.createObjectStore('data'); };
    r.onsuccess = () => yes(r.result);
    r.onerror = () => no(r.error);
  });
}

async function loadSavedNotebooks() {
  let db = null;
  try {
    db = await getDb();
    return await new Promise((yes, no) => {
      const tx = db.transaction('data', 'readonly'), r = tx.objectStore('data').get(DB_KEY);
      r.onsuccess = () => yes(Array.isArray(r.result) ? r.result : []);
      r.onerror = () => no(r.error);
    });
  } catch (_) {
    return [];
  } finally {
    db?.close();
  }
}

async function saveNotebooksList(list) {
  const db = await getDb();
  try {
    await new Promise((yes, no) => {
      const tx = db.transaction('data', 'readwrite');
      tx.objectStore('data').put(list, DB_KEY);
      tx.oncomplete = yes;
      tx.onerror = () => no(tx.error);
    });
  } finally {
    db.close();
  }
}

// Decimal arithmetic helper (never formats with thousands grouping commas)
function parsePlainNumber(num) {
  if (num === null || num === undefined || num === '') return NaN;
  return Number(String(num).replace(/[₹,\s]/g, ''));
}

function formatPriceVal(num) {
  const val = parsePlainNumber(num);
  if (!Number.isFinite(val)) return '0/-';
  if (Number.isInteger(val)) return `${val}/-`;
  return `${val.toFixed(2).replace(/\.?0+$/, '')}/-`;
}

function calcPriceVal(num) {
  const val = parsePlainNumber(num);
  if (!Number.isFinite(val)) return '0';
  if (Number.isInteger(val)) return val.toString();
  return val.toFixed(2).replace(/\.?0+$/, '');
}

let nbMeasureCtx = null;
function measureNotebookTextWidth(text, fontSize, fontFamily = '"Arial Black","DejaVu Sans",Arial,sans-serif') {
  const str = String(text ?? '');
  try {
    if (typeof document !== 'undefined') {
      nbMeasureCtx ??= document.createElement('canvas').getContext('2d');
      if (nbMeasureCtx) {
        nbMeasureCtx.font = `900 ${fontSize}px ${fontFamily}`;
        return nbMeasureCtx.measureText(str).width;
      }
    }
  } catch (_) {}
  // Fallback conservative glyph advance (captures wide uppercase glyphs + word spaces)
  let units = 0;
  for (const ch of str) {
    if (ch === ' ') units += 0.38;
    else if ('MWQGOD'.includes(ch)) units += 0.86;
    else if ('ILTJ1'.includes(ch)) units += 0.52;
    else units += 0.76;
  }
  return units * fontSize;
}

export function fitNotebookTitleLayout(rawName, maxWidth = 920) {
  const safeName = String(rawName || 'SINGLE LINE NOTE BOOK').slice(0, 65);
  const nameLen = safeName.length;
  const wordCount = safeName.trim() ? safeName.trim().split(/\s+/).length : 1;
  const spaceCount = Math.max(0, wordCount - 1);
  const wordSpacing = nameLen <= 18 ? 10 : nameLen <= 26 ? 6 : 3;
  const letterSpacing = nameLen <= 26 ? 0.5 : 0.25;

  let fontSize = nameLen <= 20 ? 78 : nameLen <= 28 ? 68 : 58;
  const minFont = 40;
  let totalWidth = 0;
  while (fontSize >= minFont) {
    const baseW = measureNotebookTextWidth(safeName, fontSize);
    const extraW = spaceCount * wordSpacing + Math.max(0, nameLen - 1) * letterSpacing + 6;
    totalWidth = baseW + extraW;
    if (totalWidth <= maxWidth) break;
    fontSize -= 2;
  }
  fontSize = Math.max(minFont, fontSize);
  const useTextLength = totalWidth > maxWidth || nameLen >= 25;
  const fittedTargetWidth = Math.min(maxWidth, Math.round(totalWidth));
  const textLengthAttr = useTextLength ? `textLength="${fittedTargetWidth}" lengthAdjust="spacingAndGlyphs"` : '';
  return { safeName, fontSize, wordSpacing, letterSpacing, measuredWidth: totalWidth, textLengthAttr };
}

export function formatNotebookSavedDate(savedAt) {
  const ts = Number(savedAt);
  if (!Number.isFinite(ts) || ts <= 0) return 'Unknown Date';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return 'Unknown Date';
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function notebookSavedIsoDate(savedAt) {
  const ts = Number(savedAt);
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function filterSavedNotebookBoards(list, query = '', isoDate = '') {
  const arr = Array.isArray(list) ? list : [];
  const q = String(query || '').trim().toLowerCase();
  const targetDate = String(isoDate || '').trim();
  const out = [];
  for (let i = arr.length - 1; i >= 0; i--) {
    const item = arr[i];
    if (!item || typeof item !== 'object') continue;
    if (q) {
      const hay = `${item.brand || ''} ${item.name || ''} ${item.sizePageLine || ''} ${item.code || ''}`.toLowerCase();
      if (!hay.includes(q)) continue;
    }
    if (targetDate) {
      const itemDate = notebookSavedIsoDate(item.savedAt);
      if (itemDate !== targetDate) continue;
    }
    out.push({ item, origIdx: i });
  }
  return out;
}

/**
 * Builds the exact SVG board matching Reference Image 1
 */
export function notebookBoardSvg(data) {
  const W = 1000, H = 705;
  const brand = String(data.brand || 'VIDYA LEKHAN').trim().toUpperCase();
  const name = String(data.name || 'SINGLE LINE NOTE BOOK').trim().toUpperCase();
  const sizePageLine = String(data.sizePageLine || '(SIZE :-29.70 X 21 CM A4  PAGE:-224)').trim().toUpperCase();
  const spNum = parsePlainNumber(data.sp || 0) || 0;
  const mrpNum = parsePlainNumber(data.mrp || 0) || 0;

  const spDisplay = calcPriceVal(spNum);
  const bspStr = formatPriceVal(spNum);
  const mrpStr = formatPriceVal(mrpNum);
  const pcs3Str = formatPriceVal(spNum * 3);
  const pcs6Str = formatPriceVal(spNum * 6);
  const pcs12Str = formatPriceVal(spNum * 12);

  // Bounded top-left brand and centered giant price so YOUVA / brands never collide with ₹ or price numerals
  const isYouva = brand === 'YOUVA';
  const priceLen = spDisplay.length;
  const priceFontSize = priceLen <= 2 ? 310 : priceLen === 3 ? 290 : priceLen === 4 ? 255 : priceLen === 5 ? 225 : 195;
  const priceY = 328;
  const priceX = 500;
  const priceW = Math.min(460, Math.max(185, priceLen * (priceFontSize * (isYouva ? 0.50 : 0.54))));
  const priceFamily = isYouva ? 'AuremCondensed,AuremSans,Impact,Arial Black,DejaVu Sans,sans-serif' : 'AuremSans,AuremCondensed,Arial Black,Arial,DejaVu Sans,sans-serif';

  // Brand layout at top-left bounded strictly inside x=28..244, y=24..140
  let brandSvg = '';
  if (brand === 'YOUVA') {
    brandSvg = `<text x="28" y="88" font-family="AuremCondensed,AuremSans,Impact,Arial Narrow,Arial Black,DejaVu Sans,sans-serif" font-size="72" font-weight="900" font-stretch="condensed" textLength="210" lengthAdjust="spacingAndGlyphs" fill="black">YOUVA</text>`;
  } else {
    const brandWords = brand.split(/\s+/);
    if (brandWords.length >= 2) {
      const w1 = brandWords[0], w2 = brandWords.slice(1).join(' ');
      const a1 = w1.length > 6 ? ' textLength="215" lengthAdjust="spacingAndGlyphs"' : '';
      const a2 = w2.length > 6 ? ' textLength="215" lengthAdjust="spacingAndGlyphs"' : '';
      brandSvg = `
        <text x="28" y="76" font-family="AuremSans,AuremCondensed,Arial Black,DejaVu Sans,sans-serif" font-size="56" font-weight="900"${a1} fill="black">${bEsc(w1)}</text>
        <text x="28" y="132" font-family="AuremSans,AuremCondensed,Arial Black,DejaVu Sans,sans-serif" font-size="56" font-weight="900"${a2} fill="black">${bEsc(w2)}</text>
      `;
    } else {
      const a1 = brand.length > 5 ? ' textLength="215" lengthAdjust="spacingAndGlyphs"' : '';
      brandSvg = `<text x="28" y="92" font-family="AuremSans,AuremCondensed,Arial Black,DejaVu Sans,sans-serif" font-size="68" font-weight="900"${a1} fill="black">${bEsc(brand)}</text>`;
    }
  }

  const titleFit = fitNotebookTitleLayout(name, 920);

  // Size/Page width adjusting
  const spLineLen = sizePageLine.length;
  const spTargetW = Math.min(920, Math.max(440, spLineLen * 24));

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
    <rect width="${W}" height="${H}" fill="white"/>
    <!-- Outer thick black border -->
    <rect x="8" y="8" width="984" height="689" fill="none" stroke="black" stroke-width="14"/>

    <!-- Brand top-left -->
    ${brandSvg}

    <!-- Rupee symbol left of giant price -->
    <text x="52" y="278" font-family="AuremSans,AuremCondensed,Arial Black,DejaVu Sans,sans-serif" font-size="136" font-weight="900" fill="black">₹</text>

    <!-- Dominant massive center price -->
    <text x="${priceX}" y="${priceY}" text-anchor="middle" font-family="${priceFamily}" font-size="${priceFontSize}" font-weight="900" stroke="black" stroke-width="3" paint-order="stroke" fill="black" textLength="${priceW.toFixed(0)}" lengthAdjust="spacingAndGlyphs">${bEsc(spDisplay)}</text>

    <!-- 1 PCS ONLY at right of price -->
    <text x="965" y="200" text-anchor="end" font-family="AuremCondensed,AuremSans,Arial Black,Impact,sans-serif" font-size="78" font-weight="900" fill="black">1 PCS</text>
    <text x="965" y="275" text-anchor="end" font-family="AuremCondensed,AuremSans,Arial Black,Impact,sans-serif" font-size="78" font-weight="900" fill="black">ONLY</text>

    <!-- Center notebook title bounded inside outer border -->
    <text x="500" y="405" text-anchor="middle" font-family="AuremSans,AuremCondensed,Arial Black,DejaVu Sans,sans-serif" font-size="${titleFit.fontSize}" font-weight="900" stroke="black" stroke-width="1.5" paint-order="stroke" fill="black" style="word-spacing:${titleFit.wordSpacing}px;letter-spacing:${titleFit.letterSpacing}px" ${titleFit.textLengthAttr}>${bEsc(titleFit.safeName)}</text>

    <!-- Parenthesized spec line -->
    <text x="500" y="465" text-anchor="middle" font-family="AuremSans,AuremCondensed,Arial Black,sans-serif" font-size="44" font-weight="900" stroke="black" stroke-width="0.8" paint-order="stroke" fill="black" textLength="${spTargetW}" lengthAdjust="spacingAndGlyphs">${bEsc(sizePageLine)}</text>

    <!-- Bottom 5-column table: MRP | B.SP | 3 PCS | 6 PCS | 12 PCS -->
    <g id="priceTable">
      <!-- Table outer border -->
      <rect x="8" y="490" width="984" height="207" fill="none" stroke="black" stroke-width="10"/>
      <!-- Header row divider -->
      <line x1="8" y1="565" x2="992" y2="565" stroke="black" stroke-width="8"/>
      <!-- Vertical dividers at 204, 401, 598, 795 -->
      <line x1="204" y1="490" x2="204" y2="697" stroke="black" stroke-width="8"/>
      <line x1="401" y1="490" x2="401" y2="697" stroke="black" stroke-width="8"/>
      <line x1="598" y1="490" x2="598" y2="697" stroke="black" stroke-width="8"/>
      <line x1="795" y1="490" x2="795" y2="697" stroke="black" stroke-width="8"/>

      <!-- Column Headers -->
      <text x="106" y="546" text-anchor="middle" font-family="AuremSans,AuremCondensed,Arial Black,sans-serif" font-size="46" font-weight="900" fill="black">MRP</text>
      <text x="302" y="546" text-anchor="middle" font-family="AuremSans,AuremCondensed,Arial Black,sans-serif" font-size="46" font-weight="900" fill="black">B.SP</text>
      <text x="500" y="546" text-anchor="middle" font-family="AuremSans,AuremCondensed,Arial Black,sans-serif" font-size="46" font-weight="900" fill="black">3 PCS</text>
      <text x="696" y="546" text-anchor="middle" font-family="AuremSans,AuremCondensed,Arial Black,sans-serif" font-size="46" font-weight="900" fill="black">6 PCS</text>
      <text x="893" y="546" text-anchor="middle" font-family="AuremSans,AuremCondensed,Arial Black,sans-serif" font-size="46" font-weight="900" fill="black">12 PCS</text>

      <!-- Column Values -->
      <text x="106" y="650" text-anchor="middle" font-family="AuremSans,AuremCondensed,Arial Black,sans-serif" font-size="52" font-weight="900" fill="black">${bEsc(mrpStr)}</text>
      <text x="302" y="650" text-anchor="middle" font-family="AuremSans,AuremCondensed,Arial Black,sans-serif" font-size="52" font-weight="900" fill="black">${bEsc(bspStr)}</text>
      <text x="500" y="650" text-anchor="middle" font-family="AuremSans,AuremCondensed,Arial Black,sans-serif" font-size="52" font-weight="900" fill="black">${bEsc(pcs3Str)}</text>
      <text x="696" y="650" text-anchor="middle" font-family="AuremSans,AuremCondensed,Arial Black,sans-serif" font-size="52" font-weight="900" fill="black">${bEsc(pcs6Str)}</text>
      <text x="893" y="650" text-anchor="middle" font-family="AuremSans,AuremCondensed,Arial Black,sans-serif" font-size="52" font-weight="900" fill="black">${bEsc(pcs12Str)}</text>
    </g>
  </svg>`;
}

/**
 * Builds A4 printable sheet for Notebook Boards with exact requested copies and size
 */
export function notebookPagePlan(data, size = '1/2', copies = 1) {
  const total = Math.max(1, Math.min(300, parseInt(copies, 10) || 1));
  const board = notebookBoardSvg(data);

  let perPage = 2;
  let cols = 1, rows = 2;
  let isPortrait = true;

  if (size === '1/1') {
    perPage = 1;
    cols = 1;
    rows = 1;
    isPortrait = false;
  } else if (size === '1/4') {
    perPage = 4;
    cols = 2;
    rows = 2;
    isPortrait = false;
  } else if (size === '1/8') {
    perPage = 8;
    cols = 2;
    rows = 4;
    isPortrait = true;
  } else {
    // 1/2 size default: 2 stacked on A4 portrait, exactly matching Reference Image 1!
    perPage = 2;
    cols = 1;
    rows = 2;
    isPortrait = true;
  }

  const pagesCount = Math.ceil(total / perPage);
  const wMm = isPortrait ? 210 : 297;
  const hMm = isPortrait ? 297 : 210;

  const svgs = [];
  let placed = 0;

  for (let p = 0; p < pagesCount; p++) {
    const onThisPage = Math.min(perPage, total - placed);
    let s = `<svg xmlns="http://www.w3.org/2000/svg" width="${wMm}mm" height="${hMm}mm" viewBox="0 0 ${wMm} ${hMm}"><rect width="${wMm}" height="${hMm}" fill="white"/>`;

    const cellW = wMm / cols;
    const cellH = hMm / rows;

    for (let i = 0; i < onThisPage; i++) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const x = col * cellW;
      const y = row * cellH;
      s += board.replace(/^<svg[^>]*>/, `<svg x="${x}" y="${y}" width="${cellW}" height="${cellH}" viewBox="0 0 1000 705" preserveAspectRatio="none">`);
    }

    s += '</svg>';
    svgs.push(s);
    placed += onThisPage;
  }

  return {svgs, pagesCount, totalCopies: total, perPage, size};
}

export function notebookBoardPdfDescriptors(data, size = '1/2', copies = 1) {
  const total = Math.max(1, Math.min(300, parseInt(copies, 10) || 1));
  const board = notebookBoardSvg(data);
  let perPage = 2, cols = 1, rows = 2, isPortrait = true;
  if (size === '1/1') { perPage = 1; cols = 1; rows = 1; isPortrait = false; }
  else if (size === '1/4') { perPage = 4; cols = 2; rows = 2; isPortrait = false; }
  else if (size === '1/8') { perPage = 8; cols = 2; rows = 4; isPortrait = true; }

  const pagesCount = Math.ceil(total / perPage);
  const wMm = isPortrait ? 210 : 297;
  const hMm = isPortrait ? 297 : 210;
  const cellW = wMm / cols;
  const cellH = hMm / rows;
  const descriptors = [];
  let placed = 0;

  for (let p = 0; p < pagesCount; p++) {
    const onThisPage = Math.min(perPage, total - placed);
    const boards = [];
    for (let i = 0; i < onThisPage; i++) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      boards.push({ x: col * cellW, y: row * cellH, w: cellW, h: cellH, svg: board });
    }
    descriptors.push({ prefix: 'notebook', pwmm: wMm, phmm: hMm, boards });
    placed += onThisPage;
  }
  return descriptors;
}

function normNbText(v) {
  return String(v ?? '').trim().toUpperCase().replace(/\s+/g, ' ');
}

function normNbCode(v) {
  const s = String(v ?? '').trim().replace(/^'+/, '').replace(/\s+/g, '');
  if (!s) return '';
  return /^\d{1,9}$/.test(s) ? normalizeBansal(s) : s.toUpperCase();
}

/**
 * Smart Repeat Detection scoped STRICTLY to a single dated notebook (`targetIsoDate`).
 * - Boards with a CODE match only boards on that date with the same CODE.
 * - Manual boards (blank CODE) match only blank-CODE boards on that date sharing
 *   exact normalized brand + name + pages + size (never treating all blank CODEs alike!).
 */
export function findNotebookRepeats(savedBoards = [], candidate = {}, targetIsoDate = '') {
  const targetDate = String(targetIsoDate || '').trim();
  if (!targetDate) return [];
  const candCode = normNbCode(candidate?.code);
  const candBrand = normNbText(candidate?.brand);
  const candName = normNbText(candidate?.name);
  const candPages = normNbText(candidate?.pages);
  const candSize = normNbText(candidate?.size);

  return (Array.isArray(savedBoards) ? savedBoards : []).filter(b => {
    if (!b) return false;
    if (notebookSavedIsoDate(b.savedAt) !== targetDate) return false;
    const bCode = normNbCode(b.code);
    if (candCode) {
      return bCode === candCode;
    }
    if (bCode) return false;
    return normNbText(b.brand) === candBrand
      && normNbText(b.name) === candName
      && normNbText(b.pages) === candPages
      && normNbText(b.size) === candSize;
  });
}

/**
 * Reuses existing `notebookBoardSvg` & descriptor format to build print/PDF pages
 * ONLY for the selected saved notebook boards (keyed by stable `id`, never array index).
 * Groups same-size boards onto shared A4 sheets via Page Saver packing.
 */
export function buildSelectedNotebookDescriptors(savedBoards = [], selectedIds = new Set()) {
  const idSet = selectedIds instanceof Set ? selectedIds : new Set(selectedIds || []);
  const selected = (Array.isArray(savedBoards) ? savedBoards : []).filter(b => b && b.id && idSet.has(b.id));
  if (!selected.length) {
    return { descriptors: [], svgs: [], selectedCount: 0, totalCopies: 0, pageCount: 0 };
  }
  const bySize = new Map();
  let totalCopies = 0;
  for (const b of selected) {
    const sz = ['1/1', '1/2', '1/4', '1/8'].includes(b.boardSize) ? b.boardSize : '1/2';
    const copies = Math.max(1, Math.min(300, parseInt(b.copies, 10) || 1));
    totalCopies += copies;
    const svg = notebookBoardSvg(b);
    if (!bySize.has(sz)) bySize.set(sz, []);
    const bucket = bySize.get(sz);
    for (let i = 0; i < copies; i++) bucket.push(svg);
  }
  const descriptors = [];
  const svgs = [];
  for (const [sz, boardSvgs] of bySize.entries()) {
    let perPage = 2, cols = 1, rows = 2, isPortrait = true;
    if (sz === '1/1') { perPage = 1; cols = 1; rows = 1; isPortrait = false; }
    else if (sz === '1/4') { perPage = 4; cols = 2; rows = 2; isPortrait = false; }
    else if (sz === '1/8') { perPage = 8; cols = 2; rows = 4; isPortrait = true; }
    const wMm = isPortrait ? 210 : 297;
    const hMm = isPortrait ? 297 : 210;
    const cellW = wMm / cols;
    const cellH = hMm / rows;
    for (let offset = 0; offset < boardSvgs.length; offset += perPage) {
      const slice = boardSvgs.slice(offset, offset + perPage);
      const boards = [];
      let pageSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${wMm}mm" height="${hMm}mm" viewBox="0 0 ${wMm} ${hMm}"><rect width="${wMm}" height="${hMm}" fill="white"/>`;
      slice.forEach((bSvg, i) => {
        const col = i % cols;
        const row = Math.floor(i / cols);
        const x = col * cellW;
        const y = row * cellH;
        boards.push({ x, y, w: cellW, h: cellH, svg: bSvg });
        pageSvg += bSvg.replace(/^<svg[^>]*>/, `<svg x="${x}" y="${y}" width="${cellW}" height="${cellH}" viewBox="0 0 1000 705" preserveAspectRatio="none">`);
      });
      pageSvg += '</svg>';
      descriptors.push({ prefix: 'notebook', pwmm: wMm, phmm: hMm, boards });
      svgs.push(pageSvg);
    }
  }
  return { descriptors, svgs, selectedCount: selected.length, totalCopies, pageCount: descriptors.length };
}

function isValidEan13(d) {
  if (!/^\d{13}$/.test(d)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(d[i]) * (i % 2 ? 3 : 1);
  return (10 - (sum % 10)) % 10 === Number(d[12]);
}

function isValidUpcA(d) {
  if (!/^\d{12}$/.test(d)) return false;
  let sum = 0;
  for (let i = 0; i < 11; i++) sum += Number(d[i]) * (i % 2 === 0 ? 3 : 1);
  return (10 - (sum % 10)) % 10 === Number(d[11]);
}

function isValidEan8(d) {
  if (!/^\d{8}$/.test(d)) return false;
  let sum = 0;
  for (let i = 0; i < 7; i++) sum += Number(d[i]) * (i % 2 === 0 ? 3 : 1);
  return (10 - (sum % 10)) % 10 === Number(d[7]);
}

function isChecksumValidBarcode(d) {
  return isValidEan13(d) || isValidUpcA(d) || isValidEan8(d);
}

function formatMrpNumber(raw) {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0 || num > 99999) return '';
  if (Number.isInteger(num)) return String(num);
  return num.toFixed(2).replace(/\.?0+$/, '');
}

/**
 * On-device photo parser extracting EAN, MRP, Pages, Dimensions, Brand from notebook back photo.
 * Never overwrites or invents the manual Center Product Name.
 */
export function parseNotebookPhotoOcrText(text, extraBarcodeHits = []) {
  const result = {
    ean: '',
    mrp: '',
    pages: '',
    size: '',
    isA4: false,
    brand: '',
    uncertainBarcode: false
  };

  // Prioritize physical barcode detector hits first
  for (const rawHit of Array.isArray(extraBarcodeHits) ? extraBarcodeHits : []) {
    const cleanHit = String(rawHit || '').replace(/\D+/g, '');
    if (isChecksumValidBarcode(cleanHit) || /^\d{16}$/.test(cleanHit) || /^20\d{7}$/.test(cleanHit)) {
      result.ean = cleanHit;
      result.uncertainBarcode = false;
      break;
    }
  }

  if (!text) return result;

  // Pages detection: e.g. "Pages: 224", "Pages : 276", "276 PAGES", "Pgs: 172"
  const pagesMatch = text.match(/\b(?:Pages?|Pgs?)\s*[:\-]?\s*(\d{2,4})\b/i) ||
                     text.match(/\b(\d{2,4})\s*(?:Pages?|Pgs?)\b/i);
  if (pagesMatch) {
    const pVal = parseInt(pagesMatch[1], 10);
    if (pVal >= 16 && pVal <= 1200) {
      result.pages = String(pVal);
    }
  }

  // MRP detection: e.g. "MRP Rs. 95.00", "M.R.P. ₹120/-", "MRP (Incl. of all taxes) ₹ 95.00"
  const mrpMatch =
    text.match(/\bM\.?\s*R\.?\s*P\.?(?:\s*\([^)]*\))*\s*(?:Rs\.?|₹|INR)?\s*[:\-]?\s*([0-9]{1,4}(?:\.[0-9]{1,2})?)/i) ||
    text.match(/(?:Rs\.?|₹)\s*([0-9]{1,4}(?:\.[0-9]{1,2})?)/i);
  if (mrpMatch) {
    result.mrp = formatMrpNumber(mrpMatch[1]);
  }

  // Size detection: "29.70 cm x 21 cm", "210 mm x 297 mm", "21 X 29.7 CM"
  const sizeMatch =
    text.match(/Size\s*[:\-]?\s*([0-9]+(?:\.[0-9]+)?)\s*(cm|mm)?\s*[xX×*]\s*([0-9]+(?:\.[0-9]+)?)\s*(cm|mm)?/i) ||
    text.match(/\b([0-9]{1,3}(?:\.[0-9]{1,2})?)\s*(cm|mm)?\s*[xX×*]\s*([0-9]{1,3}(?:\.[0-9]{1,2})?)\s*(cm|mm)\b/i);
  if (sizeMatch) {
    let a = parseFloat(sizeMatch[1]);
    let unitA = (sizeMatch[2] || sizeMatch[4] || 'CM').toUpperCase();
    let b = parseFloat(sizeMatch[3]);
    let unitB = (sizeMatch[4] || sizeMatch[2] || 'CM').toUpperCase();
    if (Number.isFinite(a) && Number.isFinite(b) && a > 0 && b > 0) {
      if (unitA === 'MM' || (a > 100 && unitA === 'CM' && sizeMatch[4]?.toUpperCase() === 'MM')) a = +(a / 10).toFixed(2);
      if (unitB === 'MM' || (b > 100 && unitB === 'CM' && sizeMatch[2]?.toUpperCase() === 'MM')) b = +(b / 10).toFixed(2);
      const fmtDim = (origStr, num, wasMm) => {
        if (!wasMm && origStr && !origStr.includes('mm')) {
          const cleanOrig = String(origStr).trim();
          if (/^\d+(?:\.\d{1,2})?$/.test(cleanOrig)) return cleanOrig;
        }
        return Number.isInteger(num) ? String(num) : num.toFixed(2).replace(/0$/, '');
      };
      const d1 = fmtDim(sizeMatch[1], a, (sizeMatch[2] || sizeMatch[4] || '').toUpperCase() === 'MM');
      const d2 = fmtDim(sizeMatch[3], b, (sizeMatch[4] || sizeMatch[2] || '').toUpperCase() === 'MM');
      result.size = `${d1} X ${d2} CM`;
    }
  }

  // A4 detection from label text or physical A4 measurements (29.7 x 21 cm / 297 x 210 mm)
  if (
    /\bA4\b/i.test(text) ||
    (/(?:29\.7|29\.70)/.test(text) && /\b21(?:\.00?)?\b/.test(text)) ||
    (/\b297\b/.test(text) && /\b210\b/.test(text))
  ) {
    result.isA4 = true;
  }

  // Brand detection
  if (/VIDYA\s*LEKHAN/i.test(text)) {
    result.brand = 'VIDYA LEKHAN';
  } else if (/\bYOUVA\b/i.test(text)) {
    result.brand = 'YOUVA';
  } else if (/CLASSMATE/i.test(text)) {
    result.brand = 'CLASSMATE';
  } else if (/NAWNEET|NAVNEET/i.test(text)) {
    result.brand = 'NAVNEET';
  }

  // Barcode / EAN extraction when BarcodeDetector did not already supply a valid barcode
  if (!result.ean) {
    const validCandidates = [];
    const spacedCandidates = text.match(/\b\d(?:[ \t\-]*\d){7,15}\b/g) || [];
    for (const raw of spacedCandidates) {
      const d = raw.replace(/[ \t\-]+/g, '');
      if (isValidEan13(d)) validCandidates.push({code: d, prio: 1});
      else if (isValidUpcA(d)) validCandidates.push({code: d, prio: 2});
      else if (isValidEan8(d)) validCandidates.push({code: d, prio: 3});
    }
    const digitGroups = text.match(/\d{6,18}/g) || [];
    for (const d of digitGroups) {
      if (isValidEan13(d)) validCandidates.push({code: d, prio: 1});
      else if (isValidUpcA(d)) validCandidates.push({code: d, prio: 2});
      else if (isValidEan8(d)) validCandidates.push({code: d, prio: 3});
      else if (/^\d{16}$/.test(d)) validCandidates.push({code: d, prio: 4});
    }
    if (validCandidates.length) {
      validCandidates.sort((a, b) => a.prio - b.prio);
      result.ean = validCandidates[0].code;
      result.uncertainBarcode = false;
    } else {
      // Last-resort candidate excluding Indian pincodes (6 digits like 382355), phone/toll-free, GST, CIN, dates
      const filteredLines = String(text)
        .split(/\r?\n/)
        .filter(line => !/\b(?:PIN|PINCODE|AHMEDABAD|SURAT|MUMBAI|DELHI|GUJARAT|INDIA|PH\.?|PHONE|TEL|TOLL\s*FREE|HELPLINE|CUSTOMER\s*CARE|GST|CIN|MFG|DATE|EMAIL|WWW|HTTP)\b/i.test(line));
      const pool = filteredLines.join('\n').match(/\d{8,14}/g) || [];
      const fallback = pool.find(d => !/^1800/.test(d) && !/^91\d{10}$/.test(d));
      if (fallback) {
        result.ean = fallback;
        result.uncertainBarcode = true;
      }
    }
  }

  return result;
}

export function mountNotebookBoards({getContext, nToast, saveBlob, printPdf, renderPdf}) {
  const mount = B$('notebookMount');
  if (!mount) return;

  let currentBoardData = {
    brand: 'VIDYA LEKHAN',
    name: 'SINGLE LINE NOTE BOOK',
    pages: '224',
    size: '29.70 X 21 CM',
    isA4: true,
    sizePageLine: '(SIZE :-29.70 X 21 CM A4  PAGE:-224)',
    mrp: '95',
    sp: '84',
    code: '',
    boardSize: '1/2',
    copies: 2
  };

  let savedBoards = [];
  let previewIndex = 0;
  let activePlan = null;

  mount.innerHTML = `
    <section class="card notebook-card">
      <div class="section-title">
        <h2>NOTEBOOK BOARDS</h2>
        <span class="tag">3/6/12 PCS</span>
      </div>

      <!-- Row 1: Take Photo | Choose from Gallery -->
      <div class="notebook-input-row nb-pair-row">
        <button type="button" id="nbTakePhotoBtn" class="action primary"><svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>Take Photo</button>
        <label class="upload compact-upload nb-secondary-photo" tabindex="0">
          Choose from Gallery
          <input type="file" id="nbPhotoInput" accept="image/jpeg,image/png,image/webp">
        </label>
        <button type="button" id="nbRetakePhotoBtn" class="action ghost nb-full-span hidden">Retake Photo</button>
      </div>
      <div id="nbOcrStatus" class="notice">Ready</div>

      <!-- Rows 2–4: Compact 2-Column Paired Form -->
      <div class="nb-compact-form">
        <!-- Row 2: Brand | Number of Pages -->
        <div class="nb-pair-row">
          <label class="field">Brand
            <select id="nbBrand">
              <option value="VIDYA LEKHAN">VIDYA LEKHAN</option>
              <option value="YOUVA">YOUVA</option>
              <option value="CLASSMATE">CLASSMATE</option>
              <option value="NAVNEET">NAVNEET</option>
              <option value="CUSTOM">Custom Brand...</option>
            </select>
          </label>
          <label class="field">Number of Pages
            <input type="number" id="nbPages" placeholder="224" min="16" max="999">
          </label>
        </div>
        <label class="field hidden" id="nbCustomBrandField">Custom Brand Name
          <input type="text" id="nbCustomBrand" placeholder="ENTER BRAND NAME" autocomplete="off">
        </label>

        <!-- Row 3: Notebook Center Name | Dimensions -->
        <div class="nb-pair-row">
          <label class="field">Notebook Center Name
            <input type="text" id="nbName" placeholder="SINGLE LINE NOTE BOOK" autocomplete="off">
          </label>
          <label class="field">Dimensions
            <input type="text" id="nbSize" placeholder="29.70 X 21 CM">
          </label>
        </div>

        <!-- Row 4: Include A4 | Generated Specification Preview -->
        <div class="nb-pair-row nb-pair-align-center">
          <label class="nb-a4-check">
            <input type="checkbox" id="nbIsA4" checked>
            <span>Include "A4"</span>
          </label>
          <label class="field">Generated Spec
            <input type="text" id="nbSpecLine" class="nb-spec-input" readonly>
          </label>
        </div>

        <!-- Pricing & Output Size/Copies -->
        <div class="nb-pair-row">
          <label class="field">MRP ₹
            <input type="text" id="nbMrp" inputmode="decimal" placeholder="95">
          </label>
          <label class="field">Retail SP ₹
            <input type="text" id="nbSp" inputmode="decimal" placeholder="84">
          </label>
        </div>

        <div class="nb-pair-row">
          <label class="field">Board Size
            <select id="nbBoardSize">
              <option value="1/2" selected>1/2 · 2/A4</option>
              <option value="1/4">1/4 · 4/A4</option>
              <option value="1/1">1/1 · Full A4</option>
              <option value="1/8">1/8 · 8/A4</option>
            </select>
          </label>
          <label class="field">Copies
            <input type="number" id="nbCopies" min="1" max="300" step="1" value="2">
          </label>
        </div>
      </div>

      <!-- Action Buttons -->
      <div class="custom-cta-stack">
        <button type="button" id="nbSaveBtn" class="action primary cta-full"><svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>Save Notebook Board</button>
        <button type="button" id="nbShareWaBtn" class="action primary"><svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/></svg>Share on WhatsApp</button>
        <button type="button" id="nbSavePdfBtn" class="action ghost"><svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>Save PDF</button>
        <button type="button" id="nbPrintBtn" class="action ghost cta-full"><svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>Print Manually</button>
      </div>

      <!-- Board Preview Stage -->
      <div class="section-title n-stage-heading">
        <h3>A4 Print Preview</h3>
        <span id="nbPreviewStatus" class="tag">Sheet 1 / 1 · 2 copies</span>
      </div>
      <div id="nbPreviewStage" class="sheet-stage"></div>
      <div class="pager">
        <button type="button" id="nbPrevPage" class="action ghost">← Previous Sheet</button>
        <span id="nbPageTag" class="tag">1 / 1</span>
        <button type="button" id="nbNextPage" class="action ghost">Next Sheet →</button>
      </div>

      <!-- Saved Notebook Boards (collapsed by default) -->
      <div class="section-title n-stage-heading nb-history-header">
        <div class="nb-history-title-wrap">
          <h3>Saved Notebook Boards</h3>
          <span id="nbSavedCount" class="tag">0 saved</span>
        </div>
        <button type="button" id="nbToggleSavedBtn" class="action ghost compact-btn" aria-expanded="false">View History</button>
      </div>
      <div id="nbSavedDrawer" class="hidden">
        <div class="nb-history-filters">
          <input type="search" id="nbSavedSearch" placeholder="Search saved boards (name or brand)..." aria-label="Search saved notebook boards" />
          <div class="nb-history-date-row">
            <input type="date" id="nbSavedDate" aria-label="Filter saved notebooks by date" />
            <button type="button" id="nbSavedClearDate" class="action ghost compact-btn">All Dates</button>
          </div>
        </div>
        <div class="nb-sel-bar" id="nbSelBar">
          <div class="nb-sel-btns">
            <button type="button" id="nbSelAllBtn" class="action ghost compact-btn">Select All</button>
            <button type="button" id="nbSelNoneBtn" class="action ghost compact-btn">Deselect All</button>
          </div>
          <span id="nbSelSummary" class="tag">0 selected · 0 copies</span>
          <div class="nb-sel-actions">
            <button type="button" id="nbPrintSelectedBtn" class="action primary compact-btn" disabled>Print Selected</button>
            <button type="button" id="nbPdfSelectedBtn" class="action ghost compact-btn" disabled>Save PDF</button>
            <button type="button" id="nbShareSelectedBtn" class="action ghost compact-btn" disabled>Share</button>
          </div>
        </div>
        <div id="nbSavedList" class="saved-notebooks-list">
          <p class="quiet">No saved notebook boards yet.</p>
        </div>
      </div>
      <dialog id="nbRepeatDialog" class="nb-repeat-dialog" aria-labelledby="nbRepeatTitle"></dialog>
    </section>
  `;

  let nbHistoryOpen = false;

  // Attach auto uppercase to notebook input fields
  attachAutoUppercase(B$('nbName'));
  attachAutoUppercase(B$('nbCustomBrand'));
  attachAutoUppercase(B$('nbSize'));

  function updateSpecLine() {
    const size = B$('nbSize').value.trim().toUpperCase() || '29.70 X 21 CM';
    const pages = B$('nbPages').value.trim() || '224';
    const isA4 = B$('nbIsA4').checked;
    const a4Part = isA4 ? ' A4 ' : ' ';
    const line = `(SIZE :-${size}${a4Part}PAGE:-${pages})`;
    B$('nbSpecLine').value = line;
    currentBoardData.sizePageLine = line;
  }

  function syncFormData() {
    let brand = B$('nbBrand').value;
    if (brand === 'CUSTOM') {
      brand = B$('nbCustomBrand').value.trim().toUpperCase() || 'CUSTOM BRAND';
    }
    currentBoardData.brand = brand;
    const rawName = B$('nbName').value;
    currentBoardData.name = rawName ? rawName.toUpperCase() : 'SINGLE LINE NOTE BOOK';
    currentBoardData.pages = B$('nbPages').value.trim() || '224';
    currentBoardData.size = B$('nbSize').value.trim().toUpperCase() || '29.70 X 21 CM';
    currentBoardData.isA4 = B$('nbIsA4').checked;
    updateSpecLine();
    currentBoardData.mrp = B$('nbMrp').value.trim() || '95';
    currentBoardData.sp = B$('nbSp').value.trim() || '84';
    currentBoardData.boardSize = B$('nbBoardSize').value || '1/2';
    currentBoardData.copies = parseInt(B$('nbCopies').value, 10) || 2;
  }

  function renderPreview() {
    syncFormData();
    activePlan = notebookPagePlan(currentBoardData, currentBoardData.boardSize, currentBoardData.copies);
    const totalPages = activePlan.pagesCount;
    previewIndex = Math.max(0, Math.min(previewIndex, totalPages - 1));

    B$('nbPreviewStatus').textContent = `Sheet ${previewIndex + 1} of ${totalPages} · ${currentBoardData.copies} copies requested (${currentBoardData.boardSize})`;
    B$('nbPageTag').textContent = `${previewIndex + 1} / ${totalPages}`;
    B$('nbPrevPage').disabled = previewIndex === 0;
    B$('nbNextPage').disabled = previewIndex >= totalPages - 1;

    const stage = B$('nbPreviewStage');
    if (stage && activePlan.svgs[previewIndex]) {
      stage.innerHTML = activePlan.svgs[previewIndex];
    }
  }

  const selectedSavedIds = new Set();

  function activeVisibleSavedItems() {
    const query = B$('nbSavedSearch')?.value || '';
    const isoDate = B$('nbSavedDate')?.value || '';
    return filterSavedNotebookBoards(savedBoards, query, isoDate);
  }

  function updateSelectedSummaryUi() {
    const visible = activeVisibleSavedItems();
    const visIds = new Set(visible.map(v => v.item.id).filter(Boolean));
    // Scope active selection strictly to currently visible dated notebook list
    for (const id of Array.from(selectedSavedIds)) {
      if (!visIds.has(id)) selectedSavedIds.delete(id);
    }
    let count = 0;
    let copies = 0;
    for (const { item: b } of visible) {
      if (b.id && selectedSavedIds.has(b.id)) {
        count++;
        copies += Math.max(1, parseInt(b.copies, 10) || 1);
      }
    }
    const sumEl = B$('nbSelSummary');
    if (sumEl) sumEl.textContent = `${count} selected · ${copies} ${copies === 1 ? 'copy' : 'copies'}`;
    ['nbPrintSelectedBtn', 'nbPdfSelectedBtn', 'nbShareSelectedBtn'].forEach(id => {
      const btn = B$(id);
      if (btn) btn.disabled = count === 0;
    });
  }

  function renderSavedList() {
    const container = B$('nbSavedList');
    const drawer = B$('nbSavedDrawer');
    const toggleBtn = B$('nbToggleSavedBtn');
    if (drawer) drawer.classList.toggle('hidden', !nbHistoryOpen);
    if (toggleBtn) {
      toggleBtn.textContent = nbHistoryOpen ? 'Hide History' : 'View History';
      toggleBtn.setAttribute('aria-expanded', nbHistoryOpen ? 'true' : 'false');
    }
    B$('nbSavedCount').textContent = `${savedBoards.length} saved`;
    if (!container) return;

    if (!savedBoards.length) {
      container.innerHTML = '<p class="quiet">No saved notebook boards yet.</p>';
      updateSelectedSummaryUi();
      return;
    }

    const filtered = activeVisibleSavedItems();
    if (!filtered.length) {
      container.innerHTML = '<p class="quiet">No saved notebook boards match your search or date filter.</p>';
      updateSelectedSummaryUi();
      return;
    }

    container.innerHTML = filtered.map(({ item: b, origIdx }) => {
      const savedDateLabel = formatNotebookSavedDate(b.savedAt);
      const checked = b.id && selectedSavedIds.has(b.id);
      return `
        <div class="board-item nb-saved-row">
          <label class="nb-sel-check-wrap">
            <input type="checkbox" class="nb-sel-check" data-nb-sel-id="${bEsc(b.id || '')}" ${checked ? 'checked' : ''} aria-label="Select ${bEsc(b.brand)} ${bEsc(b.name)}">
          </label>
          <div class="nb-saved-row-body">
            <strong>${bEsc(b.brand)} — ${bEsc(b.name)}</strong>
            <div class="subline">SP: ₹${bEsc(b.sp)} · MRP: ₹${bEsc(b.mrp)} · ${bEsc(b.sizePageLine)} · ${bEsc(b.boardSize || '1/2')} (${b.copies || 2} copies)</div>
            <div class="subline">Saved: ${bEsc(savedDateLabel)}</div>
            <div class="board-actions">
              <button type="button" data-open-nb="${origIdx}">Open &amp; Print</button>
              <button type="button" data-del-nb="${origIdx}" class="danger-text">Delete</button>
            </div>
          </div>
        </div>
      `;
    }).join('');
    updateSelectedSummaryUi();
  }

  // Silent stock lookup triggered automatically from photo OCR barcode
  function performStockLookup(rawInput) {
    const text = barcodeText(rawInput || '');
    const status = B$('nbOcrStatus');
    if (!text) return;

    const ctx = getContext();
    if (!ctx.master?.products) {
      if (status) {
        status.textContent = 'Photo specs applied · Enter Retail SP manually (REG-STAT not loaded).';
        status.className = 'notice warn';
      }
      return;
    }

    const exact = resolveCode(text, ctx.master, {});
    if (exact.status === 'MATCH') {
      const code = exact.code;
      const p = ctx.master.products[code];
      currentBoardData.code = code;

      // Extract Retail SP and MRP; preserve manual Center Name (never overwrite nbName)
      if (p.retail) {
        B$('nbSp').value = p.retail;
        currentBoardData.sp = p.retail;
      }
      if (p.mrp) {
        B$('nbMrp').value = p.mrp;
        currentBoardData.mrp = p.mrp;
      }

      if (status) {
        status.textContent = `Photo matched · SP ₹${p.retail || '—'} · MRP ₹${p.mrp || '—'}`;
        status.className = 'notice good';
      }
      window.auremPlayScanSuccessSound?.();
      nToast(`Found stock product: ₹${p.retail}`);
      renderPreview();
    } else if (exact.status === 'AMBIGUOUS') {
      if (status) {
        status.textContent = `Barcode ambiguous (${exact.candidates.length} matches) — verify SP manually.`;
        status.className = 'notice warn';
      }
    } else {
      if (status) {
        status.textContent = `Barcode ${text} not in REG-STAT — verify SP and MRP manually.`;
        status.className = 'notice warn';
      }
    }
  }

  async function detectBarcodesFromCanvas(canvas) {
    if (!('BarcodeDetector' in window)) return [];
    try {
      const supported = await BarcodeDetector.getSupportedFormats();
      const formats = supported.filter(f => ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'itf'].includes(f));
      if (!formats.length) return [];
      const detector = new BarcodeDetector({formats});
      const hits = await detector.detect(canvas);
      if (hits?.length) return hits.map(h => h.rawValue).filter(Boolean);
      // Try 90-degree rotated orientation for vertically printed cover barcodes
      const rot = document.createElement('canvas');
      rot.width = canvas.height;
      rot.height = canvas.width;
      try {
        const rCtx = rot.getContext('2d');
        rCtx.translate(rot.width / 2, rot.height / 2);
        rCtx.rotate(Math.PI / 2);
        rCtx.drawImage(canvas, -canvas.width / 2, -canvas.height / 2);
        const rotHits = await detector.detect(rot);
        return (rotHits || []).map(h => h.rawValue).filter(Boolean);
      } finally {
        rot.width = 0; rot.height = 0;
      }
    } catch (_) {
      return [];
    }
  }

  function runNativeOcr(method, base64Jpeg, prefix) {
    return new Promise((resolve, reject) => {
      const fn = window.AUREMNative?.[method];
      if (!fn) return resolve('');
      const requestId = prefix + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6);
      const timer = setTimeout(() => {
        if (window._auremOcrPending?.id === requestId) {
          window._auremOcrPending = null;
          reject(Error('OCR timed out'));
        }
      }, 15000);
      window._auremOcrPending = {
        id: requestId,
        resolve: txt => {
          clearTimeout(timer);
          resolve(txt);
        }
      };
      fn.call(window.AUREMNative, base64Jpeg, requestId);
    });
  }

  function showRetakeAction() {
    B$('nbRetakePhotoBtn')?.classList.remove('hidden');
  }

  function dataUrlToBlob(dataUrl) {
    const str = String(dataUrl || '');
    const comma = str.indexOf(',');
    if (comma < 0) throw Error('Invalid captured photo payload.');
    const header = str.slice(0, comma);
    const b64 = str.slice(comma + 1);
    const mimeMatch = header.match(/data:([^;]+)/i);
    const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  }

  // Process photo OCR + physical barcode detection (accepts File/Blob or JPEG data URL)
  async function processPackagingPhoto(input) {
    if (!input) return;
    showRetakeAction();
    const status = B$('nbOcrStatus');
    status.textContent = 'Reading notebook packaging photo...';
    status.className = 'notice';

    try {
      const sourceBlob = typeof input === 'string' ? dataUrlToBlob(input) : input;
      const bmp = await createImageBitmap(sourceBlob);
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
      canvas.width = Math.round(bmp.width * scale);
      canvas.height = Math.round(bmp.height * scale);
      const ctx = canvas.getContext('2d');
      ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
      bmp.close();

      // 1. Decode physical barcode bars via Chromium BarcodeDetector when supported
      const barcodeHits = await detectBarcodesFromCanvas(canvas);
      const b64 = canvas.toDataURL('image/jpeg', 0.9).split(',')[1];
      canvas.width = 0; canvas.height = 0;

      // 2. Read packaging text via ML Kit full-text OCR
      let ocrText = '';
      if (window.AUREMNative?.recognizeFullText) {
        ocrText = await runNativeOcr('recognizeFullText', b64, 'ocr-nb');
      }

      let parsed = parseNotebookPhotoOcrText(ocrText, barcodeHits);

      // 3. Fallback focused digit scan if barcode wasn't confidently found yet
      if ((!parsed.ean || parsed.uncertainBarcode) && window.AUREMNative?.recognizeDigits) {
        const digitText = await runNativeOcr('recognizeDigits', b64, 'ocr-nbd');
        const digitParsed = parseNotebookPhotoOcrText(ocrText + '\n' + digitText, barcodeHits);
        if (digitParsed.ean && (!parsed.ean || (parsed.uncertainBarcode && !digitParsed.uncertainBarcode))) {
          parsed.ean = digitParsed.ean;
          parsed.uncertainBarcode = digitParsed.uncertainBarcode;
        }
      }

      // Populate extracted specification values (never overwrite editable nbName)
      if (parsed.brand) {
        B$('nbBrand').value = parsed.brand;
        B$('nbCustomBrandField')?.classList.add('hidden');
      }
      if (parsed.pages) {
        B$('nbPages').value = parsed.pages;
      }
      if (parsed.size) {
        B$('nbSize').value = parsed.size;
      }
      if (parsed.isA4 !== undefined) {
        B$('nbIsA4').checked = parsed.isA4;
      }
      if (parsed.mrp) {
        B$('nbMrp').value = parsed.mrp;
      }

      if (parsed.ean) {
        if (parsed.uncertainBarcode) {
          status.textContent = `Extracted details (Pages: ${parsed.pages || '—'}, Size: ${parsed.size || '—'}, MRP: ₹${parsed.mrp || '—'}). Check details or retake photo.`;
          status.className = 'notice warn';
        } else {
          status.textContent = `Extracted photo details · Checking REG-STAT Retail SP...`;
          status.className = 'notice good';
          performStockLookup(parsed.ean);
        }
      } else {
        status.textContent = `Extracted photo details (Pages: ${parsed.pages || '—'}, Size: ${parsed.size || '—'}, MRP: ₹${parsed.mrp || '—'}). Enter SP manually if needed.`;
        status.className = 'notice warn';
      }

      renderPreview();
      const nbNameEl = B$('nbName');
      if (nbNameEl) {
        setTimeout(() => {
          nbNameEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
          nbNameEl.focus();
        }, 60);
      }
    } catch (err) {
      status.textContent = 'Photo recognition: ' + err.message + '. Enter details manually.';
      status.className = 'notice warn';
    }
  }

  // Event Listeners
  B$('nbBrand')?.addEventListener('change', () => {
    const isCustom = B$('nbBrand').value === 'CUSTOM';
    B$('nbCustomBrandField')?.classList.toggle('hidden', !isCustom);
    renderPreview();
  });

  ['nbCustomBrand', 'nbName', 'nbPages', 'nbSize', 'nbMrp', 'nbSp', 'nbBoardSize', 'nbCopies'].forEach(id => {
    B$(id)?.addEventListener('input', renderPreview);
    B$(id)?.addEventListener('change', renderPreview);
  });

  B$('nbIsA4')?.addEventListener('change', renderPreview);

  function triggerNotebookCamera() {
    if (typeof window.AUREMNative?.launchNotebookCamera === 'function') {
      const status = B$('nbOcrStatus');
      if (status) {
        status.textContent = 'Opening rear camera…';
        status.className = 'notice';
      }
      window.AUREMNative.launchNotebookCamera();
      return;
    }
    const input = B$('nbPhotoInput');
    if (input) {
      input.setAttribute('capture', 'environment');
      input.click();
      setTimeout(() => input.removeAttribute('capture'), 500);
    }
  }

  window.onAuremNotebookPhotoCaptured = dataUrl => {
    if (!dataUrl) {
      const status = B$('nbOcrStatus');
      if (status) {
        status.textContent = 'Camera did not return an image. Tap Retake Photo or Choose from Gallery.';
        status.className = 'notice warn';
      }
      showRetakeAction();
      return;
    }
    processPackagingPhoto(dataUrl);
  };

  window.onAuremNotebookPhotoCancelled = () => {
    const status = B$('nbOcrStatus');
    if (status) {
      status.textContent = 'Camera capture cancelled. Tap Take Photo or Choose from Gallery.';
      status.className = 'notice warn';
    }
  };

  window.onAuremNotebookPhotoError = msg => {
    showRetakeAction();
    const status = B$('nbOcrStatus');
    if (status) {
      status.textContent = msg || 'Camera unavailable. Use Choose from Gallery instead.';
      status.className = 'notice warn';
    }
    nToast(msg || 'Camera unavailable.');
  };

  B$('nbTakePhotoBtn')?.addEventListener('click', triggerNotebookCamera);
  B$('nbRetakePhotoBtn')?.addEventListener('click', triggerNotebookCamera);

  B$('nbPhotoInput')?.addEventListener('change', e => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) processPackagingPhoto(file);
  });

  B$('nbPrevPage')?.addEventListener('click', () => {
    previewIndex--;
    renderPreview();
  });

  B$('nbNextPage')?.addEventListener('click', () => {
    previewIndex++;
    renderPreview();
  });

  B$('nbToggleSavedBtn')?.addEventListener('click', () => {
    nbHistoryOpen = !nbHistoryOpen;
    renderSavedList();
  });

  B$('nbSavedSearch')?.addEventListener('input', renderSavedList);
  B$('nbSavedDate')?.addEventListener('change', renderSavedList);
  B$('nbSavedClearDate')?.addEventListener('click', () => {
    if (B$('nbSavedDate')) B$('nbSavedDate').value = '';
    renderSavedList();
  });

  function todayLocalIso() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function makeSavedTimestampForIso(isoDate) {
    const cur = todayLocalIso();
    if (!isoDate || isoDate === cur) return Date.now();
    const m = String(isoDate).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return Date.now();
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0, 0).getTime();
  }

  function showSmartRepeatDialog(matches, candidate, targetIso) {
    return new Promise(resolve => {
      const dlg = B$('nbRepeatDialog');
      if (!dlg) return resolve({ action: 'add_size' });
      const chosenDefaultId = matches[0]?.id || '';
      const variantsHtml = matches.map((m, i) => `
        <label class="nb-rep-opt">
          <input type="radio" name="nbRepVariant" value="${bEsc(m.id)}" ${i === 0 ? 'checked' : ''}>
          <span><strong>${bEsc(m.boardSize || '1/2')}</strong> · ${m.copies || 1} cop${(m.copies || 1) === 1 ? 'y' : 'ies'} · SP ₹${bEsc(m.sp)} · ${bEsc(m.sizePageLine || '')}</span>
        </label>`).join('');
      dlg.innerHTML = `
        <div class="nb-rep-box">
          <h3 id="nbRepeatTitle">Already in ${bEsc(targetIso)} Notebook</h3>
          <div class="subline"><strong>${bEsc(candidate.brand)} — ${bEsc(candidate.name)}</strong>${candidate.code ? ` · ${bEsc(candidate.code)}` : ' (Manual)'}</div>
          <div class="nb-rep-list">${variantsHtml}</div>
          <div class="nb-rep-actions">
            <button type="button" class="action primary" data-rep-act="increase">1. Increase Existing Copies (+${candidate.copies})</button>
            <button type="button" class="action ghost" data-rep-act="add_size">2. Add a Different Size (${bEsc(candidate.boardSize)})</button>
            <button type="button" class="action ghost" data-rep-act="replace">3. Edit / Replace Existing Board</button>
            <button type="button" class="action ghost" data-rep-act="skip">4. Skip</button>
          </div>
        </div>`;
      const finish = res => {
        dlg.close?.();
        resolve(res);
      };
      dlg.querySelectorAll('[data-rep-act]').forEach(btn => {
        btn.addEventListener('click', () => {
          const act = btn.dataset.repAct;
          const picked = dlg.querySelector('input[name="nbRepVariant"]:checked')?.value || chosenDefaultId;
          if (act === 'replace') {
            if (!confirm('Replace the selected saved notebook board with these details?')) return;
          }
          finish({ action: act, targetId: picked });
        });
      });
      dlg.oncancel = e => { e.preventDefault(); finish({ action: 'skip' }); };
      if (typeof dlg.showModal === 'function') dlg.showModal();
      else dlg.setAttribute('open', '');
    });
  }

  // Save Notebook Board to IndexedDB with Smart Repeat Detection per dated notebook
  B$('nbSaveBtn')?.addEventListener('click', async () => {
    syncFormData();
    const targetIso = B$('nbSavedDate')?.value || todayLocalIso();
    const matches = findNotebookRepeats(savedBoards, currentBoardData, targetIso);
    try {
      if (matches.length) {
        const choice = await showSmartRepeatDialog(matches, currentBoardData, targetIso);
        if (choice.action === 'skip') {
          nToast('Skipped duplicate notebook board.');
          return;
        }
        if (choice.action === 'increase') {
          const idx = savedBoards.findIndex(b => b.id === choice.targetId);
          if (idx >= 0) {
            const curCopies = Math.max(1, parseInt(savedBoards[idx].copies, 10) || 1);
            const addCopies = Math.max(1, parseInt(currentBoardData.copies, 10) || 1);
            savedBoards[idx] = { ...savedBoards[idx], copies: Math.min(300, curCopies + addCopies) };
            await saveNotebooksList(savedBoards);
            renderSavedList();
            nToast(`Increased copies to ${savedBoards[idx].copies}.`);
            return;
          }
        }
        if (choice.action === 'replace') {
          const idx = savedBoards.findIndex(b => b.id === choice.targetId);
          if (idx >= 0) {
            savedBoards[idx] = {
              ...currentBoardData,
              id: savedBoards[idx].id,
              savedAt: savedBoards[idx].savedAt
            };
            await saveNotebooksList(savedBoards);
            renderSavedList();
            nToast('Replaced existing notebook board.');
            return;
          }
        }
      }
      const record = {
        ...currentBoardData,
        id: 'nb-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
        savedAt: makeSavedTimestampForIso(targetIso)
      };
      savedBoards.push(record);
      await saveNotebooksList(savedBoards);
      renderSavedList();
      nToast('Notebook board saved locally in AUREM.');
    } catch (e) {
      nToast('Save failed: ' + e.message);
    }
  });

  // Selection controls inside Saved Notebook Boards
  B$('nbSelAllBtn')?.addEventListener('click', () => {
    for (const { item: b } of activeVisibleSavedItems()) {
      if (b.id) selectedSavedIds.add(b.id);
    }
    renderSavedList();
  });

  B$('nbSelNoneBtn')?.addEventListener('click', () => {
    selectedSavedIds.clear();
    renderSavedList();
  });

  async function runSelectedSavedExport(action, btnEl) {
    if (btnEl?.disabled) return;
    const bundle = buildSelectedNotebookDescriptors(savedBoards, selectedSavedIds);
    if (!bundle.selectedCount) return nToast('Select at least one saved notebook board.');
    if (btnEl) btnEl.disabled = true;
    try {
      if (typeof window !== 'undefined' && typeof window.auremEnsureOwnerAccess === 'function') {
        const ok = await window.auremEnsureOwnerAccess();
        if (!ok) return;
      }
      const title = `AUREM NOTEBOOKS (${bundle.selectedCount} boards, ${bundle.totalCopies} copies)`;
      const filename = `AUREM_NOTEBOOKS_SELECTED_${Date.now()}.pdf`;
      if (action === 'print' && !(window.AUREMNative?.buildAndExecuteVectorPdf || window.AUREMNative?.printPdf)) {
        await printPdf(bundle.svgs, title, { button: btnEl });
      } else {
        await exportDescriptorPdf({
          keyPrefix: 'notebook',
          descriptors: bundle.descriptors,
          action,
          jobTitle: title,
          fileName: filename,
          ...(action === 'share' ? { targetPackage: 'whatsapp' } : {}),
          onProgress: (done, total) => {
            if (done === 1 || done === total || done % 5 === 0) nToast(`Preparing PDF · page ${done} of ${total}`);
          }
        });
      }
      nToast(action === 'print' ? 'Sent selected notebooks to printer.' : (action === 'share' ? 'Opening share options…' : 'Selected notebooks PDF saved.'));
    } catch (err) {
      nToast(`Selected ${action} failed: ${err.message}`);
    } finally {
      updateSelectedSummaryUi();
    }
  }

  B$('nbPrintSelectedBtn')?.addEventListener('click', e => runSelectedSavedExport('print', e.currentTarget));
  B$('nbPdfSelectedBtn')?.addEventListener('click', e => runSelectedSavedExport('save', e.currentTarget));
  B$('nbShareSelectedBtn')?.addEventListener('click', e => runSelectedSavedExport('share', e.currentTarget));

  B$('nbSavedList')?.addEventListener('change', e => {
    const chk = e.target.closest('[data-nb-sel-id]');
    if (!chk) return;
    const id = chk.dataset.nbSelId;
    if (!id) return;
    if (chk.checked) selectedSavedIds.add(id);
    else selectedSavedIds.delete(id);
    updateSelectedSummaryUi();
  });

  // Click on saved notebook board
  B$('nbSavedList')?.addEventListener('click', async e => {
    const openBtn = e.target.closest('[data-open-nb]');
    if (openBtn) {
      const idx = parseInt(openBtn.dataset.openNb, 10);
      const item = savedBoards[idx];
      if (!item) return;

      currentBoardData = {...item};
      if (B$('nbBrand')) {
        if (['VIDYA LEKHAN', 'YOUVA', 'CLASSMATE', 'NAVNEET'].includes(item.brand)) {
          B$('nbBrand').value = item.brand;
          B$('nbCustomBrandField')?.classList.add('hidden');
        } else {
          B$('nbBrand').value = 'CUSTOM';
          B$('nbCustomBrandField')?.classList.remove('hidden');
          B$('nbCustomBrand').value = item.brand;
        }
      }
      if (B$('nbName')) B$('nbName').value = item.name;
      if (B$('nbPages')) B$('nbPages').value = item.pages;
      if (B$('nbSize')) B$('nbSize').value = item.size;
      if (B$('nbIsA4')) B$('nbIsA4').checked = !!item.isA4;
      if (B$('nbMrp')) B$('nbMrp').value = item.mrp;
      if (B$('nbSp')) B$('nbSp').value = item.sp;
      if (B$('nbBoardSize')) B$('nbBoardSize').value = item.boardSize || '1/2';
      if (B$('nbCopies')) B$('nbCopies').value = item.copies || 2;

      // Re-validate SP against latest REG-STAT
      if (item.code) {
        const ctx = getContext();
        const p = ctx.master?.products?.[item.code];
        if (p && p.retail && p.retail !== item.sp) {
          B$('nbSp').value = p.retail;
          currentBoardData.sp = p.retail;
          nToast(`Updated SP to ₹${p.retail} from latest REG-STAT report`);
        }
      }

      renderPreview();
      B$('notebookMount').scrollIntoView({behavior: 'smooth', block: 'start'});
      return;
    }

    const delBtn = e.target.closest('[data-del-nb]');
    if (delBtn) {
      const idx = parseInt(delBtn.dataset.delNb, 10);
      if (!confirm('Delete this saved notebook board?')) return;
      const removed = savedBoards[idx];
      if (removed?.id) selectedSavedIds.delete(removed.id);
      savedBoards.splice(idx, 1);
      await saveNotebooksList(savedBoards);
      renderSavedList();
      nToast('Saved notebook board deleted.');
    }
  });

  // Save PDF (Turbo native vector engine + cross-action cache reuse)
  B$('nbSavePdfBtn')?.addEventListener('click', async () => {
    const btn = B$('nbSavePdfBtn');
    if (btn?.disabled) return;
    if (btn) btn.disabled = true;
    syncFormData();
    try {
      if (typeof window !== 'undefined' && typeof window.auremEnsureOwnerAccess === 'function') {
        const ok = await window.auremEnsureOwnerAccess();
        if (!ok) return;
      }
      nToast('Preparing Notebook Boards PDF...');
      const descriptors = notebookBoardPdfDescriptors(currentBoardData, currentBoardData.boardSize, currentBoardData.copies);
      const filename = `AUREM_NOTEBOOK_${currentBoardData.brand.replace(/\s+/g, '_')}_${Date.now()}.pdf`;
      const progress = (done, total) => {
        if (done === 1 || done === total || done % 5 === 0) nToast(`Preparing PDF · page ${done} of ${total}`);
      };
      await exportDescriptorPdf({
        keyPrefix: 'notebook',
        descriptors,
        action: 'save',
        fileName: filename,
        onProgress: progress
      });
      nToast('Notebook board PDF saved.');
    } catch (err) {
      nToast('PDF generation failed: ' + err.message);
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  // Share PDF on WhatsApp (reuses prepared PDF if unchanged)
  B$('nbShareWaBtn')?.addEventListener('click', async () => {
    const btn = B$('nbShareWaBtn');
    if (btn?.disabled) return;
    if (btn) btn.disabled = true;
    syncFormData();
    try {
      if (typeof window !== 'undefined' && typeof window.auremEnsureOwnerAccess === 'function') {
        const ok = await window.auremEnsureOwnerAccess();
        if (!ok) return;
      }
      nToast('Preparing Notebook Boards WhatsApp PDF...');
      const descriptors = notebookBoardPdfDescriptors(currentBoardData, currentBoardData.boardSize, currentBoardData.copies);
      const filename = `AUREM_NOTEBOOK_${currentBoardData.brand.replace(/\s+/g, '_')}_${Date.now()}.pdf`;
      const progress = (done, total) => {
        if (done === 1 || done === total || done % 5 === 0) nToast(`Preparing PDF · page ${done} of ${total}`);
      };
      await exportDescriptorPdf({
        keyPrefix: 'notebook',
        descriptors,
        action: 'share',
        fileName: filename,
        targetPackage: 'whatsapp',
        onProgress: progress
      });
      nToast(window.AUREMNative ? 'Opening WhatsApp with PDF…' : 'WhatsApp sharing is active in installed app');
    } catch (err) {
      nToast('WhatsApp share failed: ' + err.message);
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  // Print manually (reuses native vector engine & cached prepared PDF on Android)
  B$('nbPrintBtn')?.addEventListener('click', async () => {
    const btn = B$('nbPrintBtn');
    if (btn?.disabled) return;
    if (btn) btn.disabled = true;
    syncFormData();
    try {
      if (typeof window !== 'undefined' && typeof window.auremEnsureOwnerAccess === 'function') {
        const ok = await window.auremEnsureOwnerAccess();
        if (!ok) return;
      }
      const title = `AUREM NOTEBOOK - ${currentBoardData.brand}`;
      if (window.AUREMNative?.buildAndExecuteVectorPdf || window.AUREMNative?.printPdf) {
        nToast('Preparing print layout…');
        const descriptors = notebookBoardPdfDescriptors(currentBoardData, currentBoardData.boardSize, currentBoardData.copies);
        await exportDescriptorPdf({
          keyPrefix: 'notebook',
          descriptors,
          action: 'print',
          jobTitle: title,
          onProgress: (done, total) => {
            if (done === 1 || done === total || done % 5 === 0) nToast(`Preparing print · page ${done} of ${total}`);
          }
        });
      } else {
        const plan = notebookPagePlan(currentBoardData, currentBoardData.boardSize, currentBoardData.copies);
        await printPdf(plan.svgs, title, {button: btn});
      }
    } catch (err) {
      nToast('Print error: ' + err.message);
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  // Initial load (backfill stable IDs in memory if ultra-old saved entries lack one)
  loadSavedNotebooks().then(list => {
    savedBoards = (list || []).map((b, i) => b && b.id ? b : { ...b, id: `nb-legacy-${b?.savedAt || 0}-${i}` });
    renderSavedList();
  });

  renderPreview();
}
