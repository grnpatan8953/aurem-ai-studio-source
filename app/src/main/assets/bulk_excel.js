/* FILE TO BOARDS -> CORE & NON-CORE A4 boards (XLSX, XLS, CSV, TSV, TXT, photo/OCR; manual blank-CODE NON-CORE; shared offer rule engine). */
import {
  resolveCode,
  isNonCoreProduct,
  boardFormat,
  parseDelimited,
  detectTextEncoding,
  barcodeText,
  parseMoneyCents
} from './core.js';
import { parseXlsxAll } from './xlsx.js';
import { verifiedName, verifiedChoice, saveVerified } from './verified.js';
import {
  VOLUME_DEFAULT_UNITS,
  DOORMAT_DEFAULT_UNITS,
  isExplicitOffValue,
  normalizePcsExpression,
  parseDoormatSize,
  formatDoormatSize,
  normalizeDoormatUnit,
  parseVolumeInput,
  loadCustomVolumeUnitsSync,
  loadCustomDoormatUnitsSync
} from './noncore_helpers.js';
import {
  evaluateOfferForProduct,
  parseOfferInstruction,
  isLegacyBinaryXls,
  parseHtmlTableRows
} from './offer_manager_helpers.js';
import { runTableOcr, parseOcrTablePayload } from './ocr_table_parser.js';

export const CORE_BOARD_SIZES = ['1/20', '1/9', '1/8', '1/4', '1/3', '1/2', '1/1'];
export const CORE_SELECTABLE_SIZES = ['1/20', '1/8', '1/4', '1/3', '1/2', '1/1'];
export const NONCORE_BOARD_SIZES = ['1/20', '1/9', '1/8', '1/6', '1/5', '1/4', '1/3', '1/2', '1/1'];
const coreSizeLabel = sz => sz === '1/8' ? '1/9' : sz;

const esc = s => String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

