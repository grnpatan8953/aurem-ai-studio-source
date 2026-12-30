/* ============================================================================
 * AUREM Phase 2 — VKF9 Manager Pure Logic & Audit Record Engine
 * ----------------------------------------------------------------------------
 * Append-only manual price-change audit record book.
 * Records price-change decisions BEFORE manual entry in R-SOFT VKF9.
 * Does NOT perform price changes or fetch live prices from R-SOFT.
 *
 * MANDATORY FIELDS ONLY:
 *   1. New SP (valid numeric selling price > 0)
 *   2. Reason (non-empty, non-whitespace-only)
 * Every other field is strictly optional.
 * ============================================================================ */

import { resolveCode, productMatches } from './core.js';

export const VKF9_STORAGE_KEY = 'auremVkf9RecordsV1';

export const VKF9_REASONS = [
  'Supplier Price Correction',
  'Competitor Price Matching',
  'Margin Adjustment',
  'Promotional Price',
  'Clearance',
  'Superior Instruction',
  'Correction of Mistake',
  'Other'
];

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function pad2(n) {
  return String(n).padStart(2, '0');
}

export function getLocalDateIso(value = new Date()) {
  const dt = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(dt.getTime())) return '';
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
}

export function formatDisplayDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || '').trim());
  if (!m) return String(iso || '—');
  return `${m[3]}-${m[2]}-${m[1]}`;
}

export function formatVkf9DateTime(iso) {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return String(iso);
  const d = getLocalDateIso(dt);
  const hh = pad2(dt.getHours());
  const mm = pad2(dt.getMinutes());
  return `${formatDisplayDate(d)} ${hh}:${mm}`;
}

/**
 * Preserves barcodes and product codes as exact strings including leading zeros.
 * Strips only leading apostrophe and trailing ".0" spreadsheet artifacts.
 */
export function cleanLeadingZeroCode(raw) {
  let s = String(raw ?? '').replace(/^\uFEFF/, '').trim();
  if (!s) return '';
  s = s.replace(/^'+/, '').trim();
  if (/^\d+(?:\.0+)$/.test(s)) {
    s = s.replace(/\.0+$/, '');
  }
  return s;
}

function normalizePriceNumberString(raw) {
  if (raw === null || raw === undefined) return '';
  const cleaned = String(raw).trim().replace(/^[₹Rs\.\s]+/i, '').replace(/,/g, '');
  if (!cleaned) return '';
  if (!/^\d+(?:\.\d+)?$/.test(cleaned)) return '';
  const num = Number(cleaned);
  if (!Number.isFinite(num)) return '';
  return Number.isInteger(num) ? String(num) : String(Math.round(num * 100) / 100);
}

/**
 * Validates mandatory New SP: must be a valid finite number strictly > 0.
 */
export function parsePositiveSellingPrice(raw) {
  const cleaned = String(raw ?? '').trim().replace(/^[₹Rs\.\s]+/i, '').replace(/,/g, '');
  if (!cleaned) {
    return { ok: false, value: null, formatted: '', error: 'New SP is required.' };
  }
  if (!/^\d+(?:\.\d{1,2})?$/.test(cleaned)) {
    return { ok: false, value: null, formatted: '', error: 'Enter a valid numeric New SP (up to 2 decimal places).' };
  }
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num <= 0) {
    return { ok: false, value: null, formatted: '', error: 'New SP must be greater than 0.' };
  }
  const rounded = Math.round(num * 100) / 100;
  const formatted = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/\.?0+$/, '');
  return { ok: true, value: rounded, formatted, error: '' };
}

/**
 * Formats an optional Previous SP snapshot strictly from stored value.
 * Returns empty string if unavailable (never invents a price).
 */
export function extractPreviousSpSnapshot(product) {
  if (!product || typeof product !== 'object') return '';
  return normalizePriceNumberString(product.retail);
}

export function formatSpDisplay(value) {
  const s = normalizePriceNumberString(value);
  if (!s) return 'Not available';
  const n = Number(s);
  return Number.isInteger(n) ? `₹${n}` : `₹${n.toFixed(2)}`;
}

