/* ============================================================================
 * AUREM — PERMANENT Offers Minimum Discount Checker (Exact BigInt Arithmetic)
 * ----------------------------------------------------------------------------
 * Separate from monthly FOCUS. Checks:
 *   Actual Discount % = (Stock MRP − Stock SP) / Stock MRP × 100
 *   Actual >= Required  → Updated
 *   Actual <  Required  → Not Updated (e.g. 7.99% MUST NOT pass 8%)
 * Never hardcodes brands or percentages. Preserves independent below-cost flags.
 * ============================================================================ */

import { normalizeBansal, parseMoneyCents, money } from './core.js';
import { evaluateBelowCost } from './offer_manager_helpers.js';

export const PERMANENT_STORAGE_KEY = 'auremPermanentSnapshotV1';

const CODE_HEADERS = new Set([
  'CODE', 'ITEM CODE', 'ITEMCODE', 'BANSAL CODE', 'BANSAL ITEM CODE',
  'PRODUCT CODE', 'ART NO', 'ARTICLE CODE'
]);
const NAME_HEADERS = new Set([
  'ITEM NAME', 'ITEMNAME', 'PRODUCT NAME', 'PRODUCT DESCRIPTION',
  'ITEM DESCRIPTION', 'DESCRIPTION', 'PARTICULARS', 'NAME'
]);
const PCT_HEADERS = [
  'MIN DISCOUNT', 'MIN DISC', 'REQUIRED DISCOUNT', 'REQUIRED DISC',
  'DISCOUNT %', 'DISC %', 'PERMANENT DISCOUNT', 'PERMANENT OFFER',
  'OFFER', 'DISCOUNT', 'DISC', 'SCHEME', 'PCT', 'PERCENT', 'MARGIN'
];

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

/**
 * Parses a required minimum discount percentage into an exact BigInt ratio (num / den)
 * representing percentage points (e.g. "8%" -> 8/1, "12.5% OFF ON MRP" -> 125/10).
 * Also handles raw Excel percentage decimals (e.g. 0.08 when formatted from numeric cell <= 1).
 */
export function parseMinimumDiscountPct(raw, { headerLooksPercent = false } = {}) {
  const s = cleanText(raw);
  if (!s || s === '-' || s === '—' || /^N\/?A$/i.test(s)) {
    return { ok: false, reason: 'Missing required discount %.' };
  }
  const m = s.match(/^(?:FLAT\s+|MIN(?:IMUM)?\s+)?(\d+(?:\.\d{1,6})?)\s*%\s*(?:OFF|DISC(?:OUNT)?)?(?:\s+ON\s+M\.?\s*R\.?\s*P\.?)?$/i);
  if (m) {
    return ratioFromDecimal(m[1]);
  }
  // Plain numeric value inside a discount/% column (reject rupee-only labels like "14 OFF" or "2269 ONLY")
  const plain = s.match(/^(\d+(?:\.\d{1,6})?)$/);
  if (plain && headerLooksPercent) {
    const val = Number(plain[1]);
    if (val > 0 && val < 1 && plain[1].includes('.')) {
      // Excel stores 8% as 0.08 when unformatted
      const scaled = (val * 100).toFixed(6).replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '');
      return ratioFromDecimal(scaled);
    }
    return ratioFromDecimal(plain[1]);
  }
  // Ambiguous or non-percentage rule (e.g. "8% OR RS 10", "B1G1", "14 OFF")
  return { ok: false, reason: `Ambiguous or unsupported permanent discount "${s}".` };
}

function ratioFromDecimal(decStr) {
  const clean = String(decStr).trim();
  if (!/^\d+(?:\.\d{1,6})?$/.test(clean)) return { ok: false, reason: `Invalid percentage "${clean}".` };
  const [whole, frac = ''] = clean.split('.');
  const den = 10n ** BigInt(frac.length);
  const num = BigInt(whole) * den + BigInt(frac || '0');
  if (num <= 0n || num >= 100n * den) {
    return { ok: false, reason: `Discount ${clean}% must be between 0% and 100%.` };
  }
  const pctText = clean.replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '');
  return { ok: true, pctText, pctNumStr: num.toString(), pctDenStr: den.toString(), num, den };
}

/**
 * Formats an exact rational percentage (num / den) truncated to 2 decimals so
 * a failing rate like 7.999% never displays as "8.00%".
 */
function formatPctFloor2(num, den) {
  if (den <= 0n) return '0.00';
  const sign = num < 0n ? '-' : '';
  const abs = num < 0n ? -num : num;
  const scaled = (abs * 100n) / den;
  const whole = scaled / 100n;
  const frac = String(scaled % 100n).padStart(2, '0');
  return `${sign}${whole}.${frac}`;
}

function formatPctCeil2(num, den) {
  if (den <= 0n) return '0.00';
  const abs = num < 0n ? 0n : num;
  const scaled = (abs * 100n + den - 1n) / den;
  const whole = scaled / 100n;
  const frac = String(scaled % 100n).padStart(2, '0');
  return `${whole}.${frac}`;
}

