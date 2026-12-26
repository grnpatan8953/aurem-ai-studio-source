/* ============================================================================
 * AUREM Phase 1 — Offer Date Manager Pure Logic & Data Engine
 * ----------------------------------------------------------------------------
 * Zero-DOM ES module for local date math, flexible Excel/CSV offer parsing,
 * multi-sheet combined-duplicate detection, campaign revisioning, task due
 * tracking (expiry action = endDate + 1 day), Today's Summary aggregation,
 * and backup merge compatibility.
 * ============================================================================ */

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

export function validateCampaignDates(startDate, endDate) {
  const s = String(startDate || '').trim();
  const e = String(endDate || '').trim();
  if (!s || !e) {
    return { ok: false, error: 'Please select and confirm both Start Date and End Date.' };
  }
  if (!isValidIsoDate(s)) {
    return { ok: false, error: 'Start Date is invalid. Use YYYY-MM-DD.' };
  }
  if (!isValidIsoDate(e)) {
    return { ok: false, error: 'End Date is invalid. Use YYYY-MM-DD.' };
  }
  if (e < s) {
    return { ok: false, error: 'End Date cannot be earlier than Start Date.' };
  }
  return {
    ok: true,
    startDate: s,
    endDate: e,
    expiryActionDate: addDaysIso(e, 1),
    inclusiveDays: diffDaysIso(s, e) + 1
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

export function deduplicateImportedItems(items = []) {
  const seen = new Map();
  const unique = [];
  let duplicateCount = 0;
  for (const it of items) {
    const key = it.itemKey || makeItemKey(it);
    if (seen.has(key)) {
      duplicateCount++;
      // Backfill empty fields on the kept item if the duplicate row provides them
      const kept = seen.get(key);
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
  sourceFile = '',
  sheets = [],
  items = [],
  nowIso = new Date().toISOString()
}) {
  const dateCheck = validateCampaignDates(startDate, endDate);
  if (!dateCheck.ok) throw Error(dateCheck.error);

  const trimmedName = String(name || '').trim();
  if (!trimmedName) throw Error('Please enter a campaign name.');

  const deduped = deduplicateImportedItems(items);
  if (!deduped.items.length) throw Error('No offer products were found to save.');

  const isUpdate = mode === 'update' && existingCampaign && existingCampaign.id;
  const finalId = isUpdate ? existingCampaign.id : (campaignId || generateOfferId('camp'));
  const expiryDueDate = addDaysIso(dateCheck.endDate, 1);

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
  for (const item of campaignItems) {
    for (const action of ['start', 'expiry']) {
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