/**
 * Resolves the mandatory Reason from selector + optional custom reason text.
 * If "Other" is selected, the custom reason itself satisfies the mandatory Reason.
 */
export function resolveVkf9Reason(selectedReason = '', customReason = '') {
  const sel = String(selectedReason ?? '').trim();
  const custom = String(customReason ?? '').trim();

  if (sel === 'Other') {
    if (!custom) {
      return { ok: false, reason: '', error: 'Please enter a custom reason for "Other".' };
    }
    return { ok: true, reason: custom, selectedReason: 'Other', error: '' };
  }

  if (sel) {
    return { ok: true, reason: sel, selectedReason: sel, error: '' };
  }

  if (custom) {
    return { ok: true, reason: custom, selectedReason: 'Other', error: '' };
  }

  return { ok: false, reason: '', error: 'Reason is required.' };
}

/**
 * Looks up a product in AUREM's imported REG-STAT / Stock Report master.
 * Preserves leading zeros and retrieves Previous SP strictly from
 * `master.products[code].retail`.
 */
export function lookupVkf9Product(rawBarcodeOrCode, master, overrides = {}) {
  const rawClean = cleanLeadingZeroCode(rawBarcodeOrCode);
  if (!rawClean || !master || !master.products) {
    return { status: 'NOT_FOUND', barcode: rawClean, code: '', productName: '', previousSp: '' };
  }

  // Direct exact code lookup preserving leading zeros
  if (master.products[rawClean]) {
    const p = master.products[rawClean];
    return {
      status: 'MATCH',
      barcode: cleanLeadingZeroCode(p.barcode || rawClean),
      code: rawClean,
      productName: String(p.name || '').trim(),
      previousSp: extractPreviousSpSnapshot(p)
    };
  }

  const res = resolveCode(rawClean, master, overrides);
  if (res.status === 'MATCH' && res.product) {
    const p = res.product;
    return {
      status: 'MATCH',
      barcode: rawClean,
      code: cleanLeadingZeroCode(res.code),
      productName: String(p.name || '').trim(),
      previousSp: extractPreviousSpSnapshot(p)
    };
  }

  if (res.status === 'AMBIGUOUS') {
    const candidates = (res.candidates || [])
      .filter(c => master.products[c])
      .map(c => {
        const p = master.products[c];
        return {
          code: cleanLeadingZeroCode(c),
          barcode: cleanLeadingZeroCode(p.barcode || rawClean),
          productName: String(p.name || '').trim(),
          previousSp: extractPreviousSpSnapshot(p)
        };
      });
    return { status: 'AMBIGUOUS', barcode: rawClean, candidates };
  }

  return { status: 'UNKNOWN', barcode: rawClean, code: '', productName: '', previousSp: '' };
}

/**
 * Optional product search across AUREM's existing REG-STAT master.
 */
export function searchVkf9Products(query, master, limit = 15) {
  const q = String(query ?? '').trim();
  if (!q || !master || !master.products) return [];
  const out = [];
  for (const [code, product] of Object.entries(master.products)) {
    if (!product) continue;
    if (productMatches(master, code, q)) {
      out.push({
        code: cleanLeadingZeroCode(code),
        barcode: cleanLeadingZeroCode(product.barcode || ''),
        productName: String(product.name || '').trim(),
        previousSp: extractPreviousSpSnapshot(product)
      });
      if (out.length >= limit) break;
    }
  }
  return out;
}

export function generateVkf9RecordId(nowMs = Date.now()) {
  const rand = Math.random().toString(36).slice(2, 8);
  return `vkf9_${nowMs}_${rand}`;
}

/**
 * Creates an immutable-style append-only VKF9 audit record.
 * ONLY `newSp` and `reason` are mandatory. All other fields are optional.
 */