function detectPermanentHeader(rows = [], maxScan = 30) {
  const limit = Math.min(Array.isArray(rows) ? rows.length : 0, maxScan);
  let best = null;
  for (let r = 0; r < limit; r++) {
    const row = Array.isArray(rows[r]) ? rows[r] : [];
    const norm = row.map(normHdr);
    const codeIdx = norm.findIndex(h => CODE_HEADERS.has(h));
    if (codeIdx < 0) continue;
    const nameIdx = norm.findIndex(h => NAME_HEADERS.has(h));
    let pctIdx = -1;
    let pctHeader = '';
    for (const cand of PCT_HEADERS) {
      const idx = norm.findIndex(h => h === cand || (cand.includes(' ') && h.includes(cand)));
      if (idx >= 0) {
        pctIdx = idx;
        pctHeader = cleanText(row[idx]);
        break;
      }
    }
    // Also detect any column header containing "%" or "DISC"
    if (pctIdx < 0) {
      const rawIdx = row.findIndex(h => /%|DISC|PERMANENT|OFFER/i.test(String(h || '')));
      if (rawIdx >= 0 && rawIdx !== codeIdx && rawIdx !== nameIdx) {
        pctIdx = rawIdx;
        pctHeader = cleanText(row[rawIdx]);
      }
    }
    const score = 10 + (pctIdx >= 0 ? 20 : 0) + (nameIdx >= 0 ? 5 : 0);
    if (!best || score > best.score) {
      best = { score, headerRowIndex: r, codeIdx, nameIdx, pctIdx, pctHeader };
    }
  }
  return best;
}

export function extractPermanentEntries(rows = [], {
  fileName = '',
  sheetName = '',
  nowIso = new Date().toISOString()
} = {}) {
  const det = detectPermanentHeader(rows);
  if (!det || det.pctIdx < 0) {
    return {
      fileName: String(fileName || ''),
      sheetName: String(sheetName || ''),
      importedAt: nowIso,
      hasDiscountRule: false,
      items: [],
      issues: [],
      duplicateCount: 0,
      productCount: 0
    };
  }
  const headerLooksPercent = /%|PCT|PERCENT|DISC/i.test(det.pctHeader || '');
  const byCode = new Map();
  const conflictCodes = new Set();
  const issues = [];
  let duplicateCount = 0;

  for (let r = det.headerRowIndex + 1; r < rows.length; r++) {
    const row = Array.isArray(rows[r]) ? rows[r] : [];
    if (row.every(c => cleanText(c) === '')) continue;
    const code = cleanCode(row[det.codeIdx]);
    const name = det.nameIdx >= 0 ? cleanText(row[det.nameIdx]) : '';
    const rawRule = row[det.pctIdx];
    if (!code) continue;

    const parsed = parseMinimumDiscountPct(rawRule, { headerLooksPercent });
    if (!parsed.ok) {
      issues.push({
        rowNumber: r + 1,
        code,
        name: name || code,
        rawRule: cleanText(rawRule),
        reason: parsed.reason
      });
      continue;
    }

    const entry = {
      code,
      name: name || code,
      pctText: parsed.pctText,
      pctNumStr: parsed.pctNumStr,
      pctDenStr: parsed.pctDenStr,
      rawRule: cleanText(rawRule),
      rowNumber: r + 1
    };

    if (byCode.has(code)) {
      const prev = byCode.get(code);
      const eq = BigInt(prev.pctNumStr) * BigInt(entry.pctDenStr) === BigInt(entry.pctNumStr) * BigInt(prev.pctDenStr);
      if (eq) {
        duplicateCount++;
        if ((!prev.name || prev.name === code) && entry.name && entry.name !== code) prev.name = entry.name;
      } else {
        conflictCodes.add(code);
        issues.push({
          rowNumber: r + 1,
          code,
          name: entry.name || prev.name || code,
          rawRule: entry.rawRule,
          reason: `Conflicting duplicate minimum discount for ${code} (${prev.pctText}% vs ${entry.pctText}%).`
        });
      }
      continue;
    }
    byCode.set(code, entry);
  }

  for (const bad of conflictCodes) byCode.delete(bad);
  const items = Array.from(byCode.values());
  return {
    fileName: String(fileName || ''),
    sheetName: String(sheetName || ''),
    importedAt: nowIso,
    hasDiscountRule: true,
    items,
    issues,
    duplicateCount,
    productCount: items.length
  };
}

export function extractPermanentEntriesFromSheets(sheets = [], opts = {}) {
  if (!Array.isArray(sheets) || !sheets.length) return extractPermanentEntries([], opts);
  const permSheets = sheets.filter(s => /PERMANENT/i.test(s.name || ''));
  const target = permSheets.length ? permSheets : sheets;
  const evaluated = target.map(s => extractPermanentEntries(s.rows || [], { ...opts, sheetName: s.name || '' }));
  evaluated.sort((a, b) => Number(b.hasDiscountRule) - Number(a.hasDiscountRule) || b.items.length - a.items.length);
  return evaluated[0];
}

