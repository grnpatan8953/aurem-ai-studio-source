/* ============================================================================
 * AUREM Phase 1 — Offer Date Manager Pure Logic & Data Engine
 * ----------------------------------------------------------------------------
 * Zero-DOM ES module for local date math, flexible Excel/CSV offer parsing,
 * multi-sheet combined-duplicate detection, campaign revisioning, task due
 * tracking (expiry action = endDate + 1 day), Today's Summary aggregation,
 * and backup merge compatibility.
 * ============================================================================ */

import { parseMoneyCents, money, resolveCode, normalizeBansal } from './core.js';

export const OFFER_STORAGE_KEYS = {
  campaigns: 'auremOfferCampaignsV1',
  tasks: 'auremOfferTasksV1',
  imports: 'auremOfferImportHistoryV1'
};

export const CAMPAIGN_TYPES = [
  { id: 'festival', label: 'Festival / Special Offer', isFocus: false },
  { id: 'core_focus', label: 'CORE FOCUS', isFocus: true },
  { id: 'noncore_focus', label: 'NON-CORE FOCUS', isFocus: true },
  { id: 'other', label: 'Other', isFocus: false }
];

export const CAMPAIGN_TYPE_MAP = Object.fromEntries(
  CAMPAIGN_TYPES.map(t => [t.id, t])
);

export const HEADER_SYNONYMS = {
  serial: ['SR', 'SR NO', 'SR NO.', 'SRNO', 'S NO', 'SL NO', 'SL', 'SERIAL', 'SERIAL NO'],
  code: ['CODE', 'ITEM CODE', 'BANSAL CODE', 'BANSAL ITEM CODE', 'PRODUCT CODE', 'ITEMCODE', 'ART NO', 'ARTICLE CODE'],
  name: ['ITEM NAME', 'ITEM DESCRIPTION', 'PRODUCT NAME', 'PRODUCT DESCRIPTION', 'ITEMNAME', 'DESCRIPTION', 'PARTICULARS', 'NAME'],
  category: ['CATEGORY', 'CAT', 'DEPT', 'DEPARTMENT', 'GROUP', 'SUB CATEGORY', 'SUBCATEGORY', 'MAIN CATEGORY'],
  mrp: ['MRP', 'M R P', 'MAX RETAIL PRICE', 'MAXIMUM RETAIL PRICE'],
  retail: ['RETAIL', 'SP', 'S P', 'SELLING PRICE', 'SALE PRICE', 'RETAIL PRICE', 'SELLING RATE', 'SALE RATE', 'OFFER PRICE', 'PROMO PRICE', 'RATE'],
  offer: ['OFFER', 'S', 'B', 'SCHEME', 'OFFER DETAIL', 'OFFER DETAILS', 'OFFER DESC', 'PROMO', 'REMARK', 'REMARKS', 'DISCOUNT', 'DISC']
};

const COMBINED_SHEET_NAME_RE = /\b(ALL\s*IN\s*ONE|ALL\s*OFFERS?|COMBINED|CONSOLIDATED|MASTER|SUMMARY|TOTAL)\b/i;

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function getCampaignTypeLabel(typeId) {
  return CAMPAIGN_TYPE_MAP[typeId]?.label || String(typeId || 'Other');
}

export function isFocusCampaignType(typeId) {
  return !!CAMPAIGN_TYPE_MAP[typeId]?.isFocus;
}

/* ----------------------------------------------------------------------------
 * Device-local Date Utilities (YYYY-MM-DD, never UTC-shifted)
 * ---------------------------------------------------------------------------- */

export function pad2(n) {
  return String(n).padStart(2, '0');
}

export function getLocalTodayIso(now = new Date()) {
  const d = now instanceof Date ? now : new Date(now);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function isValidIsoDate(s) {
  if (typeof s !== 'string') return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s.trim());
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const dt = new Date(y, mo - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d;
}

export function parseIsoDateLocal(s) {
  if (!isValidIsoDate(s)) return null;
  const [y, mo, d] = s.trim().split('-').map(Number);
  return new Date(y, mo - 1, d, 0, 0, 0, 0);
}

export function formatIsoDateLocal(dt) {
  if (!(dt instanceof Date) || Number.isNaN(dt.getTime())) return '';
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
}

export function addDaysIso(iso, days) {
  const dt = parseIsoDateLocal(iso);
  if (!dt) return '';
  dt.setDate(dt.getDate() + Number(days || 0));
  return formatIsoDateLocal(dt);
}

export function diffDaysIso(fromIso, toIso) {
  const a = parseIsoDateLocal(fromIso);
  const b = parseIsoDateLocal(toIso);
  if (!a || !b) return 0;
  // Normalize via UTC midnight to avoid DST 23h/25h hour drift.
  const utcA = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
  const utcB = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.round((utcB - utcA) / 86400000);
}

export function formatDisplayDate(iso) {
  if (!isValidIsoDate(iso)) return String(iso || '—');
  const [y, m, d] = iso.trim().split('-');
  return `${d}-${m}-${y}`;
}

export function getMonthDateRange(yearMonth) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(yearMonth || '').trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  if (mo < 1 || mo > 12) return null;
  const lastDay = new Date(y, mo, 0).getDate();
  return {
    startDate: `${y}-${pad2(mo)}-01`,
    endDate: `${y}-${pad2(mo)}-${pad2(lastDay)}`
  };
}

export function validateCampaignDates(startDate, endDate, { optional = false } = {}) {
  const s = String(startDate || '').trim();
  const e = String(endDate || '').trim();
  if (!s && !e) {
    if (optional) {
      return { ok: true, startDate: '', endDate: '', expiryActionDate: '', inclusiveDays: 0 };
    }
    return { ok: false, error: 'Please select and confirm both Start Date and End Date.' };
  }
  if (s && !isValidIsoDate(s)) {
    return { ok: false, error: 'Start Date is invalid. Use YYYY-MM-DD.' };
  }
  if (e && !isValidIsoDate(e)) {
    return { ok: false, error: 'End Date is invalid. Use YYYY-MM-DD.' };
  }
  if (!optional && (!s || !e)) {
    return { ok: false, error: 'Please select and confirm both Start Date and End Date.' };
  }
  if (s && e && e < s) {
    return { ok: false, error: 'End Date cannot be earlier than Start Date.' };
  }
  return {
    ok: true,
    startDate: s,
    endDate: e,
    expiryActionDate: e ? addDaysIso(e, 1) : '',
    inclusiveDays: (s && e) ? diffDaysIso(s, e) + 1 : 0
  };
}

/**
 * Offer validity status (distinct from operational task completion status).
 * Validity is inclusive of startDate and endDate.
 */
export function getCampaignValidityStatus(campaign, todayIso = getLocalTodayIso()) {
  const start = campaign?.startDate || '';
  const end = campaign?.endDate || '';
  if (!isValidIsoDate(start) || !isValidIsoDate(end)) return 'upcoming';
  if (todayIso < start) return 'upcoming';
  if (todayIso > end) return 'expired';
  if (todayIso === end) return 'expiring';
  return 'active';
}

export function getValidityBadgeLabel(status) {
  switch (status) {
    case 'upcoming': return 'Upcoming';
    case 'active': return 'Active';
    case 'expiring': return 'Expiring';
    case 'expired': return 'Expired';
    default: return 'Unknown';
  }
}

/* ----------------------------------------------------------------------------
 * Flexible Excel / Delimited Header Detection & Offer Row Parsing
 * ---------------------------------------------------------------------------- */