export function createVkf9Record({
  id = '',
  createdAt = new Date().toISOString(),
  productName = '',
  barcode = '',
  bansalCode = '',
  previousSp = '',
  newSp = '',
  selectedReason = '',
  customReason = '',
  reason = '',
  notes = '',
  operator = '',
  stockSnapshotAt = '',
  stockFile = '',
  periodStart = '',
  periodEnd = '',
  reminderEnabled = false,
  reminderDate = '',
  reminderTime = '21:00',
  reminderId = '',
  initialDoneAt = '',
  closingDoneAt = ''
} = {}) {
  const spCheck = parsePositiveSellingPrice(newSp);
  if (!spCheck.ok) {
    return { ok: false, error: spCheck.error, record: null };
  }

  const effectiveSelected = reason && !selectedReason && !customReason ? reason : selectedReason;
  const reasonCheck = resolveVkf9Reason(effectiveSelected, customReason);
  if (!reasonCheck.ok) {
    return { ok: false, error: reasonCheck.error, record: null };
  }

  const prevFormatted = normalizePriceNumberString(previousSp);
  const createdIso = createdAt ? String(createdAt) : new Date().toISOString();
  const createdDate = getLocalDateIso(createdIso);
  const finalId = String(id || generateVkf9RecordId());
  const remOn = !!reminderEnabled;
  const remDate = remOn ? String(reminderDate || '').trim() : '';
  const remTime = remOn ? String(reminderTime || '21:00').trim() : '';

  const record = Object.freeze({
    id: finalId,
    createdAt: createdIso,
    createdDate,
    productName: String(productName ?? '').trim(),
    barcode: cleanLeadingZeroCode(barcode),
    bansalCode: cleanLeadingZeroCode(bansalCode),
    previousSp: prevFormatted,
    newSp: spCheck.formatted,
    reason: reasonCheck.reason,
    reasonCategory: VKF9_REASONS.includes(reasonCheck.selectedReason) ? reasonCheck.selectedReason : 'Other',
    notes: String(notes ?? '').trim(),
    operator: String(operator ?? '').trim(),
    stockSnapshotAt: stockSnapshotAt ? String(stockSnapshotAt) : '',
    stockFile: String(stockFile ?? '').trim(),
    periodStart: String(periodStart ?? '').trim(),
    periodEnd: String(periodEnd ?? '').trim(),
    reminderEnabled: remOn,
    reminderDate: remDate,
    reminderTime: remTime,
    reminderId: remOn ? String(reminderId || `vkf9:${finalId}`) : '',
    initialDoneAt: String(initialDoneAt ?? '').trim(),
    closingDoneAt: String(closingDoneAt ?? '').trim()
  });

  return { ok: true, error: '', record };
}

export function updateVkf9RecordCompletion(records = [], id, kind = 'initial', nowIso = new Date().toISOString()) {
  const field = kind === 'closing' ? 'closingDoneAt' : 'initialDoneAt';
  return (Array.isArray(records) ? records : []).map(rec => {
    if (!rec || rec.id !== id) return rec;
    const nextVal = rec[field] ? '' : nowIso;
    return Object.freeze({ ...rec, [field]: nextVal });
  });
}

export function updateVkf9RecordReminder(records = [], id, patch = {}) {
  return (Array.isArray(records) ? records : []).map(rec => {
    if (!rec || rec.id !== id) return rec;
    const remOn = !!patch.reminderEnabled;
    return Object.freeze({
      ...rec,
      reminderEnabled: remOn,
      reminderDate: remOn ? String(patch.reminderDate ?? rec.reminderDate ?? '').trim() : '',
      reminderTime: remOn ? String(patch.reminderTime ?? rec.reminderTime ?? '21:00').trim() : '',
      reminderId: remOn ? String(patch.reminderId || rec.reminderId || `vkf9:${rec.id}`) : ''
    });
  });
}

/**
 * Append-only soft deletion: preserves the original record fields intact for
 * audit integrity, sets deleted/deletedAt, and appends a SOFT_DELETE event.
 */
export function softDeleteVkf9Record(records = [], id, deletedAtIso = new Date().toISOString()) {
  const ts = deletedAtIso ? String(deletedAtIso) : new Date().toISOString();
  return (Array.isArray(records) ? records : []).map(rec => {
    if (!rec || rec.id !== id) return rec;
    if (rec.deleted) return rec;
    const prevEvents = Array.isArray(rec.auditEvents) ? rec.auditEvents : [];
    const auditEvents = [...prevEvents, Object.freeze({ type: 'SOFT_DELETE', at: ts })];
    return Object.freeze({
      ...rec,
      deleted: true,
      deletedAt: ts,
      auditEvents: Object.freeze(auditEvents)
    });
  });
}