function normHeader(raw) {
  return String(raw ?? '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}

const SUPPORTED_SIZE_DENOMS = new Set(['20', '9', '8', '6', '5', '4', '3', '2', '1']);
const EXACT_DECIMAL_SIZES = [
  [1 / 20, '1/20'],
  [1 / 8, '1/8'],
  [1 / 5, '1/5'],
  [1 / 4, '1/4'],
  [1 / 2, '1/2'],
  [1, '1/1']
];

export function normalizeBulkBoardSize(raw) {
  let s = String(raw ?? '')
    .trim()
    .replace(/^['\u2018\u2019\u02BC]+/, '')
    .replace(/[\u2044\u2215]/g, '/')
    .toUpperCase()
    .replace(/\s+/g, '');
  if (!s) return '';
  if (s === 'A4' || s === 'FULL' || s === 'FULLA4' || s === '1/1') return '1/1';
  // Text or apostrophe-prefixed fractions (e.g. 1/9, '1/9, 1/8, 1/4, 1/2, 1/20)
  const frac = s.match(/^1\/(20|9|8|6|5|4|3|2|1)$/);
  if (frac) return `1/${frac[1]}`;
  // Simple whole numbers (including Excel float formatting like 9.0 -> 1/9)
  const intMatch = s.match(/^(\d+)(?:\.0+)?$/);
  if (intMatch && SUPPORTED_SIZE_DENOMS.has(intMatch[1])) {
    return `1/${intMatch[1]}`;
  }
  // Excel numerical decimal fractions (e.g. 0.111111111 -> 1/9, 0.125 -> 1/8, 0.25 -> 1/4, 0.5 -> 1/2)
  if (/^(?:0?\.\d+|1\.0+)$/.test(s)) {
    const num = Number(s);
    if (!Number.isFinite(num) || num <= 0 || num > 1) return '';
    for (const [target, label] of EXACT_DECIMAL_SIZES) {
      if (Math.abs(num - target) <= 1e-6) return label;
    }
    if (Math.abs(num - 1 / 9) <= 1e-3 || /^0?\.11+$/.test(s)) return '1/9';
    if (Math.abs(num - 1 / 6) <= 1e-3 || s === '0.17' || s === '.17') return '1/6';
    if (Math.abs(num - 1 / 3) <= 1e-3 || /^0?\.33+$/.test(s)) return '1/3';
  }
  return '';
}

export function parseBulkCopiesCell(raw) {
  const trimmed = String(raw ?? '').trim();
  if (trimmed === '') return { ok: true, copies: 1, defaulted: true };
  if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) return { ok: false, reason: `Invalid copies "${trimmed}"` };
  const num = Number(trimmed);
  if (!Number.isInteger(num) || num < 1 || num > 300) {
    return { ok: false, reason: `Copies must be whole integer 1-300 (found "${trimmed}")` };
  }
  return { ok: true, copies: num, defaulted: false };
}

export function parseBulkPriceCell(raw, label = 'Price') {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return { empty: true, off: false, ok: true, value: '', num: NaN };
  if (isExplicitOffValue(trimmed)) return { empty: false, off: true, ok: true, value: '', num: NaN };
  const cleaned = trimmed.replace(/[₹,\s]/g, '');
  const cents = parseMoneyCents(cleaned);
  if (cents === null || cents <= 0) {
    return { empty: false, off: false, ok: false, value: '', num: NaN, reason: `Invalid ${label} "${trimmed}"` };
  }
  const num = cents / 100;
  const formatted = Number.isInteger(num) ? String(num) : (cents % 10 === 0 ? num.toFixed(1) : num.toFixed(2));
  return { empty: false, off: false, ok: true, value: formatted, num };
}

export function parseBulkBoardTypeCell(raw) {
  const s = String(raw ?? '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
  if (!s) return { empty: true, kind: '', ok: true };
  if (/^(FINAL|FINAL PRICE|FINAL PRICE ON THE PRODUCT|ONLY|FINAL ONLY)$/.test(s)) {
    return { empty: false, kind: 'final', ok: true };
  }
  if (/^(SAVE|MRP|MRP SAVE|SAVE ON MRP|MRPSAVE)$/.test(s)) {
    return { empty: false, kind: 'save', ok: true };
  }
  if (/^(2 PRICE|TWO PRICE|DUAL|DUAL PRICE|2PRICE)$/.test(s)) {
    return { empty: false, kind: 'dual', ok: true };
  }
  return { empty: false, kind: '', ok: false, reason: `Invalid board type "${raw}"` };
}

export function parseBulkWarrantyCell(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return { empty: true, off: false, ok: true, enabled: false, duration: '1', unit: 'YEAR', text: '' };
  if (isExplicitOffValue(trimmed)) return { empty: false, off: true, ok: true, enabled: false, duration: '1', unit: 'YEAR', text: '' };
  const norm = trimmed.toUpperCase().replace(/\s+/g, ' ').replace(/\bWARRANTY\b/g, '').trim();
  const m = norm.match(/^(\d{1,2})\s*(Y|YR|YRS|YEAR|YEARS|M|MO|MON|MONTH|MONTHS)?$/);
  if (!m) {
    return { empty: false, off: false, ok: false, enabled: false, duration: '1', unit: 'YEAR', text: '', reason: `Invalid warranty "${trimmed}" (use e.g. 1 YEAR or 6 MONTH)` };
  }
  const durNum = Number(m[1]);
  if (!Number.isInteger(durNum) || durNum < 1 || durNum > 120) {
    return { empty: false, off: false, ok: false, enabled: false, duration: '1', unit: 'YEAR', text: '', reason: `Warranty duration out of range "${trimmed}"` };
  }
  const rawUnit = (m[2] || (durNum === 1 ? 'YEAR' : 'YEARS')).toUpperCase();
  const unit = rawUnit.startsWith('M')
    ? (durNum === 1 ? 'MONTH' : 'MONTHS')
    : (durNum === 1 ? 'YEAR' : 'YEARS');
  const duration = String(durNum);
  return {
    empty: false,
    off: false,
    ok: true,
    enabled: true,
    duration,
    unit,
    text: `${duration} ${unit} WARRANTY`
  };
}

export function parseBulkPcsCell(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return { empty: true, off: false, ok: true, enabled: false, value: '' };
  if (isExplicitOffValue(trimmed)) return { empty: false, off: true, ok: true, enabled: false, value: '' };
  const norm = normalizePcsExpression(trimmed);
  if (!norm) {
    return { empty: false, off: false, ok: false, enabled: false, value: '', reason: `Invalid PCS SET "${trimmed}"` };
  }
  return { empty: false, off: false, ok: true, enabled: true, value: norm };
}

export function parseBulkUnderCell(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return { empty: true, off: false, ok: true, enabled: false, value: '' };
  if (isExplicitOffValue(trimmed)) return { empty: false, off: true, ok: true, enabled: false, value: '' };
  return { empty: false, off: false, ok: true, enabled: true, value: trimmed.replace(/\s+/g, ' ').toUpperCase() };
}

export function parseBulkDoormatCell(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return { empty: true, off: false, ok: true, enabled: false, dims: '', unit: 'CM', formatted: '' };
  if (isExplicitOffValue(trimmed)) return { empty: false, off: true, ok: true, enabled: false, dims: '', unit: 'CM', formatted: '' };
  const known = [...DOORMAT_DEFAULT_UNITS, ...loadCustomDoormatUnitsSync()];
  const parsed = parseDoormatSize(trimmed, known);
  const dims = (parsed.dims || trimmed).trim().toUpperCase().replace(/\s+/g, ' ');
  const unit = normalizeDoormatUnit(parsed.unit || 'CM') || 'CM';
  return {
    empty: false,
    off: false,
    ok: true,
    enabled: true,
    dims,
    unit,
    formatted: formatDoormatSize(dims, unit)
  };
}

const CODE_SYNONYMS = ['CODE', 'BANSAL CODE', 'ITEM CODE', 'SKU', 'BARCODE', 'EAN', 'ITEMCODE', 'BANSAL', 'PRODUCT CODE'];
const CORRECTED_NAME_SYNONYMS = ['CORRECTED NAME', 'CORRECTED BOARD NAME', 'BOARD NAME', 'CORRECTION NAME', 'CUSTOM NAME'];
const NAME_SYNONYMS = ['ITEM NAME', 'PRODUCT NAME', 'NAME', 'DESCRIPTION', 'PARTICULARS', 'ITEM DESCRIPTION'];
const SIZE_SYNONYMS = ['BOARD SIZE', 'SIZE', 'FORMAT', 'BOARD FORMAT', 'PAPER SIZE'];
const EXPLICIT_COPIES_SYNONYMS = ['PHYSICAL COPIES', 'COPIES', 'NO OF COPIES', 'PRINT COPIES', 'BOARDS', 'NO OF BOARDS', 'NOS'];
const FALLBACK_COPIES_SYNONYMS = ['QTY', 'QUANTITY'];
const SP_SYNONYMS = ['SELLING PRICE', 'SP', 'NEW SP', 'RETAIL', 'NEW RETAIL', 'RETAIL PRICE', 'OFFER PRICE', 'SALE PRICE'];
const OFFER_SYNONYMS = ['OFFER', 'OFFER INSTRUCTION', 'OFFER RULE', 'OFFER DETAIL', 'OFFER DETAILS', 'SCHEME', 'PROMO', 'DISCOUNT', 'DISC'];
const REVIEW_NOTE_SYNONYMS = ['REVIEW NOTE', 'OCR REVIEW'];
const MRP_SYNONYMS = ['MRP', 'MAX RETAIL PRICE', 'M R P'];
const PRICE_1_SYNONYMS = ['PRICE 1', 'PRICE1', 'RATE 1', 'P1', 'FIRST PRICE'];
const PRICE_2_SYNONYMS = ['PRICE 2', 'PRICE2', 'RATE 2', 'P2', 'SECOND PRICE'];
const BOARD_TYPE_SYNONYMS = ['ONLY BOARD TYPE', 'BOARD TYPE', 'PRICE TYPE', 'ONLY TYPE', 'NON CORE TYPE'];
const PCS_SYNONYMS = ['PCS SET', 'PCS', 'NO OF PCS', 'PIECES'];
const UNDER_SYNONYMS = ['UNDERGARMENT SIZE', 'GARMENT SIZE', 'INNERWEAR SIZE'];
const DOORMAT_SYNONYMS = ['DOORMAT SIZE', 'DOORMAT', 'MAT SIZE', 'HOME SIZE'];
const VOLUME_SYNONYMS = ['VOLUME AMOUNT', 'VOLUME CAPACITY', 'VOLUME', 'CAPACITY', 'ML LTR GM KG'];
const WARRANTY_SYNONYMS = ['WARRANTY', 'WARRANTY PERIOD', 'WARRANTY DURATION'];
const CORE_QTY_SYNONYMS = ['NET QTY', 'NET WEIGHT', 'GRAMMAGE', 'PACK QTY', 'PACK WEIGHT', 'WEIGHT'];
const CORE_UNIT_SYNONYMS = ['UNIT', 'PACK UNIT', 'UOM'];

const ALL_KNOWN_SYNONYMS = new Set([
  ...CODE_SYNONYMS, ...CORRECTED_NAME_SYNONYMS, ...NAME_SYNONYMS, ...SIZE_SYNONYMS,
  ...EXPLICIT_COPIES_SYNONYMS, ...FALLBACK_COPIES_SYNONYMS, ...SP_SYNONYMS, ...OFFER_SYNONYMS,
  ...REVIEW_NOTE_SYNONYMS, ...MRP_SYNONYMS, ...PRICE_1_SYNONYMS, ...PRICE_2_SYNONYMS,
  ...BOARD_TYPE_SYNONYMS, ...PCS_SYNONYMS, ...UNDER_SYNONYMS, ...DOORMAT_SYNONYMS,
  ...VOLUME_SYNONYMS, ...WARRANTY_SYNONYMS, ...CORE_QTY_SYNONYMS, ...CORE_UNIT_SYNONYMS
]);

export function emptyMapping() {
  return {
    code: -1, correctedName: -1, name: -1, size: -1, copies: -1,
    sp: -1, offer: -1, reviewNote: -1, mrp: -1, price1: -1, price2: -1, boardType: -1, pcs: -1, underSize: -1,
    doormatSize: -1, volume: -1, warranty: -1, qty: -1, unit: -1
  };
}

export function detectBulkColumns(rows) {
  if (!Array.isArray(rows) || !rows.length) {
    return { headerRowIndex: 0, headers: [], mapping: emptyMapping(), ambiguous: {} };
  }
  let bestRowIdx = 0;
  let bestScore = -1;
  const maxScan = Math.min(rows.length, 15);
  for (let r = 0; r < maxScan; r++) {
    const cells = (rows[r] || []).map(normHeader);
    if (cells.every(c => !c)) continue;
    let score = 0;
    for (const c of cells) {
      if (CODE_SYNONYMS.includes(c)) score += 3;
      if (NAME_SYNONYMS.includes(c) || CORRECTED_NAME_SYNONYMS.includes(c)) score += 2;
      if (SIZE_SYNONYMS.includes(c)) score += 3;
      if (EXPLICIT_COPIES_SYNONYMS.includes(c) || FALLBACK_COPIES_SYNONYMS.includes(c)) score += 3;
      if (SP_SYNONYMS.includes(c) || MRP_SYNONYMS.includes(c) || PRICE_1_SYNONYMS.includes(c) || PRICE_2_SYNONYMS.includes(c)) score += 2;
      if (VOLUME_SYNONYMS.includes(c) || WARRANTY_SYNONYMS.includes(c) || PCS_SYNONYMS.includes(c)) score += 2;
      if (ALL_KNOWN_SYNONYMS.has(c)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      bestRowIdx = r;
    }
  }
  const headers = (rows[bestRowIdx] || []).map(h => String(h ?? '').trim());
  const normalized = headers.map(normHeader);
  const used = new Set();

  const pickBest = (synonyms, allowPartial = true) => {
    for (const syn of synonyms) {
      const idxs = [];
      normalized.forEach((h, i) => { if (!used.has(i) && h === syn) idxs.push(i); });
      if (idxs.length) {
        if (idxs.length === 1) used.add(idxs[0]);
        return { index: idxs.length === 1 ? idxs[0] : -1, candidates: idxs };
      }
    }
    if (!allowPartial) return { index: -1, candidates: [] };
    const partialMatches = [];
    normalized.forEach((h, i) => {
      if (!used.has(i) && synonyms.some(syn => h && h.includes(syn))) partialMatches.push(i);
    });
    if (partialMatches.length === 1) used.add(partialMatches[0]);
    return { index: partialMatches.length === 1 ? partialMatches[0] : -1, candidates: partialMatches };
  };

  const cMatch = pickBest(CODE_SYNONYMS);
  const cnMatch = pickBest(CORRECTED_NAME_SYNONYMS);
  const nMatch = pickBest(NAME_SYNONYMS);
  const underMatch = pickBest(UNDER_SYNONYMS);
  const matMatch = pickBest(DOORMAT_SYNONYMS);
  const sMatch = pickBest(SIZE_SYNONYMS);
  let pMatch = pickBest(EXPLICIT_COPIES_SYNONYMS);
  let qMatch = pickBest(CORE_QTY_SYNONYMS);
  if (pMatch.index < 0 && !pMatch.candidates.length) {
    // Legacy 4-column support: QTY = copies if no explicit copies column exists
    pMatch = pickBest(FALLBACK_COPIES_SYNONYMS);
  } else if (qMatch.index < 0) {
    // Extended sheets: QTY/QUANTITY maps to CORE total qty when copies column is explicit
    qMatch = pickBest(FALLBACK_COPIES_SYNONYMS, false);
  }
  const spMatch = pickBest(SP_SYNONYMS, false);
  const offerMatch = pickBest(OFFER_SYNONYMS, false);
  const reviewNoteMatch = pickBest(REVIEW_NOTE_SYNONYMS, false);
  const mrpMatch = pickBest(MRP_SYNONYMS, false);
  const p1Match = pickBest(PRICE_1_SYNONYMS, false);
  const p2Match = pickBest(PRICE_2_SYNONYMS, false);
  const btMatch = pickBest(BOARD_TYPE_SYNONYMS);
  const pcsMatch = pickBest(PCS_SYNONYMS);
  const volMatch = pickBest(VOLUME_SYNONYMS);
  const warMatch = pickBest(WARRANTY_SYNONYMS);
  const uMatch = pickBest(CORE_UNIT_SYNONYMS, false);

  return {
    headerRowIndex: bestRowIdx,
    headers,
    mapping: {
      code: cMatch.index,
      correctedName: cnMatch.index,
      name: nMatch.index,
      size: sMatch.index,
      copies: pMatch.index,
      sp: spMatch.index,
      offer: offerMatch.index,
      reviewNote: reviewNoteMatch.index,
      mrp: mrpMatch.index,
      price1: p1Match.index,
      price2: p2Match.index,
      boardType: btMatch.index,
      pcs: pcsMatch.index,
      underSize: underMatch.index,
      doormatSize: matMatch.index,
      volume: volMatch.index,
      warranty: warMatch.index,
      qty: qMatch.index,
      unit: uMatch.index
    },
    ambiguous: {
      code: cMatch.candidates.length > 1 ? cMatch.candidates : [],
      name: nMatch.candidates.length > 1 ? nMatch.candidates : [],
      size: sMatch.candidates.length > 1 ? sMatch.candidates : [],
      copies: pMatch.candidates.length > 1 ? pMatch.candidates : []
    }
  };
}

function cell(row, idx) {
  return idx >= 0 && idx < row.length ? String(row[idx] ?? '').trim() : '';
}

function resolveNamePrecedence(correctedName, excelName, fallbackName = '') {
  return (correctedName || excelName || fallbackName || '').trim().replace(/\s+/g, ' ').toUpperCase();
}

export function evaluateBulkRows(rows, headerRowIndex, rawMapping, context) {
  const mapping = { ...emptyMapping(), ...(rawMapping || {}) };
  const master = context?.master;
  const perms = new Set(context?.permanent || []);
  const focus = new Set(context?.focus || []);
  const overrides = context?.overrides || {};
  const knownVolumeUnits = [...VOLUME_DEFAULT_UNITS, ...loadCustomVolumeUnitsSync()];
  const results = [];

  for (let i = headerRowIndex + 1; i < rows.length; i++) {
    const row = rows[i] || [];
    if (row.every(c => String(c ?? '').trim() === '')) continue;

    const rawCode = cell(row, mapping.code);
    const correctedName = cell(row, mapping.correctedName).replace(/\s+/g, ' ').toUpperCase();
    const excelName = cell(row, mapping.name).replace(/\s+/g, ' ').toUpperCase();
    const rawSize = cell(row, mapping.size);
    const rawCopies = cell(row, mapping.copies);
    const rawSp = cell(row, mapping.sp);
    const rawOffer = cell(row, mapping.offer);
    const rawReviewNote = cell(row, mapping.reviewNote);
    const rawMrp = cell(row, mapping.mrp);
    const rawPrice1 = cell(row, mapping.price1);
    const rawPrice2 = cell(row, mapping.price2);
    const rawBoardType = cell(row, mapping.boardType);
    const rawPcs = cell(row, mapping.pcs);
    const rawUnder = cell(row, mapping.underSize);
    const rawDoormat = cell(row, mapping.doormatSize);
    const rawVolume = cell(row, mapping.volume);
    const rawWarranty = cell(row, mapping.warranty);
    const rawQty = cell(row, mapping.qty);
    const rawUnit = cell(row, mapping.unit).toUpperCase();

    const parsedSize = normalizeBulkBoardSize(rawSize);
    const sizeDefaulted = !rawSize && !parsedSize;
    const size = parsedSize || (sizeDefaulted ? '1/8' : '');
    const copyCheck = parseBulkCopiesCell(rawCopies);
    const codeText = barcodeText(rawCode);

    const spParsed = parseBulkPriceCell(rawSp, 'SELLING PRICE');
    const mrpParsed = parseBulkPriceCell(rawMrp, 'MRP');
    const p1Parsed = parseBulkPriceCell(rawPrice1, 'PRICE 1');
    const p2Parsed = parseBulkPriceCell(rawPrice2, 'PRICE 2');
    const typeParsed = parseBulkBoardTypeCell(rawBoardType);
    const pcsParsed = parseBulkPcsCell(rawPcs);
    const underParsed = parseBulkUnderCell(rawUnder);
    const doormatParsed = parseBulkDoormatCell(rawDoormat);
    const volumeParsed = parseVolumeInput(rawVolume, knownVolumeUnits, 'ML');
    const warrantyParsed = parseBulkWarrantyCell(rawWarranty);

    const item = {
      id: `${i}`,
      rowNumber: i + 1,
      rawCode,
      correctedName,
      excelName,
      rawSize,
      rawCopies,
      rawSp,
      rawOffer,
      rawReviewNote,
      rawMrp,
      rawPrice1,
      rawPrice2,
      rawBoardType,
      rawPcs,
      rawUnder,
      rawDoormat,
      rawVolume,
      rawWarranty,
      rawQty,
      rawUnit,
      ruleLabel: '',
      belowCost: null,
      size: size,
      sizeDefaulted,
      copies: copyCheck.ok ? copyCheck.copies : rawCopies,
      copiesDefaulted: copyCheck.ok ? copyCheck.defaulted : false,
      resolvedCode: '',
      isManual: !codeText,
      section: 'REVIEW',
      status: 'REVIEW',
      issues: [],
      warnings: [],
      candidates: [],
      displayName: resolveNamePrecedence(correctedName, excelName, ''),
      sp: spParsed.ok ? spParsed.value : '',
      mrp: mrpParsed.ok ? mrpParsed.value : '',
      price1: p1Parsed.ok ? p1Parsed.value : '',
      price2: p2Parsed.ok ? p2Parsed.value : '',
      kind: 'final',
      pcsParsed,
      underParsed,
      doormatParsed,
      volumeParsed,
      warrantyParsed
    };

    if (rawReviewNote) {
      item.issues.push(rawReviewNote);
    }

    if (!parsedSize && rawSize !== '') {
      item.issues.push(`Invalid board size "${rawSize}"`);
    } else if (sizeDefaulted && mapping.size >= 0) {
      item.warnings.push('Blank board size defaulted to 1/8');
    }
    if (!copyCheck.ok) item.issues.push(copyCheck.reason);
    if (!spParsed.ok) item.issues.push(spParsed.reason);
    if (!mrpParsed.ok) item.issues.push(mrpParsed.reason);
    if (!p1Parsed.ok) item.issues.push(p1Parsed.reason);
    if (!p2Parsed.ok) item.issues.push(p2Parsed.reason);
    if (!typeParsed.ok) item.issues.push(typeParsed.reason);
    if (!pcsParsed.ok) item.issues.push(pcsParsed.reason);
    if (!warrantyParsed.ok) item.issues.push(warrantyParsed.reason);
    if (volumeParsed.invalid) item.issues.push(`Invalid VOLUME AMOUNT "${rawVolume}"`);
    if (underParsed.enabled && doormatParsed.enabled) {
      item.issues.push('Cannot enable both Undergarment Size and Doormat Size');
    }

    const hasDualCols = (!p1Parsed.empty && !p1Parsed.off) || (!p2Parsed.empty && !p2Parsed.off);
    if (!codeText) {
      // Blank CODE -> Code-free Manual NON-CORE Board (works even without REG-STAT)
      item.isManual = true;
      item.section = 'NONCORE';
      if (!item.displayName) {
        item.issues.push('Missing board name for manual entry (blank CODE)');
      }
      if (rawOffer) {
        const offerInstr = parseOfferInstruction(rawOffer);
        if (!offerInstr.ok || offerInstr.kind !== 'direct_sp') {
          item.issues.push('Offer instruction requires a product CODE with Stock Report MRP.');
        }
      }
      let manualKind = 'final';
      if (typeParsed.ok && !typeParsed.empty) {
        manualKind = typeParsed.kind;
      } else if (hasDualCols && spParsed.empty) {
        manualKind = 'dual';
      } else if (mrpParsed.ok && !mrpParsed.empty && !mrpParsed.off && spParsed.ok && !spParsed.empty && mrpParsed.num >= spParsed.num) {
        manualKind = 'save';
      }
      if (manualKind === 'dual') {
        if (!p1Parsed.ok || p1Parsed.empty || p1Parsed.off || !(p1Parsed.num > 0)) {
          item.issues.push('Manual 2 Price Board requires Price 1 > 0');
        }
        if (!p2Parsed.ok || p2Parsed.empty || p2Parsed.off || !(p2Parsed.num > 0)) {
          item.issues.push('Manual 2 Price Board requires Price 2 > 0');
        }
      } else {
        if (!spParsed.ok || spParsed.empty || spParsed.off || !(spParsed.num > 0)) {
          if (!item.issues.some(x => x.includes('SELLING PRICE'))) {
            item.issues.push('Manual NON-CORE board requires a valid Selling Price > 0');
          }
        }
        if (manualKind === 'save') {
          if (!mrpParsed.ok || mrpParsed.empty || mrpParsed.off) {
            item.issues.push('MRP is required for MRP / SAVE board');
          } else if (spParsed.ok && !spParsed.empty && mrpParsed.num < spParsed.num) {
            item.issues.push('MRP must be >= Selling Price for MRP / SAVE board');
          }
        }
      }
      item.kind = manualKind;
      if (item.size && !NONCORE_BOARD_SIZES.includes(item.size)) {
        item.issues.push(`Unsupported NON-CORE size ${item.size}`);
      }
    } else if (!master?.products) {
      item.issues.push('REG-STAT not loaded for product code');
    } else {
      const res = resolveCode(codeText, master, overrides);
      if (res.status === 'MATCH') {
        item.resolvedCode = res.code;
        item.isManual = false;
        const p = res.product;
        const isNonCore = isNonCoreProduct(p);
        item.section = isNonCore ? 'NONCORE' : 'CORE';
        item.displayName = resolveNamePrecedence(correctedName, excelName, verifiedName(res.code, p.name));

        // Reuse shared offer rule engine when OFFER column has an instruction (always uses Stock Report MRP!)
        let offerSpOverride = '';
        let offerLocksStockMrp = false;
        if (rawOffer) {
          const directSp = (!spParsed.empty && !spParsed.off && spParsed.ok) ? spParsed.value : '';
          const evalRes = evaluateOfferForProduct({ offer: rawOffer, retail: directSp }, p);
          item.ruleLabel = evalRes.ruleLabel || rawOffer;
          item.belowCost = evalRes.belowCost || null;
          const usable = evalRes.ok || (!!evalRes.requiredSp && evalRes.reason === 'Current SP unavailable in Stock Report.');
          if (!usable) {
            item.issues.push(evalRes.reason || `Unsupported offer "${rawOffer}"`);
          } else {
            offerSpOverride = evalRes.requiredSp;
            item.sp = offerSpOverride;
            offerLocksStockMrp = true;
            if (evalRes.stockMrp) item.mrp = evalRes.stockMrp;
            if (evalRes.belowCost?.status === 'definite' || evalRes.belowCost?.status === 'rounding_borderline') {
              item.warnings.push(evalRes.belowCost.label);
            }
          }
        }

        if (!item.displayName) item.issues.push('Board name cannot be blank');
        if (item.size && !isNonCore && !CORE_BOARD_SIZES.includes(item.size)) {
          item.issues.push(`Size ${item.size} is NON-CORE only`);
        } else if (item.size && isNonCore && !NONCORE_BOARD_SIZES.includes(item.size)) {
          item.issues.push(`Unsupported size ${item.size}`);
        }

        if (!isNonCore) {
          if (typeParsed.ok && typeParsed.kind === 'dual') {
            item.issues.push('2 Price Board is NON-CORE only');
          }
          const effProd = {
            ...p,
            mrp: offerLocksStockMrp ? p.mrp : ((!mrpParsed.empty && !mrpParsed.off && mrpParsed.ok) ? mrpParsed.value : p.mrp),
            retail: offerSpOverride || ((!spParsed.empty && !spParsed.off && spParsed.ok) ? spParsed.value : p.retail)
          };
          const fmt = boardFormat(effProd, perms, focus);
          if (fmt.error) item.issues.push(`Pricing issue: ${fmt.detail || 'MRP/SP invalid'}`);
          else item.detectedFormat = fmt.format;
          if (pcsParsed.enabled || underParsed.enabled || doormatParsed.enabled || (!volumeParsed.empty && !volumeParsed.off && !volumeParsed.invalid) || warrantyParsed.enabled) {
            item.warnings.push('NON-CORE-only columns (PCS/Size/Volume/Warranty) ignored on CORE product');
          }
        } else {
          const vc = verifiedChoice(res.code);
          item.kind = (typeParsed.ok && !typeParsed.empty) ? typeParsed.kind : (hasDualCols && spParsed.empty && !offerSpOverride ? 'dual' : (vc.noncoreKind || 'final'));
          if (item.kind === 'dual') {
            if (!p1Parsed.ok || p1Parsed.empty || p1Parsed.off || !(p1Parsed.num > 0)) {
              item.issues.push('2 Price Board requires Price 1 > 0');
            }
            if (!p2Parsed.ok || p2Parsed.empty || p2Parsed.off || !(p2Parsed.num > 0)) {
              item.issues.push('2 Price Board requires Price 2 > 0');
            }
          } else {
            const effSpVal = offerSpOverride || ((!spParsed.empty && !spParsed.off && spParsed.ok) ? spParsed.value : String(p.retail || ''));
            const effMrpVal = offerLocksStockMrp ? String(p.mrp || '') : ((!mrpParsed.empty && !mrpParsed.off && mrpParsed.ok) ? mrpParsed.value : String(p.mrp || ''));
            const effSpNum = Number(String(effSpVal).replace(/,/g, ''));
            const effMrpNum = Number(String(effMrpVal).replace(/,/g, ''));
            if (!(effSpNum > 0)) item.issues.push('Invalid Selling Price');
            if (item.kind === 'save' && (!Number.isFinite(effMrpNum) || effMrpNum < effSpNum)) {
              item.issues.push('MRP must be >= Selling Price for MRP / SAVE board');
            }
          }
        }
      } else if (res.status === 'AMBIGUOUS') {
        item.candidates = res.candidates || [];
        item.issues.push(`Ambiguous barcode (${item.candidates.length} matches)`);
      } else {
        item.issues.push(`Not found in REG-STAT (${res.status})`);
      }
    }

    if (item.issues.length === 0 && (item.section === 'CORE' || item.section === 'NONCORE')) {
      item.status = 'READY';
    } else {
      item.status = 'REVIEW';
    }
    results.push(item);
  }
  return results;
}

export function revalidateBulkItem(item, context) {
  const master = context?.master;
  const perms = new Set(context?.permanent || []);
  const focus = new Set(context?.focus || []);
  const issues = [];
  if (item.rawReviewNote) issues.push(item.rawReviewNote);
  let section = 'REVIEW';

  if (item.isManual) {
    section = 'NONCORE';
    if (!String(item.displayName || '').trim()) issues.push('Missing board name');
    if (item.kind === 'dual') {
      const p1Check = parseBulkPriceCell(item.price1, 'PRICE 1');
      const p2Check = parseBulkPriceCell(item.price2, 'PRICE 2');
      if (!p1Check.ok || p1Check.empty || p1Check.off || !(p1Check.num > 0)) issues.push('2 Price Board requires Price 1 > 0');
      if (!p2Check.ok || p2Check.empty || p2Check.off || !(p2Check.num > 0)) issues.push('2 Price Board requires Price 2 > 0');
    } else {
      const spCheck = parseBulkPriceCell(item.sp, 'SELLING PRICE');
      if (!spCheck.ok || spCheck.empty || spCheck.off || !(spCheck.num > 0)) {
        issues.push('Manual NON-CORE board requires valid Selling Price > 0');
      }
      const mrpCheck = parseBulkPriceCell(item.mrp, 'MRP');
      if (!mrpCheck.ok) issues.push(mrpCheck.reason);
      if (item.kind === 'save') {
        if (mrpCheck.empty || mrpCheck.off || !mrpCheck.ok) issues.push('MRP required for MRP / SAVE');
        else if (spCheck.ok && !spCheck.empty && mrpCheck.num < spCheck.num) issues.push('MRP must be >= Selling Price');
      }
    }
    if (!item.size) {
      issues.push(item.rawSize ? `Invalid board size "${item.rawSize}"` : 'Board size is required');
    } else if (!NONCORE_BOARD_SIZES.includes(item.size)) {
      issues.push(`Size ${item.size} invalid for NON-CORE`);
    }
  } else {
    let resolvedCode = item.resolvedCode;
    if (!resolvedCode && item.rawCode && master?.products) {
      const res = resolveCode(barcodeText(item.rawCode), master, context?.overrides || {});
      if (res.status === 'MATCH') resolvedCode = res.code;
    }
    const p = resolvedCode ? master?.products?.[resolvedCode] : null;
    if (!p) {
      issues.push(master?.products ? 'Product not resolved in REG-STAT' : 'REG-STAT not loaded');
    } else {
      const isNonCore = isNonCoreProduct(p);
      section = isNonCore ? 'NONCORE' : 'CORE';
      if (item.rawOffer) {
        const evalRes = evaluateOfferForProduct({ offer: item.rawOffer, retail: item.sp || '' }, p);
        item.ruleLabel = evalRes.ruleLabel || item.rawOffer;
        item.belowCost = evalRes.belowCost || null;
        const usable = evalRes.ok || (!!evalRes.requiredSp && evalRes.reason === 'Current SP unavailable in Stock Report.');
        if (!usable) {
          issues.push(evalRes.reason || `Unsupported offer "${item.rawOffer}"`);
        } else {
          item.sp = evalRes.requiredSp;
          if (evalRes.stockMrp) item.mrp = evalRes.stockMrp;
        }
      }
      const allowed = isNonCore ? NONCORE_BOARD_SIZES : CORE_BOARD_SIZES;
      if (!item.size) {
        issues.push(item.rawSize ? `Invalid board size "${item.rawSize}"` : 'Board size is required');
      } else if (!allowed.includes(item.size)) {
        issues.push(`Size ${item.size} invalid for ${section}`);
      }
      if (!isNonCore) {
        if (item.kind === 'dual') issues.push('2 Price Board is NON-CORE only');
        const effProd = { ...p, mrp: item.rawOffer ? p.mrp : (item.mrp || p.mrp), retail: item.sp || p.retail };
        const fmt = boardFormat(effProd, perms, focus);
        if (fmt.error) issues.push(`Pricing issue: ${fmt.detail || 'MRP/SP'}`);
        else item.detectedFormat = fmt.format;
      } else if (item.kind === 'dual') {
        const p1Check = parseBulkPriceCell(item.price1, 'PRICE 1');
        const p2Check = parseBulkPriceCell(item.price2, 'PRICE 2');
        if (!p1Check.ok || p1Check.empty || p1Check.off || !(p1Check.num > 0)) issues.push('2 Price Board requires Price 1 > 0');
        if (!p2Check.ok || p2Check.empty || p2Check.off || !(p2Check.num > 0)) issues.push('2 Price Board requires Price 2 > 0');
      } else {
        const effSp = Number(String(item.sp || p.retail || '').replace(/,/g, ''));
        const effMrp = Number(String(item.rawOffer ? (p.mrp || '') : (item.mrp || p.mrp || '')).replace(/,/g, ''));
        if (!(effSp > 0)) issues.push('Invalid Selling Price');
        if (item.kind === 'save' && (!Number.isFinite(effMrp) || effMrp < effSp)) {
          issues.push('MRP must be >= Selling Price');
        }
      }
    }
    item.resolvedCode = resolvedCode || '';
  }

  const copyCheck = parseBulkCopiesCell(String(item.copies ?? ''));
  if (!copyCheck.ok) {
    issues.push(copyCheck.reason);
  } else {
    item.copies = copyCheck.copies;
    item.copiesDefaulted = copyCheck.defaulted;
  }
  if (!String(item.displayName || '').trim() && !issues.some(x => x.includes('name'))) {
    issues.push('Board name cannot be blank');
  }
  item.section = issues.length === 0 ? section : 'REVIEW';
  item.status = issues.length === 0 ? 'READY' : 'REVIEW';
  item.issues = issues;
  return item;
}

export function buildBulkNonCorePayload(item) {
  const payload = {
    isManual: !!item.isManual,
    code: item.isManual ? '' : item.resolvedCode,
    name: item.displayName,
    size: item.size,
    copies: Number(item.copies),
    kind: item.kind === 'dual' ? 'dual' : (item.kind === 'save' ? 'save' : 'final')
  };
  if (item.sp !== '' && item.sp !== undefined) payload.sp = item.sp;
  else if (!item.isManual && isExplicitOffValue(item.rawSp)) payload.sp = '';
  if (item.mrp !== '' && item.mrp !== undefined) payload.mrp = item.mrp;
  else if (!item.isManual && isExplicitOffValue(item.rawMrp)) payload.mrp = '';
  if (item.price1 !== '' && item.price1 !== undefined) payload.price1 = item.price1;
  if (item.price2 !== '' && item.price2 !== undefined) payload.price2 = item.price2;

  const pPcs = item.pcsParsed;
  if (pPcs && !pPcs.empty) {
    payload.infoPcs = !pPcs.off && pPcs.enabled;
    payload.pcs = payload.infoPcs ? pPcs.value : '';
  }
  const pUnder = item.underParsed;
  if (pUnder && !pUnder.empty) {
    payload.infoUnder = !pUnder.off && pUnder.enabled;
    payload.underSize = payload.infoUnder ? pUnder.value : '';
  }
  const pMat = item.doormatParsed;
  if (pMat && !pMat.empty) {
    payload.infoHome = !pMat.off && pMat.enabled;
    payload.homeDims = payload.infoHome ? pMat.dims : '';
    payload.homeUnit = payload.infoHome ? pMat.unit : 'CM';
    payload.homeSize = payload.infoHome ? pMat.formatted : '';
  }
  const pVol = item.volumeParsed;
  if (pVol && !pVol.empty && !pVol.invalid) {
    payload.infoVolume = !pVol.off;
    payload.volumeAmount = payload.infoVolume ? pVol.amount : '';
    payload.volumeUnit = payload.infoVolume ? pVol.unit : 'ML';
  }
  const pWar = item.warrantyParsed;
  if (pWar && !pWar.empty) {
    payload.infoWarranty = !pWar.off && pWar.enabled;
    payload.warrantyDuration = payload.infoWarranty ? pWar.duration : '1';
    payload.warrantyUnit = payload.infoWarranty ? pWar.unit : 'YEAR';
    payload.warrantyText = payload.infoWarranty ? pWar.text : '';
  }
  return payload;
}

export function buildBulkCorePayload(item) {
  return {
    code: item.resolvedCode,
    name: item.displayName,
    size: item.size,
    copies: Number(item.copies),
    qty: item.rawQty && !isExplicitOffValue(item.rawQty) ? item.rawQty : (isExplicitOffValue(item.rawQty) ? '' : undefined),
    unit: item.rawUnit && !isExplicitOffValue(item.rawUnit) ? item.rawUnit : (isExplicitOffValue(item.rawUnit) ? '' : undefined),
    mrpOverride: item.mrp || undefined,
    spOverride: item.sp || undefined
  };
}

function readFileAsRawBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const s = String(reader.result || '');
      const idx = s.indexOf(',');
      resolve(idx >= 0 ? s.slice(idx + 1) : s);
    };
    reader.onerror = () => reject(reader.error || Error('Could not read image file.'));
    reader.readAsDataURL(file);
  });
}

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|bmp|heic|heif)$/i;

