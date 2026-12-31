/* ============================================================================
 * AUREM — VKF9 Below Cost Checker (Read-Only)
 * ----------------------------------------------------------------------------
 * Reuses REG-STAT (master.products) + persistent ITEM_MASTER_EXPORT CSV/XLSX.
 * Handles unquoted commas inside product descriptions safely by anchoring the
 * leading Item_Id column and trailing fixed permission columns.
 * Exact BigInt math for Actual Below Cost % and Minimum Permitted SP.
 * NO IT Head reporting, NO email, NO suggested permission increases.
 * ============================================================================ */

import { normalizeBansal, parseMoneyCents, money, parseDelimited } from './core.js';

export const ITEM_MASTER_STORAGE_KEY = 'auremItemMasterExportV1';

const ID_HEADERS = new Set(['ITEM ID', 'ITEMID', 'CODE', 'ITEM CODE', 'ITEMCODE', 'BANSAL CODE', 'PRODUCT CODE', 'ART NO']);
const ALLOW_HEADERS = new Set([
  'ALLOW SELLING PRICE BELOW COST', 'ALLOW BELOW COST', 'BELOW COST ALLOWED',
  'ALLOW SP BELOW COST', 'ALLOW BELOW COST SP', 'IS BELOW COST ALLOWED'
]);
const PCT_HEADERS = new Set([
  'BELOW COST PERCENT', 'BELOW COST PCT', 'BELOW COST %', 'MAX BELOW COST %',
  'MAX BELOW COST PERCENT', 'ALLOWED BELOW COST %', 'ALLOWED BELOW COST PERCENT'
]);
const NAME_HEADERS = new Set(['ITEM NAME', 'ITEMNAME', 'DESCRIPTION', 'ITEM DESCRIPTION', 'PRODUCT NAME']);