export function countActiveVkf9Records(records = []) {
  return (Array.isArray(records) ? records : []).filter(rec => rec && rec.id && !rec.deleted).length;
}

/**
 * Append-only insertion: returns a NEW array with the record prepended
 * (reverse chronological order). Existing records are never mutated or removed.
 */
export function appendVkf9Record(existingRecords = [], newRecord) {
  if (!newRecord || !newRecord.id) return Array.isArray(existingRecords) ? [...existingRecords] : [];
  const base = Array.isArray(existingRecords) ? existingRecords : [];
  if (base.some(r => r && r.id === newRecord.id)) {
    return [...base];
  }
  return [newRecord, ...base];
}

export function getRecordDisplayTitle(record) {
  if (record?.productName) return record.productName;
  if (record?.barcode) return `Barcode: ${record.barcode}`;
  if (record?.bansalCode) return `Code: ${record.bansalCode}`;
  return 'Unidentified Product';
}

/**
 * Filters append-only VKF9 history by Product Name, Barcode, Bansal CODE,
 * Reason, and local Date (YYYY-MM-DD), returning newest first.
 */
export function filterVkf9Records(records = [], { search = '', reason = 'all', dateIso = '' } = {}) {
  const q = String(search ?? '').trim().toLowerCase();
  const rFilter = String(reason ?? 'all').trim();
  const dFilter = String(dateIso ?? '').trim();

  return (Array.isArray(records) ? records : [])
    .filter(rec => rec && rec.id && !rec.deleted)
    .filter(rec => {
      if (rFilter && rFilter !== 'all') {
        const matchesCat = rec.reasonCategory === rFilter;
        const matchesExact = String(rec.reason || '').toLowerCase() === rFilter.toLowerCase();
        if (!matchesCat && !matchesExact) return false;
      }
      if (dFilter) {
        const recDate = rec.createdDate || getLocalDateIso(rec.createdAt);
        if (recDate !== dFilter) return false;
      }
      if (q) {
        const hay = [
          rec.productName,
          rec.barcode,
          rec.bansalCode,
          rec.reason,
          rec.notes,
          rec.operator
        ].filter(Boolean).join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    })
    .slice()
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

/**
 * Backup & Restore append-only merge:
 * - Preserves every existing historical record unchanged (by ID).
 * - Appends any non-duplicate incoming records.
 * - Sorts reverse chronologically by createdAt.
 */
export function mergeVkf9Records(existingList = [], incomingList = []) {
  const byId = new Map();
  for (const rec of Array.isArray(existingList) ? existingList : []) {
    if (rec && rec.id) byId.set(String(rec.id), rec);
  }
  for (const inc of Array.isArray(incomingList) ? incomingList : []) {
    if (!inc || !inc.id) continue;
    const key = String(inc.id);
    // Append-only audit rule: never overwrite original price/reason fields,
    // and never resurrect a soft-deleted record during backup merge.
    if (!byId.has(key)) {
      byId.set(key, inc);
    } else {
      const existing = byId.get(key);
      if (!existing.deleted && inc.deleted) {
        const prevEvents = Array.isArray(existing.auditEvents) ? existing.auditEvents : [];
        const incEvents = Array.isArray(inc.auditEvents) ? inc.auditEvents : [];
        const mergedEvents = [...prevEvents];
        for (const ev of incEvents) {
          if (ev && !mergedEvents.some(e => e.type === ev.type && e.at === ev.at)) {
            mergedEvents.push(ev);
          }
        }
        byId.set(key, Object.freeze({
          ...existing,
          deleted: true,
          deletedAt: String(inc.deletedAt || new Date().toISOString()),
          auditEvents: Object.freeze(mergedEvents)
        }));
      }
    }
  }
  return Array.from(byId.values()).sort((a, b) =>
    String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
  );
}