export function normalizeHeaderCell(raw) {
  return String(raw ?? '')
    .replace(/^\uFEFF/, '')
    .toUpperCase()
    .replace(/[._\-\/:()\[\]]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const NORMALIZED_SYNONYMS = Object.fromEntries(
  Object.entries(HEADER_SYNONYMS).map(([field, list]) => [
    field,
    new Set(list.map(normalizeHeaderCell))
  ])
);

/**
 * Maps a single row array to canonical offer fields regardless of column order.
 */
export function mapOfferColumns(headerRow = []) {
  const map = {};
  const matchedFields = [];
  for (let i = 0; i < headerRow.length; i++) {
    const h = normalizeHeaderCell(headerRow[i]);
    if (!h) continue;
    // Direct exact match against synonym sets
    let matched = false;
    for (const [field, synSet] of Object.entries(NORMALIZED_SYNONYMS)) {
      if (map[field] !== undefined) continue;
      if (synSet.has(h)) {
        map[field] = i;
        matchedFields.push(field);
        matched = true;
        break;
      }
    }
    if (matched) continue;
    // Single-column fallback for compound labels like "OFFER / SCHEME"
    if (map.offer === undefined && /\bOFFER\b|\bSCHEME\b/.test(h) && !/\bPRICE\b|\bRATE\b/.test(h)) {
      map.offer = i;
      matchedFields.push('offer');
    } else if (map.name === undefined && /\bITEM\s+DESC|\bPRODUCT\s+DESC/.test(h)) {
      map.name = i;
      matchedFields.push('name');
    } else if (map.code === undefined && /\bITEM\s+CODE|\bBANSAL\s+CODE/.test(h)) {
      map.code = i;
      matchedFields.push('code');
    } else if (map.retail === undefined && /\bSELLING\s+PRICE|\bRETAIL\s+PRICE|\bOFFER\s+PRICE/.test(h)) {
      map.retail = i;
      matchedFields.push('retail');
    }
  }
  return { map, matchedFields };
}

function isLikelyHeaderRow(row = []) {
  const { map, matchedFields } = mapOfferColumns(row);
  if (map.code === undefined && map.name === undefined) return false;
  return matchedFields.length >= 2;
}

/**
 * Scans the top `maxScan` rows to find the real header row even when title,
 * date, or banner rows appear above the table (e.g. REVISED NON CORE FOCUS).
 */
export function detectOfferHeaderRow(rows = [], { maxScan = 30 } = {}) {
  const limit = Math.min(Array.isArray(rows) ? rows.length : 0, maxScan);
  let best = { headerRowIndex: -1, map: {}, score: -1, matchedFields: [] };
  for (let r = 0; r < limit; r++) {
    const row = Array.isArray(rows[r]) ? rows[r] : [];
    const nonEmpty = row.filter(c => String(c ?? '').trim() !== '').length;
    if (nonEmpty < 2) continue;
    const { map, matchedFields } = mapOfferColumns(row);
    let score = 0;
    if (map.code !== undefined) score += 4;
    if (map.name !== undefined) score += 4;
    if (map.offer !== undefined) score += 3;
    if (map.mrp !== undefined) score += 2;
    if (map.retail !== undefined) score += 2;
    if (map.category !== undefined) score += 1;
    if (map.serial !== undefined) score += 1;
    // Penalize single-cell title banners slightly if another row matches more headers
    if (nonEmpty === 2 && matchedFields.length < 2) score -= 2;
    const hasIdentity = map.code !== undefined || map.name !== undefined;
    if (hasIdentity && matchedFields.length >= 2 && score > best.score) {
      best = { headerRowIndex: r, map, score, matchedFields };
    }
  }
  return best;
}

/**
 * Preserves product codes as exact strings including leading zeros.
 * Strips spreadsheet leading apostrophe and trailing ".0" artifact only.
 */
export function cleanProductCode(raw) {
  let s = String(raw ?? '').replace(/^\uFEFF/, '').trim();
  if (!s) return '';
  s = s.replace(/^'+/, '').trim();
  if (/^\d+(?:\.0+)$/.test(s)) {
    s = s.replace(/\.0+$/, '');
  }
  return s;
}

function cleanOptionalText(raw) {
  return String(raw ?? '').replace(/^\uFEFF/, '').trim().replace(/\s+/g, ' ');
}

function cleanOptionalPrice(raw) {
  const s = String(raw ?? '').trim().replace(/^[₹Rs\.\s]+/i, '').replace(/,/g, '');
  if (!s || s === '-' || s === '—' || /^N\/?A$/i.test(s)) return '';
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) return cleanOptionalText(raw);
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
}

export function makeItemKey(item) {
  const code = cleanProductCode(item?.code);
  if (code) return `CODE:${code.toUpperCase()}`;
  const name = cleanOptionalText(item?.name).toUpperCase();
  return `NAME:${name}`;
}

/**
 * Parses raw sheet rows into normalized offer items without dropping leading zeros
 * or choking on empty optional cells, title rows, or repeated header rows.
 */
export function parseOfferRows(rows = [], { sheetName = '', maxScan = 30 } = {}) {
  const warnings = [];
  if (!Array.isArray(rows) || rows.length === 0) {
    return {
      items: [],
      headerRowIndex: -1,
      columnMap: {},
      matchedFields: [],
      warnings: [`Sheet "${sheetName || 'Untitled'}" is empty.`],
      skippedRows: 0,
      hasHeader: false
    };
  }

  const detected = detectOfferHeaderRow(rows, { maxScan });
  if (detected.headerRowIndex < 0) {
    return {
      items: [],
      headerRowIndex: -1,
      columnMap: {},
      matchedFields: [],
      warnings: [`Could not detect offer table header in "${sheetName || 'Untitled'}".`],
      skippedRows: rows.length,
      hasHeader: false
    };
  }

  const { headerRowIndex, map, matchedFields } = detected;
  if (headerRowIndex > 0) {
    warnings.push(`Skipped ${headerRowIndex} title/blank row(s) above header in "${sheetName || 'Sheet'}".`);
  }
  if (map.code === undefined) {
    warnings.push(`No product code column found in "${sheetName || 'Sheet'}"; matching by product name.`);
  }
  if (map.name === undefined) {
    warnings.push(`No product name column found in "${sheetName || 'Sheet'}"; using product code as label.`);
  }

  // Also capture companion S / B columns if header row had separate S and B columns
  const headerRow = Array.isArray(rows[headerRowIndex]) ? rows[headerRowIndex] : [];
  const sCol = headerRow.findIndex(c => normalizeHeaderCell(c) === 'S');
  const bCol = headerRow.findIndex(c => normalizeHeaderCell(c) === 'B');
  const hasSeparateSB = sCol >= 0 && bCol >= 0 && sCol !== bCol;

  const items = [];
  let skippedRows = 0;

  for (let r = headerRowIndex + 1; r < rows.length; r++) {
    const row = Array.isArray(rows[r]) ? rows[r] : [];
    const anyNonEmpty = row.some(c => String(c ?? '').trim() !== '');
    if (!anyNonEmpty) {
      skippedRows++;
      continue;
    }
    if (isLikelyHeaderRow(row)) {
      skippedRows++;
      continue;
    }

    const code = map.code !== undefined ? cleanProductCode(row[map.code]) : '';
    const name = map.name !== undefined ? cleanOptionalText(row[map.name]) : '';
    const category = map.category !== undefined ? cleanOptionalText(row[map.category]) : '';
    const mrp = map.mrp !== undefined ? cleanOptionalPrice(row[map.mrp]) : '';
    const retail = map.retail !== undefined ? cleanOptionalPrice(row[map.retail]) : '';
    const serial = map.serial !== undefined ? cleanOptionalText(row[map.serial]) : '';

    let offer = '';
    if (hasSeparateSB) {
      const sv = cleanOptionalText(row[sCol]);
      const bv = cleanOptionalText(row[bCol]);
      const parts = [];
      if (sv) parts.push(`S: ${sv}`);
      if (bv) parts.push(`B: ${bv}`);
      offer = parts.join(' | ');
    } else if (map.offer !== undefined) {
      offer = cleanOptionalText(row[map.offer]);
    }

    // Skip footer/note rows that have no code and no name
    if (!code && !name) {
      skippedRows++;
      continue;
    }

    const item = {
      itemKey: makeItemKey({ code, name }),
      code,
      name: name || code,
      category,
      mrp,
      retail,
      offer,
      serial,
      sheetName: sheetName || '',
      rowNumber: r + 1
    };
    items.push(item);
  }

  return {
    items,
    headerRowIndex,
    columnMap: map,
    matchedFields,
    warnings,
    skippedRows,
    hasHeader: true
  };
}

/**
 * Inspects all worksheets in a workbook and flags likely combined summary
 * sheets (such as "ALL IN ONE") so users don't accidentally import duplicates
 * when individual sheets are also selected.
 */
export function detectCombinedSummarySheets(sheets = []) {
  const parsed = sheets.map((s, idx) => {
    const res = parseOfferRows(s.rows || [], { sheetName: s.name || `Sheet ${idx + 1}` });
    const keys = new Set(res.items.map(it => it.itemKey));
    return {
      name: s.name || `Sheet ${idx + 1}`,
      itemCount: res.items.length,
      hasHeader: res.hasHeader,
      keys,
      parsed: res
    };
  });

  const combinedWarnings = [];
  const combinedSheetNames = new Set();

  for (let i = 0; i < parsed.length; i++) {
    const cur = parsed[i];
    if (!cur.hasHeader || cur.keys.size === 0) continue;

    const others = parsed.filter((o, j) => j !== i && o.hasHeader && o.keys.size > 0);
    if (!others.length) continue;

    const unionOtherKeys = new Set();
    let maxSingleOtherSize = 0;
    for (const o of others) {
      if (o.keys.size > maxSingleOtherSize) maxSingleOtherSize = o.keys.size;
      for (const k of o.keys) unionOtherKeys.add(k);
    }

    let overlapWithUnion = 0;
    for (const k of cur.keys) {
      if (unionOtherKeys.has(k)) overlapWithUnion++;
    }
    const coverageOfCur = cur.keys.size > 0 ? overlapWithUnion / cur.keys.size : 0;
    const coverageOfUnion = unionOtherKeys.size > 0 ? overlapWithUnion / unionOtherKeys.size : 0;
    const isNameCombined = COMBINED_SHEET_NAME_RE.test(cur.name);
    const isSupersetSheet = others.length >= 2 && cur.keys.size >= maxSingleOtherSize && coverageOfCur >= 0.7 && coverageOfUnion >= 0.6;
    const isNameAndOverlap = isNameCombined && overlapWithUnion >= Math.min(2, cur.keys.size) && coverageOfCur >= 0.5;

    if (isSupersetSheet || isNameAndOverlap) {
      combinedSheetNames.add(cur.name);
      const overlappingSheets = others
        .filter(o => {
          let hit = 0;
          for (const k of o.keys) if (cur.keys.has(k)) hit++;
          return o.keys.size > 0 && hit / o.keys.size >= 0.5;
        })
        .map(o => o.name);
      combinedWarnings.push({
        sheetName: cur.name,
        overlappingSheets,
        overlapCount: overlapWithUnion,
        message: overlappingSheets.length
          ? `"${cur.name}" looks like a combined sheet covering ${overlappingSheets.join(', ')} (${overlapWithUnion} overlapping item(s)). Avoid selecting both to prevent duplicates.`
          : `"${cur.name}" appears to be a combined summary sheet (${overlapWithUnion} overlapping item(s)).`
      });
    }
  }

  return {
    sheetAnalyses: parsed,
    combinedSheetNames: Array.from(combinedSheetNames),
    combinedWarnings
  };
}

export function deduplicateImportedItems(items = [], { preserveConflicts = false } = {}) {
  const seen = new Map();
  const unique = [];
  let duplicateCount = 0;
  for (const it of items) {
    const key = it.itemKey || makeItemKey(it);
    if (seen.has(key)) {
      const kept = seen.get(key);
      if (preserveConflicts) {
        const sameSp = String(kept.retail ?? '').trim() === String(it.retail ?? '').trim();
        const sameOffer = String(kept.offer ?? '').trim().toUpperCase() === String(it.offer ?? '').trim().toUpperCase();
        if (!sameSp || !sameOffer) {
          unique.push({ ...it, itemKey: key });
          continue;
        }
      }
      duplicateCount++;
      // Backfill empty fields on the kept item if the duplicate row provides them
      if (!kept.mrp && it.mrp) kept.mrp = it.mrp;
      if (!kept.retail && it.retail) kept.retail = it.retail;
      if (!kept.category && it.category) kept.category = it.category;
      if (!kept.offer && it.offer) kept.offer = it.offer;
      if (!kept.serial && it.serial) kept.serial = it.serial;
      continue;
    }
    const copy = { ...it, itemKey: key };
    seen.set(key, copy);
    unique.push(copy);
  }
  return { items: unique, duplicateCount };
}

/* ----------------------------------------------------------------------------
 * Duplicate Campaign Detection & Revision-Safe Campaign/Task Builders
 * ---------------------------------------------------------------------------- */

function normCampaignText(s) {
  return String(s ?? '').trim().toUpperCase().replace(/\s+/g, ' ');
}

export function detectDuplicateCampaigns(existingCampaigns = [], candidate = {}) {
  const candName = normCampaignText(candidate.name);
  const candType = String(candidate.type || '');
  const candFile = normCampaignText(candidate.sourceFile);
  const candStart = String(candidate.startDate || '');
  const candEnd = String(candidate.endDate || '');
  const candKeys = new Set((candidate.items || []).map(it => it.itemKey || makeItemKey(it)));

  const matches = [];
  for (const ex of existingCampaigns || []) {
    if (!ex || !ex.id) continue;
    const reasons = [];
    const exName = normCampaignText(ex.name);
    const exFile = normCampaignText(ex.sourceFile);
    const exKeys = new Set((ex.items || []).map(it => it.itemKey || makeItemKey(it)));

    if (candName && exName && candName === exName && candType === ex.type) {
      reasons.push('Same campaign name and type');
    }
    if (candStart && candEnd && ex.startDate === candStart && ex.endDate === candEnd && candType === ex.type) {
      reasons.push('Same campaign type and date range');
    }
    if (candFile && exFile && candFile === exFile) {
      reasons.push('Same source filename');
    }

    let overlap = 0;
    if (candKeys.size > 0 && exKeys.size > 0) {
      for (const k of candKeys) if (exKeys.has(k)) overlap++;
      const ratio = overlap / Math.min(candKeys.size, exKeys.size);
      if (overlap >= 3 && ratio >= 0.7) {
        reasons.push(`${overlap} matching product(s) (${Math.round(ratio * 100)}% overlap)`);
      } else if (overlap > 0 && overlap === candKeys.size && overlap === exKeys.size) {
        reasons.push(`All ${overlap} product(s) match`);
      }
    }

    if (reasons.length > 0 && (
      reasons.some(r => r.startsWith('Same campaign name')) ||
      reasons.some(r => r.startsWith('Same source filename')) ||
      reasons.some(r => r.includes('matching product') || r.includes('product(s) match')) ||
      reasons.length >= 2
    )) {
      matches.push({
        campaignId: ex.id,
        name: ex.name,
        type: ex.type,
        startDate: ex.startDate,
        endDate: ex.endDate,
        itemCount: exKeys.size,
        overlapCount: overlap,
        reasons
      });
    }
  }
  return matches;
}

export function generateOfferId(prefix = 'camp') {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now()}_${rand}`;
}

export function makeTaskId(campaignId, itemKey, action) {
  return `${campaignId}::${itemKey}::${action}`;
}

/**
 * Creates a brand-new campaign or updates an existing campaign while preserving:
 * - Campaign revisions (previous snapshot stored inside `campaign.revisions[]`)
 * - Existing task completion status and `completedAt` timestamps on matching items
 * - Expiry action due date strictly = endDate + 1 day (inclusive end date rule)
 */
export function buildCampaignAndTasks({
  existingCampaign = null,
  existingTasks = [],
  mode = 'new',
  campaignId = '',
  name = '',
  type = 'festival',
  startDate = '',
  endDate = '',
  optionalDates = false,
  reminderEnabled = false,
  reminderDate = '',
  reminderTime = '21:00',
  reminderId = '',
  sourceFile = '',
  sheets = [],
  items = [],
  nowIso = new Date().toISOString()
}) {
  const dateCheck = validateCampaignDates(startDate, endDate, { optional: optionalDates });
  if (!dateCheck.ok) throw Error(dateCheck.error);

  const trimmedName = String(name || '').trim();
  if (!trimmedName) throw Error('Please enter a campaign name.');

  const deduped = deduplicateImportedItems(items);
  if (!deduped.items.length) throw Error('No offer products were found to save.');

  const isUpdate = mode === 'update' && existingCampaign && existingCampaign.id;
  const finalId = isUpdate ? existingCampaign.id : (campaignId || generateOfferId('camp'));
  const expiryDueDate = dateCheck.endDate ? addDaysIso(dateCheck.endDate, 1) : '';

  const prevRevisions = isUpdate && Array.isArray(existingCampaign.revisions)
    ? [...existingCampaign.revisions]
    : [];

  if (isUpdate) {
    prevRevisions.push({
      revisionNumber: prevRevisions.length + 1,
      savedAt: nowIso,
      previousName: existingCampaign.name,
      previousType: existingCampaign.type,
      previousStartDate: existingCampaign.startDate,
      previousEndDate: existingCampaign.endDate,
      previousSourceFile: existingCampaign.sourceFile || '',
      previousSheets: Array.isArray(existingCampaign.sheets) ? [...existingCampaign.sheets] : [],
      previousItemCount: Array.isArray(existingCampaign.items) ? existingCampaign.items.length : 0,
      previousUpdatedAt: existingCampaign.updatedAt || existingCampaign.importedAt || ''
    });
  }

  const campaignItems = deduped.items.map(it => ({
    itemKey: it.itemKey || makeItemKey(it),
    code: cleanProductCode(it.code),
    name: cleanOptionalText(it.name || it.code),
    category: cleanOptionalText(it.category),
    mrp: cleanOptionalText(it.mrp),
    retail: cleanOptionalText(it.retail),
    offer: cleanOptionalText(it.offer),
    serial: cleanOptionalText(it.serial),
    sheetName: cleanOptionalText(it.sheetName),
    campaignId: finalId
  }));

  const campaign = {
    id: finalId,
    name: trimmedName,
    type: CAMPAIGN_TYPE_MAP[type] ? type : 'other',
    startDate: dateCheck.startDate,
    endDate: dateCheck.endDate,
    expiryActionDate: expiryDueDate,
    sourceFile: String(sourceFile || ''),
    sheets: Array.isArray(sheets) ? [...sheets] : [],
    items: campaignItems,
    itemCount: campaignItems.length,
    reminderEnabled: !!reminderEnabled,
    reminderDate: reminderEnabled ? String(reminderDate || '') : '',
    reminderTime: reminderEnabled ? String(reminderTime || '21:00') : '',
    reminderId: reminderEnabled ? String(reminderId || `offer:${finalId}`) : '',
    importedAt: isUpdate ? (existingCampaign.importedAt || nowIso) : nowIso,
    updatedAt: nowIso,
    revisionCount: prevRevisions.length + 1,
    revisions: prevRevisions
  };

  // Preserve previous completion states when updating an existing campaign
  const prevTaskMap = new Map();
  if (isUpdate) {
    for (const t of existingTasks || []) {
      if (t && t.campaignId === finalId) {
        prevTaskMap.set(`${t.itemKey}::${t.action}`, t);
      }
    }
  }

  const nextTasks = [];
  const actionsToBuild = expiryDueDate ? ['start', 'expiry'] : ['start'];
  for (const item of campaignItems) {
    for (const action of actionsToBuild) {
      const dueDate = action === 'start' ? dateCheck.startDate : expiryDueDate;
      const prev = prevTaskMap.get(`${item.itemKey}::${action}`);
      const status = prev?.status === 'completed' ? 'completed' : 'pending';
      const completedAt = status === 'completed' ? (prev?.completedAt || null) : null;
      nextTasks.push({
        id: makeTaskId(finalId, item.itemKey, action),
        campaignId: finalId,
        campaignName: trimmedName,
        campaignType: campaign.type,
        itemKey: item.itemKey,
        productCode: item.code,
        productName: item.name,
        category: item.category,
        mrp: item.mrp,
        retail: item.retail,
        offer: item.offer,
        action, // 'start' | 'expiry'
        dueDate,
        status, // 'pending' | 'completed'
        completedAt,
        updatedAt: prev?.status === 'completed' && prev?.updatedAt ? prev.updatedAt : nowIso
      });
    }
  }

  const importRecord = {
    id: generateOfferId('imp'),
    campaignId: finalId,
    campaignName: trimmedName,
    campaignType: campaign.type,
    mode: isUpdate ? 'update' : 'new',
    sourceFile: campaign.sourceFile,
    sheets: campaign.sheets,
    itemCount: campaignItems.length,
    duplicateRowsRemoved: deduped.duplicateCount,
    startDate: dateCheck.startDate,
    endDate: dateCheck.endDate,
    importedAt: nowIso
  };

  return { campaign, tasks: nextTasks, importRecord, duplicateRowsRemoved: deduped.duplicateCount };
}

/**
 * Replaces a campaign's tasks inside the full task list while keeping tasks
 * belonging to all other campaigns untouched.
 */
export function replaceCampaignTasks(allTasks = [], campaignId, campaignTasks = []) {
  const kept = (allTasks || []).filter(t => t && t.campaignId !== campaignId);
  return [...kept, ...(campaignTasks || [])];
}

/**
 * Manual toggle between 'pending' and 'completed'. Never auto-completes tasks.
 */
export function toggleTaskStatus(task, nowIso = new Date().toISOString()) {
  if (!task) return null;
  const nextCompleted = task.status !== 'completed';
  return {
    ...task,
    status: nextCompleted ? 'completed' : 'pending',
    completedAt: nextCompleted ? nowIso : null,
    updatedAt: nowIso
  };
}

/**
 * Operational task display status (distinct from offer validity).
 */
export function getTaskOperationalStatus(task, todayIso = getLocalTodayIso()) {
  if (task?.status === 'completed') return 'completed';
  if (isValidIsoDate(task?.dueDate) && task.dueDate < todayIso) return 'overdue';
  return 'pending';
}

/* ----------------------------------------------------------------------------
 * Today's Summary Dashboard & Campaign History Filters
 * ---------------------------------------------------------------------------- */

export function computeTodaySummary(campaigns = [], tasks = [], todayIso = getLocalTodayIso()) {
  const campMap = new Map();
  let activeCampaigns = 0;
  let activeOfferItems = 0;
  let campaignsStartingToday = 0;
  let campaignsEndingToday = 0;
  let upcomingCampaignsCount = 0;
  const upcomingCampaigns = [];

  for (const c of campaigns || []) {
    if (!c || !c.id) continue;
    campMap.set(c.id, c);
    const validity = getCampaignValidityStatus(c, todayIso);
    const count = Number(c.itemCount ?? (Array.isArray(c.items) ? c.items.length : 0));
    if (validity === 'active' || validity === 'expiring') {
      activeCampaigns++;
      activeOfferItems += count;
    }
    if (c.startDate === todayIso) campaignsStartingToday++;
    if (c.endDate === todayIso) campaignsEndingToday++;
    if (validity === 'upcoming') {
      upcomingCampaignsCount++;
      upcomingCampaigns.push({ ...c, validityStatus: validity, daysUntilStart: diffDaysIso(todayIso, c.startDate) });
    }
  }

  upcomingCampaigns.sort((a, b) => String(a.startDate).localeCompare(String(b.startDate)));

  let startActionsDueToday = 0;
  let expiryActionsDueToday = 0;
  let completedTasksToday = 0;
  let pendingTasksToday = 0;
  let overdueIncompleteTasks = 0;

  const enrichedTasks = [];
  for (const t of tasks || []) {
    if (!t || !t.id) continue;
    const camp = campMap.get(t.campaignId);
    const validityStatus = camp ? getCampaignValidityStatus(camp, todayIso) : 'expired';
    const operationalStatus = getTaskOperationalStatus(t, todayIso);
    const isDueToday = t.dueDate === todayIso;
    const isCompletedToday = t.status === 'completed' && t.completedAt
      ? getLocalTodayIso(new Date(t.completedAt)) === todayIso
      : false;

    if (isDueToday && t.action === 'start') startActionsDueToday++;
    if (isDueToday && t.action === 'expiry') expiryActionsDueToday++;
    if (isCompletedToday) completedTasksToday++;
    if (isDueToday && t.status !== 'completed') pendingTasksToday++;
    if (operationalStatus === 'overdue') overdueIncompleteTasks++;

    enrichedTasks.push({
      ...t,
      campaignName: camp?.name || t.campaignName || 'Campaign',
      campaignType: camp?.type || t.campaignType || 'other',
      validityStatus,
      operationalStatus,
      isDueToday,
      isCompletedToday
    });
  }

  // Sort: Overdue pending first, then Due Today pending, then upcoming pending, then completed
  const priorityRank = row => {
    if (row.operationalStatus === 'overdue') return 0;
    if (row.isDueToday && row.operationalStatus === 'pending') return 1;
    if (row.operationalStatus === 'pending') return 2;
    if (row.isCompletedToday) return 3;
    return 4;
  };

  enrichedTasks.sort((a, b) => {
    const r = priorityRank(a) - priorityRank(b);
    if (r !== 0) return r;
    const d = String(a.dueDate || '').localeCompare(String(b.dueDate || ''));
    if (d !== 0) return d;
    if (a.action !== b.action) return a.action === 'expiry' ? -1 : 1;
    return String(a.productName || '').localeCompare(String(b.productName || ''));
  });

  return {
    todayIso,
    metrics: {
      activeCampaigns,
      activeOfferItems,
      campaignsStartingToday,
      campaignsEndingToday,
      startActionsDueToday,
      expiryActionsDueToday,
      completedTasksToday,
      pendingTasksToday,
      overdueIncompleteTasks,
      upcomingCampaigns: upcomingCampaignsCount
    },
    tasks: enrichedTasks,
    actionableTasks: enrichedTasks.filter(t => t.operationalStatus === 'overdue' || t.isDueToday),
    upcomingCampaigns
  };
}

export function filterCampaignHistory(campaigns = [], filters = {}, todayIso = getLocalTodayIso()) {
  const search = String(filters.search || '').trim().toUpperCase();
  const type = String(filters.type || 'all');
  const status = String(filters.status || 'all');

  return (campaigns || [])
    .filter(c => c && c.id)
    .map(c => ({ ...c, validityStatus: getCampaignValidityStatus(c, todayIso) }))
    .filter(c => {
      if (search && !String(c.name || '').toUpperCase().includes(search)) return false;
      if (type !== 'all' && c.type !== type) return false;
      if (status === 'active') {
        // Expiring today is still inclusively active
        return c.validityStatus === 'active' || c.validityStatus === 'expiring';
      }
      if (status === 'upcoming' || status === 'expired') {
        return c.validityStatus === status;
      }
      return true;
    })
    .sort((a, b) => String(b.updatedAt || b.importedAt || '').localeCompare(String(a.updatedAt || a.importedAt || '')));
}

/* ----------------------------------------------------------------------------
 * Backup & Restore Merge Compatibility (used by backup.js)
 * ---------------------------------------------------------------------------- */

function isoTimestampMs(v) {
  if (!v) return 0;
  const n = Number(v);
  if (Number.isFinite(n) && n > 1000000000) return n;
  const parsed = Date.parse(String(v));
  return Number.isFinite(parsed) ? parsed : 0;
}

export function mergeOfferCampaigns(existingList = [], incomingList = []) {
  const map = new Map();
  for (const c of Array.isArray(existingList) ? existingList : []) {
    if (c && c.id) map.set(c.id, c);
  }
  for (const inc of Array.isArray(incomingList) ? incomingList : []) {
    if (!inc || !inc.id) continue;
    const cur = map.get(inc.id);
    if (!cur) {
      map.set(inc.id, inc);
      continue;
    }
    const curTs = isoTimestampMs(cur.updatedAt || cur.importedAt);
    const incTs = isoTimestampMs(inc.updatedAt || inc.importedAt);
    const winner = incTs >= curTs ? inc : cur;
    const loser = winner === inc ? cur : inc;

    // Merge revision histories without dropping prior revisions
    const revSeen = new Set();
    const mergedRevs = [];
    for (const r of [...(loser.revisions || []), ...(winner.revisions || [])]) {
      const sig = `${r?.savedAt || ''}|${r?.previousStartDate || ''}|${r?.previousEndDate || ''}|${r?.previousItemCount || 0}`;
      if (!revSeen.has(sig)) {
        revSeen.add(sig);
        mergedRevs.push(r);
      }
    }
    map.set(inc.id, {
      ...winner,
      importedAt: winner.importedAt || loser.importedAt,
      revisions: mergedRevs,
      revisionCount: Math.max(Number(winner.revisionCount || 1), mergedRevs.length + 1)
    });
  }
  return Array.from(map.values()).sort((a, b) =>
    String(b.updatedAt || b.importedAt || '').localeCompare(String(a.updatedAt || a.importedAt || ''))
  );
}

export function mergeOfferTasks(existingList = [], incomingList = []) {
  const map = new Map();
  const keyOf = t => t.id || makeTaskId(t.campaignId, t.itemKey || makeItemKey({ code: t.productCode, name: t.productName }), t.action);

  for (const t of Array.isArray(existingList) ? existingList : []) {
    if (t && t.campaignId && t.action) map.set(keyOf(t), t);
  }
  for (const inc of Array.isArray(incomingList) ? incomingList : []) {
    if (!inc || !inc.campaignId || !inc.action) continue;
    const k = keyOf(inc);
    const cur = map.get(k);
    if (!cur) {
      map.set(k, inc);
      continue;
    }
    const curTs = isoTimestampMs(cur.updatedAt || cur.completedAt);
    const incTs = isoTimestampMs(inc.updatedAt || inc.completedAt);
    if (incTs > curTs) {
      map.set(k, inc);
    } else if (curTs > incTs) {
      map.set(k, cur);
    } else {
      // Equal timestamps: prefer completed record so staff work is never lost
      map.set(k, inc.status === 'completed' ? inc : cur);
    }
  }
  return Array.from(map.values());
}

export function mergeOfferImportHistory(existingList = [], incomingList = []) {
  const map = new Map();
  for (const h of Array.isArray(existingList) ? existingList : []) {
    if (h && h.id) map.set(h.id, h);
  }
  for (const inc of Array.isArray(incomingList) ? incomingList : []) {
    if (inc && inc.id) map.set(inc.id, inc);
  }
  return Array.from(map.values()).sort((a, b) =>
    String(b.importedAt || '').localeCompare(String(a.importedAt || ''))
  );
}

/* ----------------------------------------------------------------------------
 * Consolidated Productivity Update Helpers:
 * - Reuse CORE/NON-CORE FOCUS imports without forcing re-import
 * - Compare Only engine using exact integer-paise math
 * - Multi-format OCR & legacy .xls text fallback parser
 * - Compact status grouping ('to_start' | 'running' | 'to_close' | 'all')
 * ---------------------------------------------------------------------------- */

const NON_RULE_LABELS = new Set(['CORE FOCUS', 'NON-CORE FOCUS', 'FOCUS', 'OCR IMPORT', 'OFFER LIST', '']);
const UNSUPPORTED_OFFER_RE = /\b(MIX|MIXED|ASSORTED|ANY\s+\d+|COMBO|WITH|FREE\s+GIFT|GIFT|COUPON|CASHBACK|ON\s+PURCHASE|PURCHASE\s+OF|WORTH|ABOVE|BELOW|MIN(?:IMUM)?|MAX(?:IMUM)?|UP\s*TO|UPTO|2ND|SECOND|3RD|THIRD|SELECT|SELECTED|OTHER|DIFF(?:ERENT)?|CLUB|AT\s*₹|AT\s*RS|EXTRA\s+FREE|CONDITION|T&C|OR\s+MORE|CHECK)\b/i;

/**
 * Canonical product CODE / barcode normalization for strict code-only matching.
 * Preserves leading zeros, handles numeric spreadsheet cells (".0"), and
 * strictly rejects product names or alphabetic text.
 */
export function normalizeOfferCode(raw) {
  let s = cleanProductCode(raw);
  if (!s) return '';
  s = s.replace(/\s+/g, '');
  if (!/^\d+$/.test(s)) return '';
  if (s.length <= 9) return normalizeBansal(s);
  if (s.length <= 18) return s;
  return '';
}

function parseDecimalRatio(rawStr) {
  const s = String(rawStr ?? '').trim();
  if (!/^\d+(?:\.\d+)?$/.test(s)) return null;
  const parts = s.split('.');
  if (parts.length === 1) return { num: BigInt(parts[0]), den: 1n };
  const frac = parts[1];
  return { num: BigInt(parts[0] + frac), den: 10n ** BigInt(frac.length) };
}

function formatCentsCompact(cents) {
  if (!Number.isFinite(cents)) return '';
  return money(cents);
}

/**
 * Parses a single offer instruction string into a structured rule.
 * Supported:
 *   - Direct SP: "SP ₹50", "₹49.50", "50", "Offer ₹35", "ONLY 99"
 *   - Rupee OFF on MRP: "₹45 OFF", "₹45 OFF on MRP", "RS 45 OFF", "Flat ₹45 OFF"
 *   - Percent OFF on MRP: "18% OFF", "Flat 25% OFF", "12.5% OFF on MRP"
 *   - Buy X Get Y Free (same product): "B1G1", "B1G2", "B2G2", "BUY 2 GET 1 FREE", etc.
 * Rejects mixed-product, conditional, incomplete, or ambiguous instructions.
 */
const OFFER_WORD_NUMBERS = {
  ONE: '1', TWO: '2', THREE: '3', FOUR: '4', FIVE: '5',
  SIX: '6', SEVEN: '7', EIGHT: '8', NINE: '9', TEN: '10'
};

function normalizeOfferTokens(raw) {
  let s = String(raw ?? '')
    .replace(/\u00A0/g, ' ')
    .replace(/[–—]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
  // Normalize BUY1 -> BUY 1, GET2 -> GET 2, 1+1 -> 1 + 1
  s = s.replace(/\b(BUY|GET)(\d{1,3})\b/gi, '$1 $2');
  // Replace written number words ONLY in Buy/Get context so product words stay safe
  if (/\b(?:BUY|GET)\b/i.test(s)) {
    s = s.replace(/\b(ONE|TWO|THREE|FOUR|FIVE|SIX|SEVEN|EIGHT|NINE|TEN)\b/gi, m => OFFER_WORD_NUMBERS[m.toUpperCase()] || m);
  }
  return s.replace(/\s+/g, ' ').trim();
}

export function parseOfferInstruction(rawText) {
  const raw = String(rawText ?? '').trim().replace(/\s+/g, ' ');
  if (!raw || raw === '-' || raw === '—' || /^N\/?A$/i.test(raw)) {
    return { ok: false, kind: 'empty', raw: '', label: '', reason: 'No offer SP or instruction.' };
  }
  const upper = raw.toUpperCase();
  if (NON_RULE_LABELS.has(upper)) {
    return { ok: false, kind: 'empty', raw, label: '', reason: 'No offer SP or instruction.' };
  }

  // Handle "S: ... | B: ..." from split S/B spreadsheet columns
  if (/^S:\s*/i.test(raw) || /\|\s*B:\s*/i.test(raw)) {
    const parts = raw.split('|').map(p => p.replace(/^[SB]:\s*/i, '').trim()).filter(Boolean);
    if (parts.length === 1) return parseOfferInstruction(parts[0]);
    const parsedParts = parts.map(parseOfferInstruction);
    if (parsedParts.every(p => p.ok) && parsedParts.every(p => p.label === parsedParts[0].label)) {
      return parsedParts[0];
    }
    return { ok: false, kind: 'ambiguous', raw, label: raw, reason: `Conflicting or unclear S/B offer columns: "${raw}"` };
  }

  const norm = normalizeOfferTokens(raw);

  // Reject conditional / mixed-product / promo-gift schemes immediately
  if (UNSUPPORTED_OFFER_RE.test(norm)) {
    return { ok: false, kind: 'unsupported', raw, label: raw, reason: `Needs review — conditional or mixed-product offer: "${raw}"` };
  }

  // Reject ambiguous "FLAT 99" / "FLAT RS 99" / "FLAT 99/-" (no %, no OFF/DISC/ONLY)
  if (/^FLAT\s+(?:₹|RS\.?\s*|INR\s*)?\d+(?:\.\d{1,2})?\s*(?:\/-)?$/i.test(norm)) {
    return { ok: false, kind: 'ambiguous', raw, label: raw, reason: `Ambiguous offer "${raw}" — specify % OFF, ₹ OFF, or ONLY.` };
  }

  // 1. BUY X GET Y FREE (same product): B1G1, BUY 1 GET ONE FREE, 1+1 FREE, 1+2 FREE, etc.
  const bgShort = norm.match(/^B\s*(\d{1,3})\s*G\s*(\d{1,3})(?:\s*FREE)?$/i);
  const bgPlus = !bgShort ? norm.match(/^(\d{1,3})\s*\+\s*(\d{1,3})(?:\s*(?:FREE|PCS?\s*FREE|UNITS?\s*FREE))?$/i) : null;
  const bgLong = (!bgShort && !bgPlus) ? norm.match(/^BUY\s+(\d{1,3})\s+GET\s+(\d{1,3})(?:\s+(?:FREE|PCS?\s*FREE|UNITS?\s*FREE))?$/i) : null;
  const bgMatch = bgShort || bgPlus || bgLong;
  if (bgMatch) {
    const buy = Number(bgMatch[1]);
    const get = Number(bgMatch[2]);
    if (!Number.isInteger(buy) || !Number.isInteger(get) || buy < 1 || get < 1 || buy > 100 || get > 100) {
      return { ok: false, kind: 'ambiguous', raw, label: raw, reason: `Invalid Buy/Get quantities in "${raw}"` };
    }
    const label = (buy === 1 && get === 1) ? 'B1G1'
      : (buy === 1 && get === 2) ? 'B1G2'
        : (buy === 2 && get === 2) ? 'B2G2'
          : `BUY ${buy} GET ${get} FREE`;
    return { ok: true, kind: 'buy_get', buy, get, raw, label };
  }

  // 2. Percent OFF (e.g. "18% OFF", "Flat 25%", "20 PERCENT DISCOUNT", "20% ON MRP")
  const pctNorm = norm.replace(/\bPERCENT(?:AGE)?\b/gi, '%');
  const pctMatch = pctNorm.match(/^(?:FLAT\s+)?(\d+(?:\.\d{1,4})?)\s*%\s*(?:OFF|DISC(?:OUNT)?)?(?:\s+ON\s+M\.?\s*R\.?\s*P\.?)?$/i);
  if (pctMatch) {
    const pctNumFloat = Number(pctMatch[1]);
    const ratio = parseDecimalRatio(pctMatch[1]);
    if (!ratio || !Number.isFinite(pctNumFloat) || pctNumFloat <= 0 || pctNumFloat >= 100) {
      return { ok: false, kind: 'ambiguous', raw, label: raw, reason: `Invalid percentage in "${raw}"` };
    }
    const pctClean = pctMatch[1].replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '');
    return { ok: true, kind: 'percent_off', pctText: pctClean, pctNum: ratio.num, pctDen: ratio.den, raw, label: `${pctClean}% OFF` };
  }

  // 3. Rupee OFF on MRP (explicit OFF/DISC/DISCOUNT/SAVE/LESS keyword — NEVER matches ONLY)
  const rsOffMatch =
    norm.match(/^(?:SAVE|LESS)\s+(?:₹|RS\.?\s*|INR\s*)?(\d{1,6}(?:,\d{3})*(?:\.\d{1,2})?)\s*(?:\/-)?(?:\s*(?:RS\.?|RUPEES?|INR))?(?:\s+(?:OFF|ON\s+M\.?\s*R\.?\s*P\.?))?$/i)
    || norm.match(/^(?:FLAT\s+)?(?:DISCOUNT|DISC)\s+(?:OF\s+)?(?:₹|RS\.?\s*|INR\s*)?(\d{1,6}(?:,\d{3})*(?:\.\d{1,2})?)\s*(?:\/-)?(?:\s*(?:RS\.?|RUPEES?|INR))?(?:\s+ON\s+M\.?\s*R\.?\s*P\.?)?$/i)
    || norm.match(/^(?:FLAT\s+)?(?:₹|RS\.?\s*|INR\s*)(\d{1,6}(?:,\d{3})*(?:\.\d{1,2})?)\s*(?:\/-)?\s*(?:OFF|DISC(?:OUNT)?)(?:\s+ON\s+M\.?\s*R\.?\s*P\.?)?$/i)
    || norm.match(/^(?:FLAT\s+)?(\d{1,6}(?:,\d{3})*(?:\.\d{1,2})?)\s*(?:\/-)?\s*(?:(?:₹|RS\.?|RUPEES?|INR)\s*)?(?:OFF|DISC(?:OUNT)?)(?:\s+ON\s+M\.?\s*R\.?\s*P\.?)?$/i);
  if (rsOffMatch) {
    const offCents = parseMoneyCents(rsOffMatch[1].replace(/,/g, ''));
    if (offCents === null || offCents <= 0) {
      return { ok: false, kind: 'ambiguous', raw, label: raw, reason: `Invalid rupee-off amount in "${raw}"` };
    }
    return { ok: true, kind: 'rupee_off', offCents, raw, label: `₹${formatCentsCompact(offCents)} OFF` };
  }

  // 4. Direct SP (supports "539/- RS ONLY", "539 RS ONLY", "ONLY RS 539", "₹539 ONLY", "RS. 539 ONLY", "ONLY 539/-", "SP ₹50", "50")
  const spMatch = norm.match(
    /^(?:(?:OFFER|NET|SPECIAL|NEW|FINAL)\s+)?(?:(?:SP|S\.?\s*P\.?|RETAIL(?:\s+PRICE)?|SALE\s+PRICE|PRICE|ONLY)\s*:?\s*)?(?:₹|RS\.?\s*|INR\s*)?(\d{1,6}(?:,\d{3})*(?:\.\d{1,2})?)\s*(?:\/-)?\s*(?:RS\.?|RUPEES?|INR)?\s*(?:\/-)?\s*(?:ONLY)?$/i
  );
  if (spMatch) {
    const hasOnlyBefore = /\bONLY\b/i.test(norm.slice(0, norm.search(/\d/)));
    const hasOnlyAfter = /\bONLY\b/i.test(norm.slice(norm.search(/\d/)));
    if (hasOnlyBefore && hasOnlyAfter) {
      return { ok: false, kind: 'ambiguous', raw, label: raw, reason: `Unclear offer "${raw}"` };
    }
    const cleaned = spMatch[1].replace(/,/g, '');
    const spCents = parseMoneyCents(cleaned);
    if (spCents === null || spCents <= 0) {
      return { ok: false, kind: 'ambiguous', raw, label: raw, reason: `Invalid selling price in "${raw}"` };
    }
    return { ok: true, kind: 'direct_sp', spCents, raw, label: `SP ₹${formatCentsCompact(spCents)}` };
  }

  return { ok: false, kind: 'unsupported', raw, label: raw, reason: `Unsupported offer instruction: "${raw}"` };
}

/**
 * Exact integer-paise calculation of expected unit selling price from an offer
 * instruction and CURRENT Stock Report MRP (never imported offer file MRP).
 */
export function calculateExpectedPriceRange(instruction, stockMrpCents) {
  if (!instruction || !instruction.ok) {
    return { ok: false, error: instruction?.reason || 'Invalid offer instruction.' };
  }
  if (instruction.kind === 'direct_sp') {
    const sp = instruction.spCents;
    return {
      ok: true,
      minCents: sp,
      maxCents: sp,
      displayCents: sp,
      recurring: false,
      label: instruction.label
    };
  }
  if (stockMrpCents === null || stockMrpCents === undefined || stockMrpCents <= 0) {
    return { ok: false, error: 'Stock Report MRP required to calculate this offer.' };
  }
  const mrp = BigInt(stockMrpCents);

  if (instruction.kind === 'rupee_off') {
    const off = BigInt(instruction.offCents);
    if (off >= mrp) {
      return { ok: false, error: `Offer discount ₹${formatCentsCompact(instruction.offCents)} >= Stock MRP ₹${formatCentsCompact(stockMrpCents)}.` };
    }
    const exp = Number(mrp - off);
    return { ok: true, minCents: exp, maxCents: exp, displayCents: exp, recurring: false, label: instruction.label };
  }

  if (instruction.kind === 'percent_off') {
    const totalDen = 100n * instruction.pctDen;
    const keepNum = totalDen - instruction.pctNum;
    if (keepNum <= 0n) {
      return { ok: false, error: `Percentage ${instruction.pctText}% leaves no positive selling price.` };
    }
    const num = mrp * keepNum;
    const floorCents = num / totalDen;
    const ceilCents = (num + totalDen - 1n) / totalDen;
    const min = Number(floorCents);
    const max = Number(ceilCents);
    return {
      ok: true,
      minCents: min,
      maxCents: max,
      displayCents: min,
      recurring: min !== max,
      label: instruction.label
    };
  }

  if (instruction.kind === 'buy_get') {
    const buy = BigInt(instruction.buy);
    const total = BigInt(instruction.buy + instruction.get);
    const num = mrp * buy;
    const floorCents = num / total;
    const ceilCents = (num + total - 1n) / total;
    const min = Number(floorCents);
    const max = Number(ceilCents);
    return {
      ok: true,
      minCents: min,
      maxCents: max,
      displayCents: min,
      recurring: min !== max,
      label: instruction.label
    };
  }

  return { ok: false, error: 'Unsupported offer rule.' };
}

function formatCostUnitSuffix(stockUnit = '') {
  const u = String(stockUnit ?? '').trim().toUpperCase();
  if (!u || /^(PC|PCS|PIECE|PIECES|NO|NOS|UNIT|UNITS|EA|EACH|PKT|PACK)$/.test(u)) return '/pc';
  if (/^(KG|KGS|KILO)$/.test(u)) return '/kg';
  if (/^(G|GM|GMS|GRAM|GRAMS)$/.test(u)) return '/g';
  if (/^(L|LT|LTR|LTS|LITRE|LITRES)$/.test(u)) return '/ltr';
  if (/^(ML)$/.test(u)) return '/ml';
  return `/${u.toLowerCase()}`;
}

/**
 * Evaluates expected offer SP against Stock Report COST price (never offer file cost/MRP).
 * Handles missing/invalid/incomparable cost safely and avoids falsely claiming definite loss
 * when recurring paise rounding straddles the cost price.
 */
export function evaluateBelowCost(expRange, stockProduct = null, offerRow = null) {
  if (!expRange?.ok || !stockProduct) {
    return { status: 'unavailable', label: '', lossMinCents: 0, lossMaxCents: 0, costSp: '' };
  }
  const rawCost = stockProduct.cost;
  const costCents = parseMoneyCents(rawCost);
  if (costCents === null || costCents <= 0) {
    return { status: 'unavailable', label: '', lossMinCents: 0, lossMaxCents: 0, costSp: '' };
  }
  // Never compare if explicitly marked incomparable tax or unit basis
  if (offerRow?.taxBasis && stockProduct?.taxBasis && String(offerRow.taxBasis).trim().toUpperCase() !== String(stockProduct.taxBasis).trim().toUpperCase()) {
    return { status: 'unavailable', label: '', lossMinCents: 0, lossMaxCents: 0, costSp: '' };
  }
  if (offerRow?.costUnit && stockProduct?.stockUnit && String(offerRow.costUnit).trim().toUpperCase() !== String(stockProduct.stockUnit).trim().toUpperCase()) {
    return { status: 'unavailable', label: '', lossMinCents: 0, lossMaxCents: 0, costSp: '' };
  }

  const suffix = formatCostUnitSuffix(stockProduct.stockUnit);
  const costSp = formatCentsCompact(costCents);
  if (expRange.maxCents < costCents) {
    const lossMinCents = costCents - expRange.maxCents;
    const lossMaxCents = costCents - expRange.minCents;
    const displayLoss = costCents - expRange.displayCents;
    return {
      status: 'definite',
      label: `Below cost by ₹${formatCentsCompact(displayLoss)}${suffix}`,
      lossMinCents,
      lossMaxCents,
      costSp
    };
  }
  if (expRange.minCents < costCents && expRange.maxCents >= costCents) {
    return {
      status: 'rounding_borderline',
      label: `Near cost (₹${costSp}${suffix}) — check rounding`,
      lossMinCents: 0,
      lossMaxCents: costCents - expRange.minCents,
      costSp
    };
  }
  return { status: 'none', label: '', lossMinCents: 0, lossMaxCents: 0, costSp };
}

/**
 * Shared offer evaluation function reused across Offer Manager (Excel/CSV/OCR)
 * and File to Boards. ALWAYS computes rules using Stock Report MRP.
 */
export function evaluateOfferForProduct(offerRow = {}, stockProduct = null, { liveSnapshot = null } = {}) {
  if (!stockProduct) {
    return {
      ok: false,
      status: 'not_found',
      reason: 'Not found in current Stock Report.',
      belowCost: { status: 'unavailable', label: '', lossMinCents: 0, lossMaxCents: 0, costSp: '' }
    };
  }

  const stockMrpCents = parseMoneyCents(stockProduct.mrp);
  const currentRaw = liveSnapshot?.verified
    ? (liveSnapshot.effectiveSellingPrice || liveSnapshot.sellingPrice)
    : stockProduct.retail;
  const currentCents = parseMoneyCents(currentRaw);
  const stockMrp = stockMrpCents !== null ? formatCentsCompact(stockMrpCents) : '';
  const currentSp = currentCents !== null ? formatCentsCompact(currentCents) : '';

  const rawOfferInstr = String(offerRow?.offer ?? '').trim();
  const parsedInstr = parseOfferInstruction(rawOfferInstr);

  const rawDirectSp = offerRow?.retail ?? offerRow?.offerSp ?? '';
  const directSpCents = parseMoneyCents(rawDirectSp);
  const hasDirectSp = directSpCents !== null && directSpCents > 0;
  const hasInvalidDirectSp = String(rawDirectSp ?? '').trim() !== '' && !hasDirectSp;

  let effectiveInstr = null;
  let expRange = null;

  if (parsedInstr.kind !== 'empty' && !parsedInstr.ok) {
    return {
      ok: false,
      status: 'needs_review',
      conflict: false,
      reason: parsedInstr.reason,
      ruleLabel: rawOfferInstr,
      stockMrp,
      currentSp,
      requiredSp: hasDirectSp ? formatCentsCompact(directSpCents) : '',
      belowCost: { status: 'unavailable', label: '', lossMinCents: 0, lossMaxCents: 0, costSp: '' }
    };
  }

  if (parsedInstr.ok && hasDirectSp) {
    const ruleRange = calculateExpectedPriceRange(parsedInstr, stockMrpCents);
    if (!ruleRange.ok) {
      return {
        ok: false,
        status: 'needs_review',
        conflict: true,
        reason: ruleRange.error,
        ruleLabel: parsedInstr.label,
        stockMrp,
        currentSp,
        requiredSp: formatCentsCompact(directSpCents),
        belowCost: { status: 'unavailable', label: '', lossMinCents: 0, lossMaxCents: 0, costSp: '' }
      };
    }
    if (directSpCents < ruleRange.minCents || directSpCents > ruleRange.maxCents) {
      const ruleTxt = ruleRange.recurring
        ? `₹${formatCentsCompact(ruleRange.minCents)}/₹${formatCentsCompact(ruleRange.maxCents)}`
        : `₹${formatCentsCompact(ruleRange.displayCents)}`;
      return {
        ok: false,
        status: 'needs_review',
        conflict: true,
        reason: `Conflict: file SP ₹${formatCentsCompact(directSpCents)} vs ${parsedInstr.label} = ${ruleTxt} on Stock MRP ₹${stockMrp}.`,
        ruleLabel: parsedInstr.label,
        stockMrp,
        currentSp,
        requiredSp: formatCentsCompact(ruleRange.displayCents),
        belowCost: { status: 'unavailable', label: '', lossMinCents: 0, lossMaxCents: 0, costSp: '' }
      };
    }
    effectiveInstr = parsedInstr;
    expRange = ruleRange;
  } else if (parsedInstr.ok) {
    const ruleRange = calculateExpectedPriceRange(parsedInstr, stockMrpCents);
    if (!ruleRange.ok) {
      return {
        ok: false,
        status: 'needs_review',
        conflict: false,
        reason: ruleRange.error,
        ruleLabel: parsedInstr.label,
        stockMrp,
        currentSp,
        requiredSp: '',
        belowCost: { status: 'unavailable', label: '', lossMinCents: 0, lossMaxCents: 0, costSp: '' }
      };
    }
    effectiveInstr = parsedInstr;
    expRange = ruleRange;
  } else if (hasDirectSp) {
    effectiveInstr = { ok: true, kind: 'direct_sp', spCents: directSpCents, label: `SP ₹${formatCentsCompact(directSpCents)}` };
    expRange = calculateExpectedPriceRange(effectiveInstr, stockMrpCents);
  } else {
    return {
      ok: false,
      status: 'needs_review',
      conflict: false,
      reason: hasInvalidDirectSp ? `Invalid offer price "${rawDirectSp}".` : 'No numeric offer SP or supported offer instruction found.',
      ruleLabel: rawOfferInstr,
      stockMrp,
      currentSp,
      requiredSp: '',
      belowCost: { status: 'unavailable', label: '', lossMinCents: 0, lossMaxCents: 0, costSp: '' }
    };
  }

  const belowCost = evaluateBelowCost(expRange, stockProduct, offerRow);
  const requiredSp = formatCentsCompact(expRange.displayCents);
  const requiredMinSp = formatCentsCompact(expRange.minCents);
  const requiredMaxSp = formatCentsCompact(expRange.maxCents);

  if (currentCents === null) {
    return {
      ok: false,
      status: 'needs_review',
      conflict: false,
      reason: 'Current SP unavailable in Stock Report.',
      ruleLabel: effectiveInstr.label,
      stockMrp,
      currentSp: '',
      requiredSp,
      requiredMinSp,
      requiredMaxSp,
      recurring: expRange.recurring,
      expectedRange: expRange,
      belowCost
    };
  }

  const isMatched = currentCents >= expRange.minCents && currentCents <= expRange.maxCents;
  const source = liveSnapshot?.verified ? 'live' : 'snapshot';
  const reqDisplay = isMatched ? currentSp : requiredSp;

  return {
    ok: true,
    status: isMatched ? 'matched' : 'need_update',
    source,
    ruleLabel: effectiveInstr.label,
    ruleKind: effectiveInstr.kind,
    stockMrp,
    currentSp,
    requiredSp: reqDisplay,
    requiredMinSp,
    requiredMaxSp,
    recurring: expRange.recurring,
    expectedRange: expRange,
    belowCost,
    detail: isMatched
      ? `Current ₹${currentSp} matched (${source === 'live' ? 'R-SOFT LIVE' : 'Snapshot'})`
      : `Current ₹${currentSp} → Offer ₹${requiredSp}`
  };
}

/**
 * Strict code-only lookup against current Stock Report.
 * NEVER matches by product name or fuzzy text.
 */
export function matchOfferCodeOnly(rawCode, master, overrides = {}) {
  const rawClean = cleanProductCode(rawCode).replace(/\s+/g, '');
  const norm = normalizeOfferCode(rawCode);
  if (!norm) return { status: 'NO_CODE', code: '', product: null };
  const products = master?.products || {};
  if (rawClean && products[rawClean]) {
    return { status: 'MATCH', code: rawClean, matchReason: 'code', product: products[rawClean] };
  }
  if (products[norm]) {
    return { status: 'MATCH', code: norm, matchReason: 'code', product: products[norm] };
  }
  const resolved = resolveCode(norm, master, overrides);
  if (resolved.status === 'MATCH' && resolved.code && products[resolved.code]) {
    return { status: 'MATCH', code: resolved.code, matchReason: 'barcode', product: products[resolved.code] };
  }
  if (resolved.status === 'AMBIGUOUS') {
    return { status: 'AMBIGUOUS', code: norm, candidates: resolved.candidates || [], product: null };
  }
  return { status: 'NOT_FOUND', code: norm, product: null };
}

export function extractFocusItemsFromContext(context = {}) {
  const master = context?.master;
  const products = master?.products || {};
  const makeList = (codes, groupName) => {
    const seen = new Set();
    const out = [];
    for (const raw of Array.isArray(codes) ? codes : []) {
      const rawClean = cleanProductCode(raw).replace(/\s+/g, '');
      const norm = normalizeOfferCode(raw);
      if (!norm) continue;
      const code = (rawClean && products[rawClean]) ? rawClean : norm;
      if (seen.has(code)) continue;
      seen.add(code);
      const p = products[code];
      out.push({
        itemKey: makeItemKey({ code, name: p?.name || code }),
        code,
        name: cleanOptionalText(p?.name || code),
        category: groupName,
        mrp: cleanOptionalPrice(p?.mrp),
        retail: cleanOptionalPrice(p?.retail),
        offer: '',
        sheetName: groupName
      });
    }
    return out;
  };
  return {
    core: makeList(context?.focus, 'CORE FOCUS'),
    noncore: makeList(context?.nonCoreFocus, 'NON-CORE FOCUS')
  };
}

/**
 * Code-only comparison engine with shared offer instruction calculation,
 * duplicate conflict detection, and Stock Report below-cost warnings.
 * Imported product names NEVER affect matching or Updated/Not Updated status.
 */
export function compareOfferItems(items = [], context = {}, { liveSnapshots = null } = {}) {
  const master = context?.master || null;
  const products = master?.products || {};
  const overrides = context?.overrides || {};
  const snapshotAt = context?.importedAt || '';

  // First pass: resolve every row strictly by CODE and evaluate against Stock Report
  const prelim = [];
  const byMatchedCode = new Map();

  // Helper for compact Review display on unmatched rows (never invents missing SP/MRP!)
  const computeUnmatchedRequiredDisplay = item => {
    const rawOffer = String(item?.offer ?? '').trim();
    if (rawOffer) {
      const parsed = parseOfferInstruction(rawOffer);
      if (parsed.ok) {
        if (parsed.kind === 'direct_sp') return `Required SP ₹${formatCentsCompact(parsed.spCents)}`;
        return parsed.label;
      }
    }
    const spCents = parseMoneyCents(item?.retail ?? item?.offerSp);
    if (spCents !== null && spCents > 0) {
      return `Required SP ₹${formatCentsCompact(spCents)}`;
    }
    return 'Price unavailable';
  };

  for (const item of Array.isArray(items) ? items : []) {
    const rawCode = item?.code || item?.barcode || '';
    if (item?.needsReview) {
      const reqDisplay = computeUnmatchedRequiredDisplay(item);
      prelim.push({
        kind: 'direct_result',
        result: {
          item,
          status: 'needs_review',
          statusLabel: 'Needs Review',
          matchedCode: '',
          source: 'snapshot',
          snapshotAt,
          stockMrp: '',
          currentSp: '',
          offerSp: item?.retail || '',
          ruleLabel: item?.offer || '',
          requiredDisplay: reqDisplay,
          belowCost: { status: 'unavailable', label: '', lossMinCents: 0, lossMaxCents: 0, costSp: '' },
          detail: item?.reviewReason || reqDisplay
        }
      });
      continue;
    }

    const normCode = normalizeOfferCode(rawCode);
    if (!normCode) {
      const reqDisplay = computeUnmatchedRequiredDisplay(item);
      prelim.push({
        kind: 'direct_result',
        result: {
          item,
          status: 'needs_review',
          statusLabel: 'Needs Review',
          matchedCode: '',
          source: 'snapshot',
          snapshotAt,
          stockMrp: '',
          currentSp: '',
          offerSp: item?.retail || '',
          ruleLabel: item?.offer || '',
          requiredDisplay: reqDisplay,
          belowCost: { status: 'unavailable', label: '', lossMinCents: 0, lossMaxCents: 0, costSp: '' },
          detail: 'Missing or invalid product CODE (product names are not used for matching).'
        }
      });
      continue;
    }

    if (!master?.products) {
      const reqDisplay = computeUnmatchedRequiredDisplay(item);
      prelim.push({
        kind: 'direct_result',
        result: {
          item,
          status: 'not_found',
          statusLabel: 'Not Found',
          matchedCode: '',
          source: 'snapshot',
          snapshotAt,
          stockMrp: '',
          currentSp: '',
          offerSp: item?.retail || '',
          ruleLabel: item?.offer || '',
          requiredDisplay: reqDisplay,
          belowCost: { status: 'unavailable', label: '', lossMinCents: 0, lossMaxCents: 0, costSp: '' },
          detail: 'Stock Report not loaded.'
        }
      });
      continue;
    }

    const match = matchOfferCodeOnly(rawCode, master, overrides);
    if (match.status === 'AMBIGUOUS') {
      const reqDisplay = computeUnmatchedRequiredDisplay(item);
      prelim.push({
        kind: 'direct_result',
        result: {
          item,
          status: 'needs_review',
          statusLabel: 'Needs Review',
          matchedCode: '',
          source: 'snapshot',
          snapshotAt,
          stockMrp: '',
          currentSp: '',
          offerSp: item?.retail || '',
          ruleLabel: item?.offer || '',
          requiredDisplay: reqDisplay,
          belowCost: { status: 'unavailable', label: '', lossMinCents: 0, lossMaxCents: 0, costSp: '' },
          detail: `Multiple products match barcode ${normCode}.`
        }
      });
      continue;
    }
    if (match.status !== 'MATCH') {
      const reqDisplay = computeUnmatchedRequiredDisplay(item);
      prelim.push({
        kind: 'direct_result',
        result: {
          item,
          status: 'not_found',
          statusLabel: 'Not Found',
          matchedCode: '',
          source: 'snapshot',
          snapshotAt,
          stockMrp: '',
          currentSp: '',
          offerSp: item?.retail || '',
          ruleLabel: item?.offer || '',
          requiredDisplay: reqDisplay,
          belowCost: { status: 'unavailable', label: '', lossMinCents: 0, lossMaxCents: 0, costSp: '' },
          detail: reqDisplay
        }
      });
      continue;
    }

    const live = liveSnapshots && liveSnapshots[match.code]?.verified ? liveSnapshots[match.code] : null;
    const evalRes = evaluateOfferForProduct(item, match.product, { liveSnapshot: live });
    const entry = { kind: 'matched', item, match, live, evalRes };
    prelim.push(entry);
    if (!byMatchedCode.has(match.code)) byMatchedCode.set(match.code, []);
    byMatchedCode.get(match.code).push(entry);
  }

  // Detect conflicting duplicate offer rows for the same canonical CODE
  const conflictingCodes = new Set();
  for (const [code, entries] of byMatchedCode.entries()) {
    if (entries.length < 2) continue;
    const sigs = new Set(entries.map(e => {
      if (e.evalRes.expectedRange) {
        return `${e.evalRes.expectedRange.minCents}-${e.evalRes.expectedRange.maxCents}`;
      }
      return `ERR:${e.evalRes.reason || e.item?.offer || e.item?.retail || ''}`;
    }));
    if (sigs.size > 1) conflictingCodes.add(code);
  }

  const results = [];
  const counts = { matched: 0, need_update: 0, not_found: 0, needs_review: 0, below_cost: 0 };

  for (const entry of prelim) {
    if (entry.kind === 'direct_result') {
      const st = entry.result.status;
      counts[st] = (counts[st] || 0) + 1;
      results.push(entry.result);
      continue;
    }

    const { item, match, live, evalRes } = entry;
    const stockName = cleanOptionalText(match.product?.name) || match.code;
    const stamp = live ? (live.checkedAtIso || '') : snapshotAt;

    if (conflictingCodes.has(match.code)) {
      counts.needs_review++;
      results.push({
        item: { ...item, name: stockName },
        status: 'needs_review',
        statusLabel: 'Needs Review',
        matchedCode: match.code,
        matchReason: match.matchReason,
        source: live ? 'live' : 'snapshot',
        snapshotAt: stamp,
        stockMrp: evalRes.stockMrp || '',
        currentSp: evalRes.currentSp || '',
        offerSp: evalRes.requiredSp || '',
        ruleLabel: evalRes.ruleLabel || item?.offer || '',
        belowCost: { status: 'unavailable', label: '', lossMinCents: 0, lossMaxCents: 0, costSp: '' },
        detail: `Conflicting offer rows found for CODE ${match.code} — verify manually.`
      });
      continue;
    }

    if (evalRes.belowCost?.status === 'definite' || evalRes.belowCost?.status === 'rounding_borderline') {
      counts.below_cost++;
    }

    if (!evalRes.ok) {
      counts.needs_review++;
      results.push({
        item: { ...item, name: stockName },
        status: 'needs_review',
        statusLabel: 'Needs Review',
        matchedCode: match.code,
        matchReason: match.matchReason,
        source: live ? 'live' : 'snapshot',
        snapshotAt: stamp,
        stockMrp: evalRes.stockMrp || '',
        currentSp: evalRes.currentSp || '',
        offerSp: evalRes.requiredSp || '',
        ruleLabel: evalRes.ruleLabel || item?.offer || '',
        belowCost: evalRes.belowCost || { status: 'unavailable', label: '', lossMinCents: 0, lossMaxCents: 0, costSp: '' },
        detail: evalRes.reason || 'Needs manual review.'
      });
      continue;
    }

    const statusLabel = evalRes.status === 'matched' ? 'Price Matched / Running' : 'Need Update';
    counts[evalRes.status]++;
    results.push({
      item: { ...item, name: stockName },
      status: evalRes.status,
      statusLabel,
      matchedCode: match.code,
      matchReason: match.matchReason,
      source: evalRes.source,
      snapshotAt: stamp,
      stockMrp: evalRes.stockMrp,
      currentSp: evalRes.currentSp,
      offerSp: evalRes.requiredSp,
      requiredMinSp: evalRes.requiredMinSp,
      requiredMaxSp: evalRes.requiredMaxSp,
      recurring: !!evalRes.recurring,
      ruleLabel: evalRes.ruleLabel,
      ruleKind: evalRes.ruleKind,
      belowCost: evalRes.belowCost,
      detail: evalRes.detail
    });
  }

  return { results, counts, total: results.length, snapshotAt };
}

/**
 * OCR parser focused strictly on extracting product CODE + offer instruction/SP
 * per line while keeping row association. Ignores imported product descriptions &
 * MRP for rule evaluation; flags uncertain lines as needsReview (never guessed).
 */
export function parseOfferOcrText(rawText = '') {
  const lines = String(rawText || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const items = [];
  const dateMatch = rawText.match(/\b(\d{1,2})[\/\-.](\d{1,2})[\/\-.](20\d{2})\b/);
  let detectedDate = '';
  if (dateMatch) {
    const d = pad2(dateMatch[1]);
    const m = pad2(dateMatch[2]);
    const y = dateMatch[3];
    if (isValidIsoDate(`${y}-${m}-${d}`)) detectedDate = `${y}-${m}-${d}`;
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.length < 3) continue;
    // Skip pure header/banner lines
    if (/^(?:SR\.?\s*NO|ITEM\s+NAME|PRODUCT|MRP|OFFER|TOTAL|PAGE|DATE)\b/i.test(line) && !/\d{6,}/.test(line)) continue;

    // Extract code (preserve leading zeros)
    const codeMatch = line.match(/\b(\d{5,14})\b/);
    const rawCodeStr = codeMatch ? cleanProductCode(codeMatch[1]) : '';
    const code = rawCodeStr ? rawCodeStr : '';
    const withoutCode = codeMatch ? (line.slice(0, codeMatch.index) + ' ' + line.slice(codeMatch.index + codeMatch[0].length)) : line;

    // Extract offer rule FIRST (Buy X Get Y, X+Y, % OFF, ₹ OFF, SAVE/LESS, explicit ONLY SP)
    const ruleHit = withoutCode.match(/(\bBUY\s*(?:\d{1,3}|ONE|TWO|THREE|FOUR|FIVE)\s+GET\s*(?:\d{1,3}|ONE|TWO|THREE|FOUR|FIVE)(?:\s+FREE)?|\bB\s*\d{1,3}\s*G\s*\d{1,3}|\b\d{1,3}\s*\+\s*\d{1,3}(?:\s*FREE)?|\b(?:FLAT\s+)?\d+(?:\.\d{1,4})?\s*(?:%|PERCENT(?:AGE)?)\s*(?:OFF|DISC(?:OUNT)?)?(?:\s+ON\s+M\.?\s*R\.?\s*P\.?)?|\b(?:SAVE|LESS)\s+(?:₹|RS\.?\s*|INR\s*)?\d+(?:\.\d{1,2})?\s*(?:\/-)?|\b(?:FLAT\s+)?(?:₹|RS\.?\s*|INR\s*)?\d+(?:\.\d{1,2})?\s*(?:\/-)?\s*(?:RS\.?|RUPEES?|INR)?\s*(?:OFF|DISC(?:OUNT)?)(?:\s+ON\s+M\.?\s*R\.?\s*P\.?)?|\bONLY\s+(?:₹|RS\.?\s*|INR\s*)?\d+(?:\.\d{1,2})?\s*(?:\/-)?|\b(?:₹|RS\.?\s*|INR\s*)?\d+(?:\.\d{1,2})?\s*(?:\/-)?\s*(?:RS\.?|RUPEES?|INR)?\s*ONLY\b)/i);
    let offer = '';
    let mrp = '';
    let retail = '';

    if (ruleHit) {
      offer = ruleHit[1].trim().replace(/\s+/g, ' ');
    }

    const priceMatches = [...withoutCode.matchAll(/(?:₹|RS\.?\s*)?(\d+(?:\.\d{1,2})?)/gi)]
      .map(m => m[1])
      .filter(p => p.length <= 6 && !/^\d{8,}$/.test(p) && Number(p) > 0 && Number(p) < 100000);

    if (!ruleHit) {
      if (priceMatches.length >= 2) {
        const a = Number(priceMatches[priceMatches.length - 2]);
        const b = Number(priceMatches[priceMatches.length - 1]);
        mrp = String(Math.max(a, b));
        retail = String(Math.min(a, b));
        offer = retail ? `Offer ₹${retail}` : '';
      } else if (priceMatches.length === 1) {
        retail = priceMatches[0];
        offer = `Offer ₹${retail}`;
      }
    }

    const cleanedName = withoutCode
      .replace(/(?:BUY\s+\d{1,3}\s+GET\s+\d{1,3}(?:\s+FREE)?|B\s*\d{1,3}\s*G\s*\d{1,3})/gi, ' ')
      .replace(/(?:₹|RS\.?)\s*\d+(?:\.\d{1,2})?/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (!code && !offer && !retail) continue;

    // Check uncertain OCR: missing code, missing rule/SP, or invalid rule
    const parsedOffer = offer ? parseOfferInstruction(offer) : { ok: false };
    const hasValidOffer = (ruleHit && parsedOffer.ok) || !!retail;
    const needsReview = !code || !hasValidOffer || (ruleHit && !parsedOffer.ok);
    const reviewReason = !code
      ? 'No product CODE detected in OCR line.'
      : !hasValidOffer
        ? (ruleHit ? parsedOffer.reason : 'No clear offer instruction or SP detected.')
        : '';

    items.push({
      itemKey: makeItemKey({ code, name: cleanedName || code || `OCR_${i + 1}` }),
      code,
      name: cleanedName || code || `Item ${i + 1}`,
      category: 'OCR IMPORT',
      mrp,
      retail,
      offer,
      sheetName: 'OCR Capture',
      rowNumber: i + 1,
      needsReview,
      reviewReason
    });
  }

  return { items, detectedDate, lineCount: lines.length };
}

export function classifyCompactOfferGroup(task, campaign, todayIso = getLocalTodayIso()) {
  if (!task) return 'all';
  if (task.action === 'expiry') {
    if (task.status === 'completed') return 'running';
    if (!task.dueDate || task.dueDate <= todayIso) return 'to_close';
    return 'running';
  }
  if (task.status === 'completed') {
    if (campaign?.endDate && campaign.endDate < todayIso) return 'to_close';
    return 'running';
  }
  return 'to_start';
}

export function isLegacyBinaryXls(bytes) {
  if (!bytes || bytes.length < 8) return false;
  // OLE2 compound binary magic: D0 CF 11 E0 A1 B1 1A E1
  return bytes[0] === 0xD0 && bytes[1] === 0xCF && bytes[2] === 0x11 && bytes[3] === 0xE0;
}

export function parseHtmlTableRows(htmlText = '') {
  const rows = [];
  const trMatches = String(htmlText || '').match(/<tr[\s\S]*?<\/tr>/gi) || [];
  for (const tr of trMatches) {
    const cells = [];
    const tdMatches = tr.match(/<(?:td|th)[^>]*>([\s\S]*?)<\/(?:td|th)>/gi) || [];
    for (const td of tdMatches) {
      const stripped = td.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/\s+/g, ' ').trim();
      cells.push(stripped);
    }
    if (cells.some(c => c !== '')) rows.push(cells);
  }
  return rows;
}

/**
 * Pure price comparison wrapper returning ONLY two main buckets
 * (`notUpdated`, `updated`) plus a separate `warnings` list for unmatched,
 * ambiguous, or unclear-price rows (never classified as updated).
 */
export function compareOfferSets(offerItems = [], context = {}, { liveSnapshots = null } = {}) {
  const hasStock = !!(context?.master?.products && Object.keys(context.master.products).length);
  const cmp = compareOfferItems(offerItems, context, { liveSnapshots });
  const notUpdated = [];
  const updated = [];
  const warnings = [];
  let belowCostCount = 0;
  for (const r of cmp.results) {
    if (r.belowCost?.status === 'definite' || r.belowCost?.status === 'rounding_borderline') {
      belowCostCount++;
    }
    if (r.status === 'matched') updated.push(r);
    else if (r.status === 'need_update') notUpdated.push(r);
    else warnings.push(r);
  }
  return {
    notUpdated,
    updated,
    warnings,
    belowCostCount,
    hasStock,
    stockTimestamp: cmp.snapshotAt || '',
    total: cmp.total
  };
}

/**
 * Builds separate, independent offer groups (never mixing unrelated offers together):
 *   1. CORE FOCUS (auto-reused from existing imports)
 *   2. NON-CORE FOCUS (auto-reused from existing imports)
 *   3. Active unsaved Compare Only import (if loaded)
 *   4. Each saved offer campaign by name
 */
export function buildOfferGroups(campaigns = [], context = {}, { draftGroup = null, liveSnapshots = null, focusSnapshots = null, focusTransitions = null } = {}) {
  const groups = [];
  const focus = extractFocusItemsFromContext(context);

  const snapshotToOfferItems = (snap, fallbackLabel) => {
    if (!snap || !Array.isArray(snap.items) || !snap.items.length) return [];
    const out = snap.items.map(it => ({
      itemKey: makeItemKey({ code: it.code, name: it.name || it.code }),
      code: it.code,
      name: it.name || it.code,
      category: fallbackLabel,
      mrp: it.mrp || '',
      retail: it.sp || '',
      offer: it.offer || '',
      sheetName: snap.sheetName || fallbackLabel
    }));
    // Surface conflicting/missing-SP FOCUS rows under Review (never silently drop them!)
    for (const iss of Array.isArray(snap.issues) ? snap.issues : []) {
      out.push({
        itemKey: `REV:${iss.code || iss.rowNumber}`,
        code: iss.code || '',
        name: iss.name || iss.code || `Row ${iss.rowNumber}`,
        category: fallbackLabel,
        mrp: '',
        retail: iss.sp || '',
        offer: '',
        needsReview: true,
        reviewReason: iss.reason || 'Check FOCUS row',
        sheetName: snap.sheetName || fallbackLabel
      });
    }
    return out;
  };

  const pushGroup = (meta, items) => {
    const cmp = compareOfferSets(items, context, { liveSnapshots });
    groups.push({
      id: meta.id,
      name: meta.name,
      kind: meta.kind,
      section: meta.section || 'other',
      isAutoFocus: !!meta.isAutoFocus,
      focusKind: meta.focusKind || '',
      isDraft: !!meta.isDraft,
      deletable: !meta.isAutoFocus && !meta.isDraft && !!meta.campaignId,
      campaignId: meta.campaignId || '',
      sourceFile: meta.sourceFile || '',
      periodLabel: meta.periodLabel || '',
      importedAt: meta.importedAt || '',
      transition: meta.transition || null,
      startDate: meta.startDate || '',
      endDate: meta.endDate || '',
      reminderEnabled: !!meta.reminderEnabled,
      reminderDate: meta.reminderDate || '',
      reminderTime: meta.reminderTime || '',
      total: cmp.total,
      updatedCount: cmp.updated.length,
      notUpdatedCount: cmp.notUpdated.length,
      reviewCount: cmp.warnings.length,
      belowCostCount: cmp.belowCostCount,
      updated: cmp.updated,
      notUpdated: cmp.notUpdated,
      warnings: cmp.warnings,
      hasStock: cmp.hasStock,
      stockTimestamp: cmp.stockTimestamp
    });
  };

  const bareFocusToReviewItems = (list = [], fallbackLabel) => list.map(it => ({
    itemKey: it.itemKey || makeItemKey({ code: it.code, name: it.name || it.code }),
    code: it.code,
    name: it.name || it.code,
    category: fallbackLabel,
    mrp: '',
    retail: '',
    offer: '',
    needsReview: true,
    reviewReason: 'Offer SP / rule missing — re-import FOCUS workbook.',
    sheetName: fallbackLabel
  }));

  const snapHasOfferData = snap => !!(
    snap && Array.isArray(snap.items) && snap.items.length && (
      snap.hasOfferSp ||
      snap.hasOfferRule ||
      snap.hasOfferData ||
      snap.items.some(it => String(it?.sp || '').trim() !== '' || String(it?.offer || '').trim() !== '')
    )
  );

  // Automatic FOCUS groups: strictly one for CORE FOCUS and one for NON-CORE FOCUS.
  // Prefer captured FOCUS snapshot items (carrying actual offer RETAIL SP or OFFER rule).
  // NEVER substitute current Stock Report SP for missing expected offer SP!
  const coreSnap = focusSnapshots?.core?.items?.length ? focusSnapshots.core : null;
  const coreItems = snapHasOfferData(coreSnap)
    ? snapshotToOfferItems(coreSnap, 'CORE FOCUS')
    : (coreSnap
      ? bareFocusToReviewItems(coreSnap.items, 'CORE FOCUS')
      : bareFocusToReviewItems(focus.core, 'CORE FOCUS'));
  if (coreItems.length || (coreSnap?.issues?.length > 0)) {
    const allCoreItems = coreItems.length ? coreItems : snapshotToOfferItems(coreSnap, 'CORE FOCUS');
    pushGroup({
      id: 'focus_core',
      name: 'CORE FOCUS',
      kind: 'core_focus',
      section: 'focus',
      isAutoFocus: true,
      focusKind: 'CORE',
      sourceFile: coreSnap?.fileName || context?.monthlyFile || '',
      periodLabel: coreSnap?.periodLabel || '',
      importedAt: coreSnap?.importedAt || (context?.monthlyAt ? new Date(context.monthlyAt).toISOString() : ''),
      transition: focusTransitions?.core || null
    }, allCoreItems);
  }

  const ncSnap = focusSnapshots?.noncore?.items?.length ? focusSnapshots.noncore : null;
  const ncItems = snapHasOfferData(ncSnap)
    ? snapshotToOfferItems(ncSnap, 'NON-CORE FOCUS')
    : (ncSnap
      ? bareFocusToReviewItems(ncSnap.items, 'NON-CORE FOCUS')
      : bareFocusToReviewItems(focus.noncore, 'NON-CORE FOCUS'));
  if (ncItems.length || (ncSnap?.issues?.length > 0)) {
    const allNcItems = ncItems.length ? ncItems : snapshotToOfferItems(ncSnap, 'NON-CORE FOCUS');
    pushGroup({
      id: 'focus_noncore',
      name: 'NON-CORE FOCUS',
      kind: 'noncore_focus',
      section: 'focus',
      isAutoFocus: true,
      focusKind: 'NONCORE',
      sourceFile: ncSnap?.fileName || context?.nonCoreFocusFile || '',
      periodLabel: ncSnap?.periodLabel || '',
      importedAt: ncSnap?.importedAt || (context?.nonCoreFocusAt ? new Date(context.nonCoreFocusAt).toISOString() : ''),
      transition: focusTransitions?.noncore || null
    }, allNcItems);
  }

  if (draftGroup && Array.isArray(draftGroup.items) && draftGroup.items.length) {
    pushGroup({
      id: 'draft_compare',
      name: draftGroup.name || draftGroup.sourceFile || 'Imported Offer',
      kind: 'draft',
      section: 'other',
      isDraft: true,
      sourceFile: draftGroup.sourceFile || ''
    }, draftGroup.items);
  }

  const ordered = [...(Array.isArray(campaigns) ? campaigns : [])].sort((a, b) =>
    String(b?.updatedAt || b?.importedAt || '').localeCompare(String(a?.updatedAt || a?.importedAt || ''))
  );
  for (const camp of ordered) {
    if (!camp || !camp.id) continue;
    pushGroup({
      id: `camp:${camp.id}`,
      name: camp.name || 'Saved Offer',
      kind: camp.type || 'saved',
      section: 'other',
      campaignId: camp.id,
      sourceFile: camp.sourceFile || '',
      importedAt: camp.updatedAt || camp.importedAt || '',
      startDate: camp.startDate || '',
      endDate: camp.endDate || '',
      reminderEnabled: !!camp.reminderEnabled,
      reminderDate: camp.reminderDate || '',
      reminderTime: camp.reminderTime || ''
    }, Array.isArray(camp.items) ? camp.items : []);
  }

  return groups;
}

/**
 * Legacy helper kept for backward-compatible callers/tests.
 */
export function collectOfferItemsForComparison(campaigns = [], context = {}) {
  const seen = new Set();
  const combined = [];
  const ordered = [...(Array.isArray(campaigns) ? campaigns : [])].sort((a, b) =>
    String(b?.updatedAt || b?.importedAt || '').localeCompare(String(a?.updatedAt || a?.importedAt || ''))
  );
  for (const camp of ordered) {
    for (const it of Array.isArray(camp?.items) ? camp.items : []) {
      const key = it?.itemKey || makeItemKey(it);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      combined.push({ ...it, itemKey: key, sourceLabel: camp?.name || 'Saved Offer' });
    }
  }
  const focus = extractFocusItemsFromContext(context);
  for (const it of [...focus.core, ...focus.noncore]) {
    const spCents = parseMoneyCents(it?.retail);
    if (spCents === null || spCents <= 0) continue;
    const key = it.itemKey || makeItemKey(it);
    if (seen.has(key)) continue;
    seen.add(key);
    combined.push({ ...it, itemKey: key, sourceLabel: it.sheetName || 'FOCUS' });
  }
  return combined;
}