/**
 * Evaluates all PERMANENT minimum-discount offers against authoritative Stock Report.
 * Exact BigInt cross-multiplication guarantees 7.99% NEVER passes 8%.
 */
export function comparePermanentOffers(snapshot, context = {}) {
  const master = context?.master || null;
  const products = master?.products || {};
  const hasStock = Object.keys(products).length > 0;
  const stockTimestamp = context?.importedAt || '';
  const items = Array.isArray(snapshot?.items) ? snapshot.items : [];
  const snapIssues = Array.isArray(snapshot?.issues) ? snapshot.issues : [];

  const notUpdated = [];
  const updated = [];
  const warnings = snapIssues.map(iss => ({
    code: iss.code || '',
    name: iss.name || iss.code || `Row ${iss.rowNumber}`,
    pctText: iss.rawRule || '',
    reason: iss.reason || 'Check PERMANENT row.'
  }));
  let belowCostCount = 0;

  for (const it of items) {
    const code = cleanCode(it.code);
    if (!code) {
      warnings.push({ code: '', name: it.name || 'Row', pctText: it.pctText || '', reason: 'Missing product CODE.' });
      continue;
    }
    if (!hasStock) {
      warnings.push({ code, name: it.name || code, pctText: it.pctText || '', reason: 'Stock Report not loaded.' });
      continue;
    }
    const p = products[code];
    if (!p) {
      warnings.push({ code, name: it.name || code, pctText: it.pctText ? `${it.pctText}%` : '', reason: 'Not found in current Stock Report.' });
      continue;
    }
    const mrpCents = parseMoneyCents(p.mrp);
    const spCents = parseMoneyCents(p.retail);
    if (mrpCents === null || mrpCents <= 0) {
      warnings.push({ code, name: p.name || it.name || code, pctText: `${it.pctText}%`, reason: 'Invalid or missing Stock Report MRP.' });
      continue;
    }
    if (spCents === null || spCents < 0) {
      warnings.push({ code, name: p.name || it.name || code, pctText: `${it.pctText}%`, reason: 'Invalid or missing Stock Report SP.' });
      continue;
    }

    let reqNum, reqDen;
    try {
      reqNum = BigInt(it.pctNumStr);
      reqDen = BigInt(it.pctDenStr);
    } catch {
      warnings.push({ code, name: p.name || it.name || code, pctText: it.rawRule || '', reason: 'Invalid required discount %.' });
      continue;
    }
    if (reqNum <= 0n || reqDen <= 0n || reqNum >= 100n * reqDen) {
      warnings.push({ code, name: p.name || it.name || code, pctText: it.rawRule || '', reason: 'Required discount % out of range.' });
      continue;
    }

    const mrpB = BigInt(mrpCents);
    const spB = BigInt(spCents);
    const discB = mrpB - spB;
    const totalDen = 100n * reqDen;

    // Exact: (mrp - sp) / mrp * 100 >= reqNum / reqDen
    //    <=> (mrp - sp) * 100 * reqDen >= mrp * reqNum
    const lhs = discB * totalDen;
    const rhs = mrpB * reqNum;
    const passed = lhs >= rhs;

    // Actual % truncated down to 2 decimals so 7.999% displays as 7.99%, never 8.00%
    const actualNum = discB * 100n;
    const actualDen = mrpB;
    const actualPctDisplay = formatPctFloor2(actualNum, actualDen);

    // Shortfall in percentage points (exact rational difference, rounded up so failing items never show 0.00 pts)
    const shortNum = passed ? 0n : (rhs - lhs);
    const shortDen = mrpB * reqDen;
    const shortfallPtsDisplay = passed ? '0.00' : formatPctCeil2(shortNum, shortDen);

    // Max acceptable SP = floor(mrp * (100 * reqDen - reqNum) / (100 * reqDen))
    const maxAcceptableSpCents = Number((mrpB * (totalDen - reqNum)) / totalDen);

    const belowCost = evaluateBelowCost(
      { ok: true, minCents: spCents, maxCents: spCents, displayCents: spCents },
      p,
      null
    );
    if (belowCost.status === 'definite' || belowCost.status === 'rounding_borderline') {
      belowCostCount++;
    }

    const row = {
      code,
      name: p.name || it.name || code,
      stockMrp: money(mrpCents),
      currentSp: money(spCents),
      maxAcceptableSp: money(maxAcceptableSpCents),
      requiredPctText: it.pctText,
      actualPctDisplay,
      shortfallPtsDisplay,
      passed,
      belowCost
    };
    if (passed) updated.push(row);
    else notUpdated.push(row);
  }

  return {
    hasData: items.length > 0 || snapIssues.length > 0,
    hasStock,
    stockTimestamp,
    fileName: snapshot?.fileName || '',
    sheetName: snapshot?.sheetName || '',
    importedAt: snapshot?.importedAt || '',
    notUpdated,
    updated,
    warnings,
    belowCostCount,
    total: notUpdated.length + updated.length + warnings.length
  };
}