export async function readBulkFileSheets(file) {
  const name = file.name || 'file';
  const ext = (name.match(/\.[^.]+$/) || [''])[0].toLowerCase();
  const mime = String(file.type || '').toLowerCase();
  if (mime.startsWith('image/') || IMAGE_EXT_RE.test(name)) {
    const b64 = await readFileAsRawBase64(file);
    const ocrPayload = await runTableOcr(b64, 'ftb-ocr');
    const parsed = parseOcrTablePayload(ocrPayload);
    if (typeof window !== 'undefined') window.auremLogEvent?.('INFO', 'bulk_ocr', 'table_parsed', { result: parsed.items.length ? 'ok' : 'empty', detail: `rows=${parsed.items.length}` });
    if (!parsed.items.length) {
      throw Error('No readable product/offer rows found in this photo. Try a clearer crop or import Excel/CSV.');
    }
    const rows = [
      ['CODE', 'ITEM NAME', 'MRP', 'NEW SP', 'OFFER', 'REVIEW NOTE'],
      ...parsed.items.map(it => [
        it.code || '',
        it.name || '',
        it.mrp || '',
        it.retail || '',
        it.offer || '',
        it.needsReview ? (it.reviewReason || 'Uncertain OCR row — verify manually.') : ''
      ])
    ];
    return [{ name: `OCR: ${name}`, rows }];
  }
  if (ext === '.xlsx') {
    const rawSheets = await parseXlsxAll(file);
    return rawSheets.filter(s => Array.isArray(s.rows) && s.rows.some(r => r.some(c => String(c ?? '').trim() !== '')));
  }
  const buf = new Uint8Array(await file.arrayBuffer());
  if (ext === '.xls') {
    if (isLegacyBinaryXls(buf)) {
      throw Error('Legacy binary .xls cannot be read offline. Save as .xlsx or .csv first.');
    }
    const enc = detectTextEncoding(buf.subarray(0, 65536));
    const text = new TextDecoder(enc).decode(buf);
    if (/<(?:table|tr)\b/i.test(text.slice(0, 20000))) {
      const htmlRows = parseHtmlTableRows(text);
      if (htmlRows.length) return [{ name, rows: htmlRows }];
    }
    const delim = (text.slice(0, 4000).match(/\t/g)?.length || 0) > (text.slice(0, 4000).match(/,/g)?.length || 0) ? '\t' : ',';
    return [{ name, rows: parseDelimited(text, delim) }];
  }
  const enc = detectTextEncoding(buf.subarray(0, 65536));
  const text = new TextDecoder(enc).decode(buf);
  const delim = ext === '.tsv' || (text.slice(0, 4000).match(/\t/g)?.length || 0) > (text.slice(0, 4000).match(/,/g)?.length || 0) ? '\t' : ',';
  const rows = parseDelimited(text, delim);
  return [{ name, rows }];
}