function normHdr(raw) {
  return String(raw ?? '')
    .replace(/^\uFEFF/, '')
    .toUpperCase()
    .replace(/[._\-\/:()\[\]]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanText(raw) {
  return String(raw ?? '').replace(/^\uFEFF/, '').trim().replace(/\s+/g, ' ');
}

function cleanCode(raw) {
  let s = String(raw ?? '').replace(/^\uFEFF/, '').trim().replace(/^'+/, '').trim();
  if (!s) return '';
  if (/^\d+(?:\.0+)$/.test(s)) s = s.replace(/\.0+$/, '');
  s = s.replace(/\s+/g, '');
  if (!/^\d+$/.test(s)) return '';
  return s.length <= 9 ? normalizeBansal(s) : s;
}

function parseBoolStrict(raw) {
  const s = cleanText(raw).toUpperCase();
  if (['YES', 'Y', 'TRUE', '1'].includes(s)) return { ok: true, value: true };
  if (['NO', 'N', 'FALSE', '0'].includes(s)) return { ok: true, value: false };
  return { ok: false };
}

function parsePctRatioStrict(raw, { allowBlankZero = false } = {}) {
  const s = cleanText(raw).replace(/%/g, '').trim();
  if (!s) {
    if (allowBlankZero) return { ok: true, pctText: '0', numStr: '0', denStr: '1' };
    return { ok: false, reason: 'Missing Below_Cost_Percent.' };
  }
  if (!/^\d+(?:\.\d{1,6})?$/.test(s)) {
    return { ok: false, reason: `Invalid Below_Cost_Percent "${s}".` };
  }
  const [whole, frac = ''] = s.split('.');
  const den = 10n ** BigInt(frac.length);
  const num = BigInt(whole) * den + BigInt(frac || '0');
  if (num < 0n || num > 100n * den) {
    return { ok: false, reason: `Below_Cost_Percent ${s}% out of range (0–100).` };
  }
  const pctText = s.replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '') || '0';
  return { ok: true, pctText, numStr: num.toString(), denStr: den.toString() };
}

function parseSignedMoneyStrict(raw) {
  const s = String(raw ?? '').trim().replace(/^[₹]|^(?:RS\.?|INR)\s*/gi, '').replace(/,/g, '').trim();
  if (!s || s === '-' || s === '—' || /^N\/?A$/i.test(s)) return null;
  if (/^-\d+(?:\.\d{1,2})?$/.test(s)) return -1; // sentinel: negative (invalid for cost/SP)
  return parseMoneyCents(s);
}

function parseStockQty(raw) {
  if (raw === null || raw === undefined) return { valid: false, value: null };
  const s = String(raw).trim().replace(/,/g, '');
  if (!s || s === '—' || /^N\/?A$/i.test(s)) return { valid: false, value: null };
  const num = Number(s);
  if (!Number.isFinite(num)) return { valid: false, value: null };
  return { valid: true, value: num };
}

function formatPctCeil2(num, den) {
  if (den <= 0n || num <= 0n) return '0.00';
  const scaled = (num * 100n + den - 1n) / den;
  return `${scaled / 100n}.${String(scaled % 100n).padStart(2, '0')}`;
}

function formatPctFloor2(num, den) {
  if (den <= 0n || num <= 0n) return '0.00';
  const scaled = (num * 100n) / den;
  return `${scaled / 100n}.${String(scaled % 100n).padStart(2, '0')}`;
}

/**
 * Aligns a CSV row that may contain unquoted commas inside the description column.
 * Keeps fixed leading columns up to nameIdx and fixed trailing columns after nameIdx,
 * validating trailing boolean/percent fields so rows are never silently shifted.
 */
function alignOverlengthRow(rawCols, expectedLen, { idIdx, allowIdx, pctIdx, nameIdx }) {
  if (rawCols.length === expectedLen) return { ok: true, cols: rawCols };
  if (rawCols.length < expectedLen) return { ok: false, reason: `Too few columns (${rawCols.length} vs ${expectedLen}).` };
  // Determine anchor split: name column absorbs extra commas when description is between id and trailing permissions
  const trailCount = expectedLen - 1 - (nameIdx >= 0 ? nameIdx : idIdx);
  const headCount = expectedLen - 1 - trailCount;
  if (headCount < 0 || trailCount < 0 || headCount + trailCount + 1 !== expectedLen) {
    return { ok: false, reason: `Column mismatch (${rawCols.length} vs ${expectedLen}).` };
  }
  const extra = rawCols.length - expectedLen;
  const fixed = [
    ...rawCols.slice(0, headCount),
    rawCols.slice(headCount, headCount + extra + 1).join(','),
    ...rawCols.slice(rawCols.length - trailCount)
  ];
  if (fixed.length !== expectedLen) {
    return { ok: false, reason: `Could not align columns (${rawCols.length} vs ${expectedLen}).` };
  }
  // Confirm trailing permission fields still look valid after realignment
  if (allowIdx >= headCount + 1) {
    const b = parseBoolStrict(fixed[allowIdx]);
    if (!b.ok) return { ok: false, reason: `Ambiguous comma shift: invalid Allow flag "${cleanText(fixed[allowIdx])}".` };
  }
  if (pctIdx >= headCount + 1) {
    const p = parsePctRatioStrict(fixed[pctIdx], { allowBlankZero: true });
    if (!p.ok) return { ok: false, reason: `Ambiguous comma shift: invalid Below_Cost_Percent "${cleanText(fixed[pctIdx])}".` };
  }
  return { ok: true, cols: fixed };
}

function detectItemMasterHeader(rows = [], maxScan = 15) {
  const limit = Math.min(Array.isArray(rows) ? rows.length : 0, maxScan);
  for (let r = 0; r < limit; r++) {
    const row = Array.isArray(rows[r]) ? rows[r] : [];
    const norm = row.map(normHdr);
    const idIdx = norm.findIndex(h => ID_HEADERS.has(h));
    const allowIdx = norm.findIndex(h => ALLOW_HEADERS.has(h));
    const pctIdx = norm.findIndex(h => PCT_HEADERS.has(h));
    if (idIdx >= 0 && allowIdx >= 0 && pctIdx >= 0) {
      const nameIdx = norm.findIndex(h => NAME_HEADERS.has(h));
      return { headerRowIndex: r, headerLen: row.length, idIdx, allowIdx, pctIdx, nameIdx };
    }
  }
  return null;
}

export function parseItemMasterRows(rows = [], {
  fileName = '',
  nowIso = new Date().toISOString()
} = {}) {
  const det = detectItemMasterHeader(rows);
  if (!det) {
    throw Error('ITEM_MASTER_EXPORT header not found. Required columns: Item_Id, Allow_Selling_Price_Below_Cost, Below_Cost_Percent.');
  }
  const items = {};
  const conflictCodes = new Set();
  const issues = [];
  let duplicateCount = 0;
  let totalRows = 0;

  for (let r = det.headerRowIndex + 1; r < rows.length; r++) {
    const rawRow = Array.isArray(rows[r]) ? rows[r] : [];
    if (rawRow.every(c => cleanText(c) === '')) continue;
    totalRows++;

    const aligned = alignOverlengthRow(rawRow, det.headerLen, det);
    if (!aligned.ok) {
      issues.push({
        rowNumber: r + 1,
        code: cleanCode(rawRow[det.idIdx]) || '',
        reason: aligned.reason
      });
      continue;
    }
    const cols = aligned.cols;
    const code = cleanCode(cols[det.idIdx]);
    if (!code) {
      issues.push({ rowNumber: r + 1, code: '', reason: `Invalid Item_Id "${cleanText(cols[det.idIdx])}".` });
      continue;
    }

    const allowParsed = parseBoolStrict(cols[det.allowIdx]);
    if (!allowParsed.ok) {
      issues.push({ rowNumber: r + 1, code, reason: `Invalid Allow_Selling_Price_Below_Cost "${cleanText(cols[det.allowIdx])}".` });
      conflictCodes.add(code);
      continue;
    }

    const pctParsed = parsePctRatioStrict(cols[det.pctIdx], { allowBlankZero: !allowParsed.value });
    if (!pctParsed.ok) {
      issues.push({ rowNumber: r + 1, code, reason: pctParsed.reason });
      conflictCodes.add(code);
      continue;
    }

    const rec = allowParsed.value
      ? {
          allowBelowCost: true,
          allowedPctText: pctParsed.pctText,
          allowedNumStr: pctParsed.numStr,
          allowedDenStr: pctParsed.denStr,
          source: 'Imported permission'
        }
      : {
          allowBelowCost: false,
          allowedPctText: '0',
          allowedNumStr: '0',
          allowedDenStr: '1',
          source: 'Permission disabled'
        };

    if (Object.prototype.hasOwnProperty.call(items, code)) {
      const prev = items[code];
      const sameFlag = prev.allowBelowCost === rec.allowBelowCost;
      const samePct = BigInt(prev.allowedNumStr) * BigInt(rec.allowedDenStr) === BigInt(rec.allowedNumStr) * BigInt(prev.allowedDenStr);
      if (sameFlag && samePct) {
        duplicateCount++;
      } else {
        conflictCodes.add(code);
        issues.push({
          rowNumber: r + 1,
          code,
          reason: `Conflicting duplicate permission for ${code} (${prev.allowBelowCost ? prev.allowedPctText + '%' : 'No'} vs ${rec.allowBelowCost ? rec.allowedPctText + '%' : 'No'}).`
        });
      }
      continue;
    }
    items[code] = rec;
  }

  // Conflicting/malformed codes go to Review — never silently allowed or overwritten!
  for (const bad of conflictCodes) {
    delete items[bad];
  }

  if (totalRows === 0 || (!Object.keys(items).length && !issues.length)) {
    throw Error('ITEM_MASTER_EXPORT contains no valid rows.');
  }

  return {
    loaded: true,
    fileName: String(fileName || ''),
    importedAt: nowIso,
    items,
    conflictCodes: Array.from(conflictCodes),
    issues,
    totalRows,
    validCount: Object.keys(items).length,
    duplicateCount
  };
}

export function parseItemMasterCsvRobust(text = '', opts = {}) {
  const firstLine = String(text || '').split(/\r?\n/, 3)[0] || '';
  const delim = firstLine.includes('\t') && !firstLine.includes(',') ? '\t' : ',';
  const rows = parseDelimited(String(text || ''), delim);
  return parseItemMasterRows(rows, opts);
}

export function parseItemMasterSheets(sheets = [], opts = {}) {
  if (!Array.isArray(sheets) || !sheets.length) {
    throw Error('No worksheets or rows found in ITEM_MASTER_EXPORT.');
  }
  let lastErr = null;
  for (const s of sheets) {
    try {
      return parseItemMasterRows(s.rows || [], opts);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || Error('Could not parse ITEM_MASTER_EXPORT.');
}

/**
 * Evaluates every REG-STAT article against ITEM_MASTER_EXPORT permissions.
 * Absent from valid imported ITEM_MASTER_EXPORT = Default 0%.
 */
export function evaluateBelowCostChecker(master, itemMasterSnapshot, {
  stockFilter = 'all', // 'all' | 'hide_zero' | 'positive_only'
  mainCodes = null,    // null/empty Set means Select All
  search = ''
} = {}) {
  const products = master?.products || {};
  const stockCodes = Object.keys(products);
  const stockTimestamp = master?.importedAt || '';

  if (!stockCodes.length) {
    return {
      status: 'stock_required',
      stockTimestamp: '',
      itemMasterTimestamp: itemMasterSnapshot?.importedAt || '',
      itemMasterFile: itemMasterSnapshot?.fileName || '',
      availableMainCodes: [],
      rows: [],
      exceeded: [],
      allowed: [],
      review: [],
      counts: { total: 0, exceeded: 0, allowed: 0, review: 0, missingMaster: 0 }
    };
  }

  if (!itemMasterSnapshot || !itemMasterSnapshot.loaded || !itemMasterSnapshot.items) {
    return {
      status: 'import_required',
      stockTimestamp,
      itemMasterTimestamp: '',
      itemMasterFile: '',
      availableMainCodes: [],
      rows: [],
      exceeded: [],
      allowed: [],
      review: [],
      counts: { total: stockCodes.length, exceeded: 0, allowed: 0, review: 0, missingMaster: 0 }
    };
  }

  const permMap = itemMasterSnapshot.items;
  const conflictSet = new Set(itemMasterSnapshot.conflictCodes || []);
  const mainSet = new Set();
  for (const code of stockCodes) {
    const mc = cleanText(products[code]?.main);
    if (mc) mainSet.add(mc.toUpperCase());
  }
  const availableMainCodes = Array.from(mainSet).sort((a, b) => a.localeCompare(b));
  const activeMainFilter = (mainCodes instanceof Set && mainCodes.size > 0) ? mainCodes : null;
  const q = String(search || '').trim().toUpperCase();

  const allExceeded = [];
  const allAllowed = [];
  const allReview = [];
  const filteredExceeded = [];
  const filteredAllowed = [];
  const filteredReview = [];
  let missingMaster = 0;

  for (const rawCode of stockCodes) {
    const p = products[rawCode];
    const code = cleanCode(rawCode) || String(rawCode);
    const name = cleanText(p?.name) || code;
    const mainCode = cleanText(p?.main).toUpperCase() || '(BLANK)';
    const qtyInfo = parseStockQty(p?.stock);
    const qtyDisplay = qtyInfo.valid ? String(p.stock).trim() : '—';

    if (conflictSet.has(code)) {
      const rRow = { code, name, mainCode, qtyDisplay, status: 'review', reason: 'Malformed or conflicting duplicate in ITEM_MASTER_EXPORT.' };
      allReview.push(rRow);
      if (passesFilters(rRow, qtyInfo, mainCode, stockFilter, activeMainFilter, q)) filteredReview.push(rRow);
      continue;
    }

    const costCents = parseSignedMoneyStrict(p?.cost);
    if (costCents === null || costCents <= 0) {
      const rRow = {
        code, name, mainCode, qtyDisplay, status: 'review',
        reason: costCents === null ? 'Missing or invalid Cost in REG-STAT.' : `Zero or negative Cost (₹${cleanText(p?.cost)}) in REG-STAT.`
      };
      allReview.push(rRow);
      if (passesFilters(rRow, qtyInfo, mainCode, stockFilter, activeMainFilter, q)) filteredReview.push(rRow);
      continue;
    }

    const spCents = parseSignedMoneyStrict(p?.retail);
    // CRITICAL: spCents === 0 IS VALID (100% below cost when cost > 0)! Only null or < 0 is invalid/missing.
    if (spCents === null || spCents < 0) {
      const rRow = {
        code, name, mainCode, qtyDisplay, status: 'review',
        reason: 'Missing or invalid Selling Price in REG-STAT.'
      };
      allReview.push(rRow);
      if (passesFilters(rRow, qtyInfo, mainCode, stockFilter, activeMainFilter, q)) filteredReview.push(rRow);
      continue;
    }

    const hasPerm = Object.prototype.hasOwnProperty.call(permMap, code);
    if (!hasPerm) missingMaster++;
    const perm = hasPerm
      ? permMap[code]
      : { allowBelowCost: false, allowedPctText: '0', allowedNumStr: '0', allowedDenStr: '1', source: 'Default 0%' };

    const allowNum = BigInt(perm.allowedNumStr || '0');
    const allowDen = BigInt(perm.allowedDenStr || '1');
    const costB = BigInt(costCents);
    const spB = BigInt(spCents);

    const belowCostCentsB = spB >= costB ? 0n : (costB - spB);
    // Actual Below Cost % = MAX(0, (Cost - SP) / Cost * 100)
    // Allowed >= Actual <=> allowNum * costB >= belowCostCentsB * 100n * allowDen
    const lhsAllowed = allowNum * costB;
    const rhsActual = belowCostCentsB * 100n * allowDen;
    const isAllowed = lhsAllowed >= rhsActual;

    const actualNum = belowCostCentsB * 100n;
    const actualPctDisplay = isAllowed
      ? formatPctFloor2(actualNum, costB)
      : formatPctCeil2(actualNum, costB);

    // Min permitted SP = ceil(cost * (100 * allowDen - allowNum) / (100 * allowDen))
    const totalDen = 100n * allowDen;
    const minPermNum = costB * (totalDen - allowNum);
    const minPermittedSpCents = Number((minPermNum + totalDen - 1n) / totalDen);

    const row = {
      code,
      name,
      mainCode,
      stockQty: qtyInfo.valid ? qtyInfo.value : null,
      stockQtyValid: qtyInfo.valid,
      qtyDisplay,
      cost: money(costCents),
      sp: money(spCents),
      allowedPctText: perm.allowedPctText,
      actualPctDisplay,
      minPermittedSp: money(minPermittedSpCents),
      permissionSource: perm.source,
      status: isAllowed ? 'allowed' : 'exceeded'
    };

    const match = passesFilters(row, qtyInfo, mainCode, stockFilter, activeMainFilter, q);
    if (isAllowed) {
      allAllowed.push(row);
      if (match) filteredAllowed.push(row);
    } else {
      allExceeded.push(row);
      if (match) filteredExceeded.push(row);
    }
  }

  return {
    status: 'ready',
    stockTimestamp,
    itemMasterTimestamp: itemMasterSnapshot.importedAt || '',
    itemMasterFile: itemMasterSnapshot.fileName || '',
    availableMainCodes,
    rows: filteredExceeded,
    exceeded: filteredExceeded,
    allowed: filteredAllowed,
    review: filteredReview,
    counts: {
      total: stockCodes.length,
      exceeded: filteredExceeded.length,
      allExceeded: allExceeded.length,
      allowed: filteredAllowed.length,
      review: filteredReview.length,
      missingMaster
    }
  };
}

function passesFilters(row, qtyInfo, mainCode, stockFilter, activeMainFilter, q) {
  if (stockFilter === 'hide_zero') {
    // Retains negative stock and missing/invalid qty (missing qty is NOT treated as 0!)
    if (qtyInfo.valid && qtyInfo.value === 0) return false;
  } else if (stockFilter === 'positive_only') {
    if (!qtyInfo.valid || qtyInfo.value <= 0) return false;
  }
  if (activeMainFilter && !activeMainFilter.has(mainCode)) return false;
  if (q) {
    const hay = `${row.name || ''} ${row.code || ''} ${mainCode}`.toUpperCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

export function buildBelowCostWorkbookSheets(evalResult) {
  const rows = Array.isArray(evalResult?.exceeded) ? evalResult.exceeded : [];
  return [
    {
      name: 'Exceeded Below Cost',
      rows: [
        ['CODE', 'ITEM NAME', 'MAIN CODE', 'CLOSING QTY', 'COST', 'SELLING PRICE', 'ALLOWED %', 'ACTUAL BELOW COST %', 'MIN PERMITTED SP', 'PERMISSION SOURCE'],
        ...rows.map(r => [
          String(r.code || ''),
          r.name || '',
          r.mainCode || '',
          r.qtyDisplay || '',
          r.cost || '',
          r.sp || '',
          `${r.allowedPctText}%`,
          `${r.actualPctDisplay}%`,
          r.minPermittedSp || '',
          r.permissionSource || ''
        ])
      ]
    }
  ];
}