export function mountBulkExcel({ getContext, toast, setAppMode, selectTab, addBulkCoreBoards, addBulkNonCoreBoards }) {
  const root = document.getElementById('bulkExcelMount');
  if (!root) return;

  let sheets = [];
  let selectedSheetIdx = 0;
  let headerRowIndex = 0;
  let headers = [];
  let mapping = emptyMapping();
  let items = [];
  let filterMode = 'ALL';
  let pushInFlight = false;
  let lastPushSig = '';
  let lastPushAt = 0;

  root.innerHTML = `<section class="card bulk-excel-card">
    <div class="section-title"><h2>FILE TO BOARDS</h2><span class="tag">Files &amp; Photos</span></div>
    <label class="upload">IMPORT FILE / BOARDS <span>XLSX, XLS, CSV, TSV, TXT, photo/screenshot · blank CODE = Manual NON-CORE</span><input id="bulkExcelFile" type="file" accept=".xlsx,.xls,.csv,.tsv,.txt,image/*"><span id="bulkExcelFileName" class="file-name">No file or photo selected</span></label>
    <div class="action-grid" style="margin-top:6px">
      <label class="action ghost" style="text-align:center;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:6px;min-height:44px">
        Camera Photo / OCR<input id="bulkExcelCamera" type="file" accept="image/*" capture="environment" class="hidden">
      </label>
      <label class="action ghost" style="text-align:center;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:6px;min-height:44px">
        Pick Screenshot / Photo<input id="bulkExcelPhoto" type="file" accept="image/*" class="hidden">
      </label>
    </div>
    <div id="bulkSheetBar" class="hidden">
      <div class="input-grid">
        <label class="field">Worksheet<select id="bulkSheetSelect"></select></label>
        <label class="field">Push mode<select id="bulkPushMode"><option value="merge">Merge with active boards</option><option value="replace">Replace active floor walk boards</option></select></label>
      </div>
      <details id="bulkMappingBox" class="bulk-mapping-box">
        <summary>Column mapping &amp; detected fields</summary>
        <div class="input-grid" style="margin-top:8px">
          <label class="field">CODE<select id="bulkMapCode"></select></label>
          <label class="field">CORRECTED NAME<select id="bulkMapCorrectedName"></select></label>
          <label class="field">ITEM NAME<select id="bulkMapName"></select></label>
          <label class="field">BOARD SIZE<select id="bulkMapSize"></select></label>
          <label class="field">PHYSICAL COPIES<select id="bulkMapCopies"></select></label>
          <label class="field">SELLING PRICE<select id="bulkMapSp"></select></label>
          <label class="field">OFFER / RULE<select id="bulkMapOffer"></select></label>
          <label class="field">MRP<select id="bulkMapMrp"></select></label>
          <label class="field">PRICE 1<select id="bulkMapPrice1"></select></label>
          <label class="field">PRICE 2<select id="bulkMapPrice2"></select></label>
          <label class="field">ONLY BOARD TYPE<select id="bulkMapBoardType"></select></label>
          <label class="field">PCS SET<select id="bulkMapPcs"></select></label>
          <label class="field">UNDERGARMENT SIZE<select id="bulkMapUnder"></select></label>
          <label class="field">DOORMAT SIZE<select id="bulkMapDoormat"></select></label>
          <label class="field">VOLUME AMOUNT<select id="bulkMapVolume"></select></label>
          <label class="field">WARRANTY (combined)<select id="bulkMapWarranty"></select></label>
          <label class="field">CORE QTY<select id="bulkMapQty"></select></label>
          <label class="field">CORE UNIT<select id="bulkMapUnit"></select></label>
        </div>
        <button type="button" id="bulkReanalyze" class="action ghost" style="margin-top:8px">Re-validate rows with selected columns</button>
      </details>
      <label class="field checkbox-label" style="margin-top:8px"><span><input id="bulkRememberSettings" type="checkbox"> Remember settings permanently for coded products (only applies when checked)</span></label>
    </div>
    <div id="bulkSummaryNotice" class="notice">Ready (accepts XLSX, XLS, CSV, TSV, TXT, photos &amp; camera OCR; blank CODE creates Manual NON-CORE boards)</div>
    <div id="bulkReviewPanel" class="hidden">
      <div class="counters bulk-counters">
        <div><b id="bulkCountCore">0</b><span>CORE valid</span></div>
        <div><b id="bulkCountNonCore">0</b><span>NON-CORE valid</span></div>
        <div><b id="bulkCountReview">0</b><span>Invalid</span></div>
        <div><b id="bulkTotalPhysical">0</b><span>Copies</span></div>
      </div>
      <div id="bulkValidationSummary" class="notice hidden"></div>
      <div class="history-filter-row bulk-filter-row" role="group" aria-label="Filter bulk rows">
        <button type="button" class="action ghost active" data-bulk-filter="ALL">All</button>
        <button type="button" class="action ghost" data-bulk-filter="CORE">CORE</button>
        <button type="button" class="action ghost" data-bulk-filter="NONCORE">NON-CORE</button>
        <button type="button" class="action ghost" data-bulk-filter="REVIEW">Invalid</button>
      </div>
      <div id="bulkRowsList" class="bulk-rows-list"></div>
      <div class="action-grid">
        <button type="button" id="bulkPushCore" class="action primary">Prepare CORE Boards</button>
        <button type="button" id="bulkPushNonCore" class="action primary">Prepare NON-CORE Boards</button>
      </div>
      <button type="button" id="bulkPushBoth" class="action ghost">Prepare Both CORE &amp; NON-CORE Together</button>
    </div>
  </section>`;

  const $ = id => document.getElementById(id);

  function renderMappingControls() {
    const opts = '<option value="-1">(Not mapped)</option>' + headers.map((h, i) => `<option value="${i}">${esc(h || `Column ${i + 1}`)}</option>`).join('');
    const copiesOpts = '<option value="-1">(Default 1 copy)</option>' + headers.map((h, i) => `<option value="${i}">${esc(h || `Column ${i + 1}`)}</option>`).join('');
    const bindSel = (id, val, listHtml = opts) => {
      const el = $(id);
      if (!el) return;
      el.innerHTML = listHtml;
      el.value = String(val ?? -1);
    };
    bindSel('bulkMapCode', mapping.code);
    bindSel('bulkMapCorrectedName', mapping.correctedName);
    bindSel('bulkMapName', mapping.name);
    bindSel('bulkMapSize', mapping.size);
    bindSel('bulkMapCopies', mapping.copies, copiesOpts);
    bindSel('bulkMapSp', mapping.sp);
    bindSel('bulkMapOffer', mapping.offer);
    bindSel('bulkMapMrp', mapping.mrp);
    bindSel('bulkMapPrice1', mapping.price1);
    bindSel('bulkMapPrice2', mapping.price2);
    bindSel('bulkMapBoardType', mapping.boardType);
    bindSel('bulkMapPcs', mapping.pcs);
    bindSel('bulkMapUnder', mapping.underSize);
    bindSel('bulkMapDoormat', mapping.doormatSize);
    bindSel('bulkMapVolume', mapping.volume);
    bindSel('bulkMapWarranty', mapping.warranty);
    bindSel('bulkMapQty', mapping.qty);
    bindSel('bulkMapUnit', mapping.unit);
  }

  function runEvaluation() {
    const ctx = getContext() || {};
    if (!sheets.length) return;
    if (selectedSheetIdx === -1) {
      items = [];
      for (const sh of sheets) {
        const det = detectBulkColumns(sh.rows);
        const effMap = { ...det.mapping };
        for (const k of Object.keys(mapping)) {
          if (mapping[k] >= 0) effMap[k] = mapping[k];
        }
        const part = evaluateBulkRows(sh.rows, det.headerRowIndex, effMap, ctx).map((x, k) => ({ ...x, id: `${sh.name}:${k}`, sheet: sh.name }));
        items.push(...part);
      }
    } else {
      const sh = sheets[selectedSheetIdx];
      items = evaluateBulkRows(sh.rows, headerRowIndex, mapping, ctx).map(x => ({ ...x, sheet: sh.name }));
    }
    lastPushSig = '';
    renderPreview();
  }

  function renderPreview() {
    const readyCore = items.filter(x => x.status === 'READY' && x.section === 'CORE');
    const readyNc = items.filter(x => x.status === 'READY' && x.section === 'NONCORE');
    const review = items.filter(x => x.status !== 'READY');
    const warnings = items.filter(x => x.status === 'READY' && x.warnings?.length);
    const totalPhysical = [...readyCore, ...readyNc].reduce((n, x) => n + (Number(x.copies) || 1), 0);

    $('bulkCountCore').textContent = String(readyCore.length);
    $('bulkCountNonCore').textContent = String(readyNc.length);
    $('bulkCountReview').textContent = String(review.length);
    $('bulkTotalPhysical').textContent = String(totalPhysical);

    $('bulkReviewPanel').classList.toggle('hidden', !items.length);
    $('bulkPushCore').disabled = !readyCore.length;
    $('bulkPushNonCore').disabled = !readyNc.length;
    $('bulkPushBoth').disabled = !(readyCore.length + readyNc.length);

    if (items.length) {
      const validCount = readyCore.length + readyNc.length;
      const tone = review.length ? 'warn' : 'good';
      $('bulkSummaryNotice').className = 'notice ' + tone;
      $('bulkSummaryNotice').textContent = `Valid: ${validCount} (${readyCore.length} CORE, ${readyNc.length} NON-CORE · ${totalPhysical} copies) · Warnings: ${warnings.length} · Invalid: ${review.length}`;

      const valBox = $('bulkValidationSummary');
      if (valBox) {
        if (review.length || warnings.length) {
          const parts = [];
          if (review.length) parts.push(`${review.length} row(s) need review — tap Invalid to inspect details.`);
          if (warnings.length) parts.push(`${warnings.length} row(s) have warnings.`);
          valBox.textContent = parts.join(' · ');
          valBox.className = 'notice ' + (review.length ? 'warn' : '');
          valBox.classList.remove('hidden');
        } else {
          valBox.classList.add('hidden');
        }
      }
    }

    document.querySelectorAll('[data-bulk-filter]').forEach(btn => btn.classList.toggle('active', btn.dataset.bulkFilter === filterMode));
    const shown = items.filter(x => filterMode === 'ALL' || (filterMode === 'REVIEW' ? x.status !== 'READY' : x.section === filterMode));

    const listEl = $('bulkRowsList');
    if (!shown.length) {
      listEl.innerHTML = '<p class="quiet">No rows in this filter.</p>';
      return;
    }
    const maxRender = 200;
    const slice = shown.slice(0, maxRender);
    listEl.innerHTML = slice.map(it => {
      const sizeList = it.section === 'CORE'
        ? (it.size === '1/9' ? CORE_BOARD_SIZES : CORE_SELECTABLE_SIZES)
        : NONCORE_BOARD_SIZES;
      const badgeClass = it.status === 'READY' ? 'tag' : 'tag bulk-review-tag';
      const candHtml = it.candidates?.length
        ? `<label class="field">Select matching REG-STAT product<select data-bulk-cand="${esc(it.id)}"><option value="">Choose match…</option>${it.candidates.map(c => `<option value="${esc(c)}">${esc(c)} — ${esc(getContext()?.master?.products?.[c]?.name || '')}</option>`).join('')}</select></label>`
        : '';
      const extras = [
        it.ruleLabel ? `Rule: ${it.ruleLabel}` : '',
        it.kind === 'dual'
          ? [it.price1 ? `P1 ₹${it.price1}` : '', it.price2 ? `P2 ₹${it.price2}` : '', '2 PRICE'].filter(Boolean).join(' · ')
          : [it.sp ? `SP ₹${it.sp}` : '', it.mrp ? `MRP ₹${it.mrp}` : (it.isManual ? 'FINAL ONLY' : '')].filter(Boolean).join(' · '),
        it.detectedFormat ? `Format: ${it.detectedFormat}` : '',
        it.pcsParsed?.enabled ? `${it.pcsParsed.value} PCS SET` : '',
        it.underParsed?.enabled ? `SIZE ${it.underParsed.value}` : '',
        it.doormatParsed?.enabled ? `SIZE ${it.doormatParsed.formatted}` : '',
        it.volumeParsed && !it.volumeParsed.empty && !it.volumeParsed.off ? it.volumeParsed.formatted : '',
        it.warrantyParsed?.enabled ? it.warrantyParsed.text : ''
      ].filter(Boolean);
      const priceInputsHtml = it.kind === 'dual'
        ? `<label class="field">Price 1 ₹<input type="number" min="0.01" step="0.01" data-bulk-p1="${esc(it.id)}" value="${esc(it.price1 || '')}"></label><label class="field">Price 2 ₹<input type="number" min="0.01" step="0.01" data-bulk-p2="${esc(it.id)}" value="${esc(it.price2 || '')}"></label>`
        : (it.isManual ? `<label class="field">SP ₹<input type="number" min="0.01" step="0.01" data-bulk-sp="${esc(it.id)}" value="${esc(it.sp || '')}"></label><label class="field">MRP ₹ (optional)<input type="number" min="0.01" step="0.01" data-bulk-mrp="${esc(it.id)}" value="${esc(it.mrp || '')}"></label>` : '');
      return `<div class="bulk-row-card" data-bulk-id="${esc(it.id)}">
        <div class="section-title">
          <strong>Row ${it.rowNumber} · ${esc(it.isManual ? 'MANUAL (NO CODE)' : (it.resolvedCode || it.rawCode))}</strong>
          <span class="${badgeClass}">${it.status === 'READY' ? (it.isManual ? 'MANUAL NON-CORE' : it.section) : 'INVALID'}</span>
        </div>
        ${it.issues.length ? `<div class="notice error">${esc(it.issues.join(' · '))}</div>` : ''}
        ${it.warnings?.length ? `<div class="notice warn">${esc(it.warnings.join(' · '))}</div>` : ''}
        ${extras.length ? `<div class="subline" style="margin-bottom:5px">${esc(extras.join(' · '))}</div>` : ''}
        ${candHtml}
        <div class="input-grid">
          <label class="field">Board name<input type="text" data-bulk-name="${esc(it.id)}" value="${esc(it.displayName)}"></label>
          <label class="field">Board size<select data-bulk-size="${esc(it.id)}">${!it.size ? `<option value="" selected>Invalid (${esc(it.rawSize || 'blank')})</option>` : ''}${sizeList.map(sz => `<option value="${sz}"${sz === it.size ? ' selected' : ''}>${it.section === 'CORE' ? (sz === '1/9' ? '1/9 (Legacy)' : coreSizeLabel(sz)) : sz}</option>`).join('')}</select></label>
          <label class="field">Copies<input type="number" min="1" max="300" step="1" data-bulk-copies="${esc(it.id)}" value="${esc(String(it.copies ?? ''))}"></label>
          ${priceInputsHtml}
        </div>
      </div>`;
    }).join('') + (shown.length > maxRender ? `<p class="mini">Showing first ${maxRender} of ${shown.length} rows in preview; all valid rows will be prepared.</p>` : '');
  }

  async function handleBulkFileInput(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    $('bulkExcelFileName').textContent = file.name;
    const isImg = String(file.type || '').toLowerCase().startsWith('image/') || IMAGE_EXT_RE.test(file.name || '');
    if (isImg) {
      $('bulkSummaryNotice').className = 'notice';
      $('bulkSummaryNotice').textContent = 'Scanning photo with on-device OCR…';
    }
    try {
      sheets = await readBulkFileSheets(file);
      if (!sheets.length) throw Error('No non-empty rows found in file.');
      const shSel = $('bulkSheetSelect');
      shSel.innerHTML = sheets.map((s, i) => `<option value="${i}">${esc(s.name)} (${Math.max(0, s.rows.length - 1)} rows)</option>`).join('') + (sheets.length > 1 ? '<option value="-1">All worksheets combined</option>' : '');
      selectedSheetIdx = 0;
      shSel.value = '0';
      const det = detectBulkColumns(sheets[0].rows);
      headerRowIndex = det.headerRowIndex;
      headers = det.headers;
      mapping = det.mapping;
      $('bulkSheetBar').classList.remove('hidden');
      renderMappingControls();
      runEvaluation();
    } catch (err) {
      $('bulkSummaryNotice').textContent = 'FILE TO BOARDS read failed: ' + err.message;
      $('bulkSummaryNotice').className = 'notice error';
      $('bulkReviewPanel').classList.add('hidden');
      toast('FILE TO BOARDS failed: ' + err.message);
    } finally {
      e.target.value = '';
    }
  }

  $('bulkExcelFile')?.addEventListener('change', handleBulkFileInput);
  $('bulkExcelCamera')?.addEventListener('change', handleBulkFileInput);
  $('bulkExcelPhoto')?.addEventListener('change', handleBulkFileInput);

  $('bulkSheetSelect')?.addEventListener('change', e => {
    selectedSheetIdx = Number(e.target.value);
    const refSheet = sheets[selectedSheetIdx >= 0 ? selectedSheetIdx : 0];
    const det = detectBulkColumns(refSheet.rows);
    headerRowIndex = det.headerRowIndex;
    headers = det.headers;
    mapping = det.mapping;
    renderMappingControls();
    runEvaluation();
  });

  $('bulkReanalyze')?.addEventListener('click', () => {
    mapping = {
      code: Number($('bulkMapCode').value),
      correctedName: Number($('bulkMapCorrectedName').value),
      name: Number($('bulkMapName').value),
      size: Number($('bulkMapSize').value),
      copies: Number($('bulkMapCopies').value),
      sp: Number($('bulkMapSp').value),
      offer: Number($('bulkMapOffer').value),
      reviewNote: mapping.reviewNote ?? -1,
      mrp: Number($('bulkMapMrp').value),
      price1: Number($('bulkMapPrice1').value),
      price2: Number($('bulkMapPrice2').value),
      boardType: Number($('bulkMapBoardType').value),
      pcs: Number($('bulkMapPcs').value),
      underSize: Number($('bulkMapUnder').value),
      doormatSize: Number($('bulkMapDoormat').value),
      volume: Number($('bulkMapVolume').value),
      warranty: Number($('bulkMapWarranty').value),
      qty: Number($('bulkMapQty').value),
      unit: Number($('bulkMapUnit').value)
    };
    runEvaluation();
  });

  root.querySelectorAll('[data-bulk-filter]').forEach(btn => {
    btn.addEventListener('click', () => { filterMode = btn.dataset.bulkFilter; renderPreview(); });
  });

  $('bulkRowsList')?.addEventListener('change', e => {
    const t = e.target;
    const id = t.dataset.bulkCand || t.dataset.bulkName || t.dataset.bulkSize || t.dataset.bulkCopies || t.dataset.bulkSp || t.dataset.bulkMrp || t.dataset.bulkP1 || t.dataset.bulkP2;
    if (!id) return;
    const it = items.find(x => x.id === id);
    if (!it) return;
    if (t.dataset.bulkCand) {
      it.resolvedCode = t.value;
      it.isManual = false;
      it.rawReviewNote = '';
      const p = getContext()?.master?.products?.[it.resolvedCode];
      if (p && !it.displayName) it.displayName = verifiedName(it.resolvedCode, p.name);
    } else if (t.dataset.bulkName) {
      it.displayName = String(t.value || '').trim().replace(/\s+/g, ' ').toUpperCase();
    } else if (t.dataset.bulkSize) {
      it.size = t.value;
    } else if (t.dataset.bulkCopies) {
      it.copies = t.value;
    } else if (t.dataset.bulkSp !== undefined) {
      it.sp = String(t.value || '').trim();
      it.rawReviewNote = '';
    } else if (t.dataset.bulkMrp !== undefined) {
      it.mrp = String(t.value || '').trim();
      if (it.kind !== 'dual') it.kind = it.mrp ? 'save' : 'final';
    } else if (t.dataset.bulkP1 !== undefined) {
      it.price1 = String(t.value || '').trim();
    } else if (t.dataset.bulkP2 !== undefined) {
      it.price2 = String(t.value || '').trim();
    }
    revalidateBulkItem(it, getContext());
    renderPreview();
  });

  async function pushBoards(target) {
    if (pushInFlight) return toast('Batch push already in progress…');
    if (typeof window !== 'undefined' && typeof window.auremEnsureOwnerAccess === 'function') {
      const ok = await window.auremEnsureOwnerAccess();
      if (!ok) return;
    }
    const mode = $('bulkPushMode')?.value || 'merge';
    const rememberSettings = !!$('bulkRememberSettings')?.checked;
    const readyCore = items.filter(x => x.status === 'READY' && x.section === 'CORE');
    const readyNc = items.filter(x => x.status === 'READY' && x.section === 'NONCORE');

    const sig = JSON.stringify({
      target, mode, rememberSettings,
      core: (target === 'CORE' || target === 'BOTH') ? readyCore.map(x => [x.id, x.resolvedCode, x.displayName, x.size, x.copies]) : [],
      nc: (target === 'NONCORE' || target === 'BOTH') ? readyNc.map(x => [x.id, x.resolvedCode, x.displayName, x.size, x.copies, x.kind, x.sp, x.mrp, x.price1, x.price2]) : []
    });
    if (sig === lastPushSig && (Date.now() - lastPushAt) < 10000) {
      return toast('These exact bulk boards were already pushed.');
    }

    pushInFlight = true;
    try {
      const msg = [];
      if ((target === 'CORE' || target === 'BOTH') && readyCore.length) {
        const corePayloads = readyCore.map(buildBulkCorePayload);
        const res = await addBulkCoreBoards(corePayloads, { mode, rememberSettings });
        if (rememberSettings) {
          for (const entry of corePayloads) {
            if (/^\d{9}$/.test(entry.code)) {
              await saveVerified(entry.code, {
                name: entry.name,
                size: entry.size,
                coreSize: entry.size,
                ...(entry.qty !== undefined ? { qty: entry.qty } : {}),
                ...(entry.unit !== undefined ? { unit: entry.unit } : {}),
                kind: 'core'
              });
            }
          }
        }
        msg.push(`CORE: ${res.added} added, ${res.updated} updated`);
      }
      if ((target === 'NONCORE' || target === 'BOTH') && readyNc.length) {
        const ncPayloads = readyNc.map(buildBulkNonCorePayload);
        const res = await addBulkNonCoreBoards(ncPayloads, { mode, rememberSettings });
        msg.push(`NON-CORE: ${res.added} added, ${res.updated} updated`);
      }
      lastPushSig = sig;
      lastPushAt = Date.now();
      toast(msg.join(' · ') || 'No valid boards ready to push.');
      if (target === 'CORE' && readyCore.length) {
        setAppMode('core');
        selectTab('boards');
      } else if (target === 'NONCORE' && readyNc.length) {
        setAppMode('noncore');
        document.querySelector('#noncoreMount [data-nsub="boards"]')?.click();
      }
    } finally {
      pushInFlight = false;
    }
  }

  $('bulkPushCore')?.addEventListener('click', () => pushBoards('CORE').catch(e => toast(e.message)));
  $('bulkPushNonCore')?.addEventListener('click', () => pushBoards('NONCORE').catch(e => toast(e.message)));
  $('bulkPushBoth')?.addEventListener('click', () => pushBoards('BOTH').catch(e => toast(e.message)));
  window.addEventListener('aurem-master-updated', () => {
    if (sheets.length) runEvaluation();
  });
}
