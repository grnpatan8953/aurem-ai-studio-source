/* ============================================================================
 * AUREM — FOCUS Transition Engine (CODE + Offer SP only)
 * ----------------------------------------------------------------------------
 * Compares previous FOCUS offer SP vs incoming FOCUS offer SP strictly by
 * canonical Bansal CODE and exact integer-paise selling price.
 * NEVER compares product names, MRP, cost, descriptions, UOM, category,
 * artwork, board type, paper colour, or Stock Report SP.
 * ============================================================================ */

import { normalizeBansal, parseMoneyCents, money } from './core.js';
import { parseOfferInstruction, calculateExpectedPriceRange } from './offer_manager_helpers.js';

export const FOCUS_STORAGE_KEYS = {
  snapshots: 'auremFocusSnapshotsV1',
  transitions: 'auremFocusTransitionsV1'
};

const CODE_HEADERS = new Set([
  'CODE', 'ITEM CODE', 'ITEMCODE', 'BANSAL CODE', 'BANSAL ITEM CODE',
  'PRODUCT CODE', 'ART NO', 'ARTICLE CODE'
]);
const NAME_HEADERS = new Set([
  'ITEM NAME', 'ITEMNAME', 'PRODUCT NAME', 'PRODUCT DESCRIPTION',
  'ITEM DESCRIPTION', 'DESCRIPTION', 'PARTICULARS', 'NAME'
]);
// Exact RETAIL / SP wins strictly over NOW RETAIL (per approved NON-CORE rule).
const PRIMARY_SP_HEADERS = [
  'RETAIL', 'SP', 'S P', 'SELLING PRICE', 'RETAIL PRICE',
  'SELLING RATE', 'SALE PRICE', 'SALE RATE', 'OFFER PRICE'
];
const FALLBACK_SP_HEADERS = ['NEW SP', 'NEW RETAIL'];
const MRP_HEADERS = new Set(['MRP', 'M R P', 'MAX RETAIL PRICE', 'MAXIMUM RETAIL PRICE']);
const OFFER_HEADERS = new Set([
  'OFFER', 'SCHEME', 'OFFER DETAIL', 'OFFER DETAILS', 'OFFER RULE',
  'DISCOUNT', 'DISC', 'PROMO', 'PROMOTION', 'REMARKS', 'REMARK'
]);

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];
const MONTH_TOKEN_MAP = {
  JAN: 0, JANUARY: 0,
  FEB: 1, FEBRUARY: 1,
  MAR: 2, MARCH: 2,
  APR: 3, APRIL: 3,
  MAY: 4,
  JUN: 5, JUNE: 5,
  JUL: 6, JULY: 6,
  AUG: 7, AUGUST: 7,
  SEP: 8, SEPT: 8, SEPTEMBER: 8,
  OCT: 9, OCTOBER: 9,
  NOV: 10, NOVEMBER: 10,
  DEC: 11, DECEMBER: 11
};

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

function cleanFocusCode(raw) {
  let s = String(raw ?? '').replace(/^\uFEFF/, '').trim().replace(/^'+/, '').trim();
  if (!s) return '';
  if (/^\d+(?:\.0+)$/.test(s)) s = s.replace(/\.0+$/, '');
  s = s.replace(/\s+/g, '');
  if (!/^\d+$/.test(s)) return '';
  return s.length <= 9 ? normalizeBansal(s) : s;
}

function parseExactSpCents(raw) {
  const s = String(raw ?? '').trim().replace(/^[₹]|^(?:RS\.?|INR)\s*/gi, '').replace(/\/-$/g, '').replace(/,/g, '').trim();
  if (!s || s === '-' || s === '—' || /^N\/?A$/i.test(s)) return null;
  const cents = parseMoneyCents(s);
  if (cents === null || cents <= 0) return null;
  return cents;
}

export function inferFocusPeriodLabel(fileName = '', importedAt = '') {
  const s = String(fileName || '').toUpperCase().replace(/[_\-\/]+/g, ' ');
  const m1 = s.match(/\b(JAN(?:UARY)?|FEB(?:RUARY)?|MAR(?:CH)?|APR(?:IL)?|MAY|JUN(?:E)?|JUL(?:Y)?|AUG(?:UST)?|SEP(?:T|TEMBER)?|OCT(?:OBER)?|NOV(?:EMBER)?|DEC(?:EMBER)?)\s*(20\d{2})\b/);
  if (m1) {
    const mo = MONTH_TOKEN_MAP[m1[1]];
    if (mo !== undefined) return `${MONTH_NAMES[mo]} ${m1[2]}`;
  }
  if (importedAt) {
    const dt = new Date(importedAt);
    if (!Number.isNaN(dt.getTime())) {
      const dd = String(dt.getDate()).padStart(2, '0');
      const mm = String(dt.getMonth() + 1).padStart(2, '0');
      const yyyy = dt.getFullYear();
      const hh = String(dt.getHours()).padStart(2, '0');
      const mi = String(dt.getMinutes()).padStart(2, '0');
      return `${dd}-${mm}-${yyyy} ${hh}:${mi}`;
    }
  }
  return String(fileName || '').trim() || 'Active FOCUS';
}

function detectFocusHeader(rows = [], maxScan = 30) {
  const limit = Math.min(Array.isArray(rows) ? rows.length : 0, maxScan);
  let best = null;
  for (let r = 0; r < limit; r++) {
    const row = Array.isArray(rows[r]) ? rows[r] : [];
    const norm = row.map(normHdr);
    const codeIdx = norm.findIndex(h => CODE_HEADERS.has(h));
    if (codeIdx < 0) continue;

    let spIdx = -1;
    let spColumnName = '';
    for (const candidate of PRIMARY_SP_HEADERS) {
      const idx = norm.indexOf(candidate);
      if (idx >= 0) {
        spIdx = idx;
        spColumnName = cleanText(row[idx]);
        break;
      }
    }
    if (spIdx < 0) {
      for (const candidate of FALLBACK_SP_HEADERS) {
        const idx = norm.indexOf(candidate);
        if (idx >= 0) {
          spIdx = idx;
          spColumnName = cleanText(row[idx]);
          break;
        }
      }
    }

    const nameIdx = norm.findIndex(h => NAME_HEADERS.has(h));
    const mrpIdx = norm.findIndex(h => MRP_HEADERS.has(h));
    const offerIdx = norm.findIndex(h => OFFER_HEADERS.has(h));
    const offerColumnName = offerIdx >= 0 ? cleanText(row[offerIdx]) : '';

    let score = 10;
    if (spIdx >= 0) score += 20;
    if (offerIdx >= 0) score += 16;
    if (nameIdx >= 0) score += 5;
    if (mrpIdx >= 0) score += 3;
    if (!best || score > best.score) {
      best = {
        score,
        headerRowIndex: r,
        codeIdx,
        nameIdx,
        spIdx,
        spColumnName,
        mrpIdx,
        offerIdx,
        offerColumnName
      };
    }
  }
  return best;
}

/**
 * Extracts normalized FOCUS entries preserving exact CODE (leading zeros)
 * and offer SP (exact integer paise from RETAIL column — NOT NOW RETAIL).
 */
export function extractFocusOfferEntries(rows = [], {
  sheetName = '',
  fileName = '',
  nowIso = new Date().toISOString(),
  sourceType = 'NONCORE'
} = {}) {
  const det = detectFocusHeader(rows);
  if (!det) {
    return {
      sourceType,
      fileName: String(fileName || ''),
      sheetName: String(sheetName || ''),
      periodLabel: inferFocusPeriodLabel(fileName, nowIso),
      importedAt: nowIso,
      hasOfferSp: false,
      hasOfferRule: false,
      hasOfferData: false,
      spColumnName: '',
      offerColumnName: '',
      items: [],
      issues: [],
      duplicateCount: 0,
      productCount: 0
    };
  }

  const byCode = new Map();
  const conflictingCodes = new Set();
  const issues = [];
  let duplicateCount = 0;

  for (let r = det.headerRowIndex + 1; r < rows.length; r++) {
    const row = Array.isArray(rows[r]) ? rows[r] : [];
    if (row.every(c => cleanText(c) === '')) continue;

    const rawCode = row[det.codeIdx];
    const code = cleanFocusCode(rawCode);
    const name = det.nameIdx >= 0 ? cleanText(row[det.nameIdx]) : '';
    const mrpCents = det.mrpIdx >= 0 ? parseExactSpCents(row[det.mrpIdx]) : null;
    const mrp = mrpCents !== null ? money(mrpCents) : '';
    const offer = det.offerIdx >= 0 ? cleanText(row[det.offerIdx]) : '';
    const rawSp = det.spIdx >= 0 ? row[det.spIdx] : '';
    const spCents = det.spIdx >= 0 ? parseExactSpCents(rawSp) : null;

    if (!code) {
      // Skip obvious footer totals or blank code note rows unless they look like product rows with a name/price
      if (name && !/^(GRAND\s+)?TOTAL\b/i.test(name) && spCents !== null) {
        issues.push({
          rowNumber: r + 1,
          code: '',
          name,
          sp: money(spCents),
          reason: 'Missing or invalid product CODE.'
        });
      }
      continue;
    }

    if (det.spIdx >= 0 && spCents === null && !offer) {
      issues.push({
        rowNumber: r + 1,
        code,
        name: name || code,
        sp: cleanText(rawSp),
        reason: cleanText(rawSp) ? `Invalid offer SP "${cleanText(rawSp)}".` : 'Missing offer SP.'
      });
      continue;
    }

    if (det.spIdx < 0 && det.offerIdx >= 0 && !offer) {
      issues.push({
        rowNumber: r + 1,
        code,
        name: name || code,
        sp: '',
        reason: 'Missing offer instruction.'
      });
      continue;
    }

    const entry = {
      code,
      name: name || code,
      sp: spCents !== null ? money(spCents) : '',
      spCents,
      mrp,
      offer,
      sheetName: String(sheetName || ''),
      rowNumber: r + 1
    };

    if (byCode.has(code)) {
      const existing = byCode.get(code);
      const sameSp = existing.spCents === entry.spCents;
      const normOff = s => String(s || '').trim().toUpperCase().replace(/\s+/g, ' ');
      const sameOffer = normOff(existing.offer) === normOff(entry.offer);
      const matches = (existing.spCents !== null && entry.spCents !== null) ? sameSp : (sameSp && sameOffer);
      if (matches) {
        duplicateCount++;
        // Backfill missing name/mrp/offer only
        if ((!existing.name || existing.name === code) && entry.name && entry.name !== code) existing.name = entry.name;
        if (!existing.mrp && entry.mrp) existing.mrp = entry.mrp;
        if (!existing.offer && entry.offer) existing.offer = entry.offer;
      } else {
        conflictingCodes.add(code);
        const leftDesc = existing.sp ? `₹${existing.sp}` : (existing.offer || '—');
        const rightDesc = entry.sp ? `₹${entry.sp}` : (entry.offer || '—');
        issues.push({
          rowNumber: r + 1,
          code,
          name: entry.name || existing.name || code,
          sp: entry.sp,
          reason: `Conflicting duplicate offer for ${code} (${leftDesc} vs ${rightDesc}).`
        });
      }
      continue;
    }
    byCode.set(code, entry);
  }

  // Conflicting codes are excluded from valid items so they stay in Review (never silently kept/removed!)
  for (const badCode of conflictingCodes) {
    byCode.delete(badCode);
  }

  const items = Array.from(byCode.values());
  const hasOfferSp = det.spIdx >= 0;
  const hasOfferRule = det.offerIdx >= 0;
  return {
    sourceType,
    fileName: String(fileName || ''),
    sheetName: String(sheetName || ''),
    periodLabel: inferFocusPeriodLabel(fileName, nowIso),
    importedAt: nowIso,
    hasOfferSp,
    hasOfferRule,
    hasOfferData: hasOfferSp || hasOfferRule,
    spColumnName: det.spColumnName || '',
    offerColumnName: det.offerColumnName || '',
    items,
    issues,
    duplicateCount,
    productCount: items.length
  };
}

export function extractFocusOfferEntriesFromSheets(sheets = [], opts = {}) {
  if (!Array.isArray(sheets) || !sheets.length) {
    return extractFocusOfferEntries([], opts);
  }
  // Prefer a sheet whose name matches FOCUS (excluding PERMANENT sheets unless nothing else exists)
  const evaluated = sheets.map(s => ({
    sheet: s,
    snap: extractFocusOfferEntries(s.rows || [], { ...opts, sheetName: s.name || '' })
  }));
  const scoreSnap = x => (Number(x.snap.hasOfferSp) * 2) + Number(x.snap.hasOfferRule);
  const focusNamed = evaluated.filter(x => /FOCUS/i.test(x.sheet.name || '') && !/PERMANENT/i.test(x.sheet.name || '') && x.snap.items.length > 0);
  if (focusNamed.length) {
    focusNamed.sort((a, b) => scoreSnap(b) - scoreSnap(a) || b.snap.items.length - a.snap.items.length);
    return focusNamed[0].snap;
  }
  const nonPerm = evaluated.filter(x => !/PERMANENT/i.test(x.sheet.name || '') && x.snap.items.length > 0);
  const pool = nonPerm.length ? nonPerm : evaluated;
  pool.sort((a, b) => scoreSnap(b) - scoreSnap(a) || b.snap.items.length - a.snap.items.length);
  return pool[0].snap;
}

/**
 * STRICT CODE + OFFER SP ONLY comparison between previous & incoming FOCUS snapshots.
 * Never compares product names, MRP, cost, descriptions, UOM, category, artwork, or Stock SP.
 */
export function compareFocusTransitions(prevSnapshot, nextSnapshot, {
  kind = 'NONCORE',
  nowIso = new Date().toISOString(),
  stockMaster = null
} = {}) {
  const nextItems = Array.isArray(nextSnapshot?.items) ? nextSnapshot.items : [];
  const nextIssues = Array.isArray(nextSnapshot?.issues) ? nextSnapshot.issues : [];

  if (!prevSnapshot || !Array.isArray(prevSnapshot.items) || !prevSnapshot.items.length) {
    return {
      id: `tr_${kind.toLowerCase()}_${Date.now()}`,
      kind,
      status: 'first_import',
      hasPrevious: false,
      isIdenticalRepeat: false,
      createdAt: nowIso,
      prevFile: '',
      prevPeriod: '',
      nextFile: nextSnapshot?.fileName || '',
      nextPeriod: nextSnapshot?.periodLabel || '',
      nextSheet: nextSnapshot?.sheetName || '',
      prevCount: 0,
      nextCount: nextItems.length,
      keep: [],
      newItems: [],
      replace: [],
      prepare: [],
      remove: [],
      priceChanged: [],
      review: [...nextIssues],
      counts: {
        prevTotal: 0,
        nextTotal: nextItems.length,
        keep: 0,
        newCount: 0,
        replace: 0,
        prepare: 0,
        remove: 0,
        priceChanged: 0,
        review: nextIssues.length
      }
    };
  }

  const prevIssues = Array.isArray(prevSnapshot?.issues) ? prevSnapshot.issues : [];
  const prevConflictCodes = new Set(prevIssues.map(x => cleanFocusCode(x.code)).filter(Boolean));
  const nextConflictCodes = new Set(nextIssues.map(x => cleanFocusCode(x.code)).filter(Boolean));

  // Resolve expected offer SP from direct SP or (for CORE OFFER-only rows) using the SAME
  // authoritative Stock Report MRP snapshot for BOTH files. Never uses Stock SP!
  const stockProducts = stockMaster?.products || null;
  const resolveEntrySp = (it) => {
    const code = cleanFocusCode(it?.code);
    if (!code) return null;
    let spCents = it.spCents !== null && it.spCents !== undefined
      ? Number(it.spCents)
      : parseExactSpCents(it.sp);
    if (spCents === null && it.offer) {
      const parsed = parseOfferInstruction(it.offer);
      if (parsed.ok) {
        if (parsed.kind === 'direct_sp') {
          spCents = parsed.spCents;
        } else {
          const stkMrpCents = stockProducts?.[code] ? parseMoneyCents(stockProducts[code].mrp) : null;
          if (stkMrpCents !== null && stkMrpCents > 0) {
            const exp = calculateExpectedPriceRange(parsed, stkMrpCents);
            if (exp.ok) spCents = exp.displayCents;
          }
        }
      }
    }
    return {
      ...it,
      code,
      spCents: spCents !== null && Number.isFinite(spCents) ? spCents : null,
      sp: spCents !== null && Number.isFinite(spCents) ? money(spCents) : ''
    };
  };

  const prevMap = new Map();
  for (const it of prevSnapshot.items) {
    const resolved = resolveEntrySp(it);
    if (resolved) prevMap.set(resolved.code, resolved);
  }

  const nextMap = new Map();
  for (const it of nextItems) {
    const resolved = resolveEntrySp(it);
    if (resolved) nextMap.set(resolved.code, resolved);
  }

  const keep = [];
  const newItems = [];
  const replace = [];
  const remove = [];
  const review = [...nextIssues];

  // Evaluate incoming products against previous (strictly CODE + spCents!)
  for (const [code, nxt] of nextMap.entries()) {
    if (prevConflictCodes.has(code)) {
      review.push({ code, name: nxt.name || code, sp: nxt.sp, reason: 'Previous FOCUS had conflicting/invalid SP for this CODE.' });
      continue;
    }
    if (!prevMap.has(code)) {
      if (nxt.spCents === null) {
        review.push({
          code,
          name: nxt.name || code,
          prevSp: '',
          newSp: '',
          reason: nxt.offer ? `Unresolvable offer "${nxt.offer}" (Stock MRP or rule missing).` : 'Missing offer SP for incoming FOCUS item.'
        });
        continue;
      }
      newItems.push({
        code,
        name: nxt.name || code,
        newSp: nxt.sp,
        prevSp: '',
        mrp: nxt.mrp || '',
        offer: nxt.offer || '',
        action: 'NEW'
      });
      continue;
    }
    const prv = prevMap.get(code);
    if (prv.spCents === null || nxt.spCents === null) {
      review.push({
        code,
        name: nxt.name || prv.name || code,
        prevSp: prv.sp,
        newSp: nxt.sp,
        reason: 'Missing offer SP in previous or incoming FOCUS — cannot classify KEEP/REPLACE.'
      });
      continue;
    }
    if (prv.spCents === nxt.spCents) {
      keep.push({
        code,
        name: nxt.name || prv.name || code,
        sp: nxt.sp,
        action: 'KEEP'
      });
    } else {
      replace.push({
        code,
        name: nxt.name || prv.name || code,
        prevSp: prv.sp,
        newSp: nxt.sp,
        mrp: nxt.mrp || '',
        offer: nxt.offer || '',
        action: 'REPLACE'
      });
    }
  }

  // Evaluate removed products (present in previous, missing in incoming)
  for (const [code, prv] of prevMap.entries()) {
    if (nextMap.has(code)) continue;
    if (nextConflictCodes.has(code)) {
      review.push({ code, name: prv.name || code, prevSp: prv.sp, reason: 'Incoming FOCUS had conflicting/invalid SP for this CODE.' });
      continue;
    }
    remove.push({
      code,
      name: prv.name || code,
      prevSp: prv.sp,
      action: 'REMOVE'
    });
  }

  // Price Changed is a subset of Prepare (NEVER double-counted!)
  const prepare = [...replace, ...newItems];
  const priceChanged = [...replace];
  const isIdenticalRepeat = newItems.length === 0 && replace.length === 0 && remove.length === 0 && review.length === 0 && prevMap.size === nextMap.size;

  return {
    id: `tr_${kind.toLowerCase()}_${Date.now()}`,
    kind,
    status: isIdenticalRepeat ? 'identical_repeat' : 'ready',
    hasPrevious: true,
    isIdenticalRepeat,
    createdAt: nowIso,
    prevFile: prevSnapshot.fileName || '',
    prevPeriod: prevSnapshot.periodLabel || '',
    prevSheet: prevSnapshot.sheetName || '',
    nextFile: nextSnapshot.fileName || '',
    nextPeriod: nextSnapshot.periodLabel || '',
    nextSheet: nextSnapshot.sheetName || '',
    prevCount: prevMap.size,
    nextCount: nextMap.size,
    keep,
    newItems,
    replace,
    prepare,
    remove,
    priceChanged,
    review,
    counts: {
      prevTotal: prevMap.size,
      nextTotal: nextMap.size,
      keep: keep.length,
      newCount: newItems.length,
      replace: replace.length,
      prepare: prepare.length,
      remove: remove.length,
      priceChanged: priceChanged.length,
      review: review.length
    }
  };
}

/**
 * Builds the 5 Excel sheets compatible with AUREM's existing xlsx.js writer
 * and FILE TO BOARDS importer (CODEs kept as strings preserving leading zeros).
 */
export function buildFocusTransitionWorkbookSheets(transition) {
  const tr = transition || {};
  const label = tr.kind === 'CORE' ? 'CORE FOCUS TRANSITION' : 'NON-CORE FOCUS TRANSITION';
  const summaryRows = [
    ['REPORT', label],
    ['PREVIOUS FILE', tr.prevFile || '—'],
    ['PREVIOUS PERIOD', tr.prevPeriod || '—'],
    ['INCOMING FILE', tr.nextFile || '—'],
    ['INCOMING PERIOD', tr.nextPeriod || '—'],
    ['GENERATED AT', tr.createdAt || ''],
    ['', ''],
    ['METRIC', 'COUNT'],
    ['Previous Products', tr.counts?.prevTotal ?? 0],
    ['Incoming Products', tr.counts?.nextTotal ?? 0],
    ['KEEP (Same CODE + Same SP)', tr.counts?.keep ?? 0],
    ['NEW BOARD (New CODE)', tr.counts?.newCount ?? 0],
    ['REPLACE (Same CODE + Changed SP)', tr.counts?.replace ?? 0],
    ['TOTAL BOARDS TO PREPARE (NEW + REPLACE)', tr.counts?.prepare ?? 0],
    ['REMOVE OLD BOARD (Missing in Incoming)', tr.counts?.remove ?? 0],
    ['REVIEW (Missing / Conflicting)', tr.counts?.review ?? 0]
  ];

  // Prepare Boards sheet is directly compatible with FILE TO BOARDS import!
  const prepareRows = [
    ['CODE', 'ITEM NAME', 'BOARD SIZE', 'COPIES', 'SELLING PRICE', 'PREVIOUS SP', 'ACTION', 'MRP', 'OFFER'],
    ...(tr.prepare || []).map(it => [
      String(it.code || ''),
      it.name || '',
      '1/8',
      1,
      it.newSp || '',
      it.prevSp || '',
      it.action === 'REPLACE' ? 'REPLACE' : 'NEW BOARD',
      it.mrp || '',
      it.offer || ''
    ])
  ];

  const keepRows = [
    ['CODE', 'ITEM NAME', 'UNCHANGED SP', 'ACTION'],
    ...(tr.keep || []).map(it => [String(it.code || ''), it.name || '', it.sp || '', 'KEEP'])
  ];

  const removeRows = [
    ['CODE', 'ITEM NAME', 'PREVIOUS SP', 'ACTION'],
    ...(tr.remove || []).map(it => [String(it.code || ''), it.name || '', it.prevSp || '', 'REMOVE OLD BOARD'])
  ];

  const priceChangedRows = [
    ['CODE', 'ITEM NAME', 'PREVIOUS SP', 'NEW SP', 'ACTION'],
    ...(tr.priceChanged || []).map(it => [String(it.code || ''), it.name || '', it.prevSp || '', it.newSp || '', 'REPLACE'])
  ];

  return [
    { name: 'Summary', rows: summaryRows },
    { name: 'Prepare Boards', rows: prepareRows },
    { name: 'Keep Boards', rows: keepRows },
    { name: 'Remove Old Boards', rows: removeRows },
    { name: 'Price Changed', rows: priceChangedRows }
  ];
}

export function buildFocusTransitionShareText(transition) {
  const tr = transition || {};
  const title = tr.kind === 'CORE' ? 'CORE FOCUS TRANSITION' : 'NON-CORE FOCUS TRANSITION';
  const period = (tr.prevPeriod || tr.nextPeriod) ? `\n${tr.prevPeriod || 'Previous'} → ${tr.nextPeriod || 'Incoming'}` : '';
  const c = tr.counts || {};
  const lines = [
    title + period,
    '',
    `Keep existing boards: ${c.keep ?? 0}`,
    `Prepare boards: ${c.prepare ?? 0} (${c.newCount ?? 0} new, ${c.replace ?? 0} price changed)`,
    `Remove old FOCUS boards: ${c.remove ?? 0}`
  ];
  if ((c.replace ?? 0) === 1 && tr.priceChanged?.[0]) {
    const p = tr.priceChanged[0];
    lines.push('', `Price change: ${p.name} (${p.code}) ₹${p.prevSp} → ₹${p.newSp}`);
  } else if ((c.replace ?? 0) > 1) {
    lines.push('', `${c.replace} existing products require a price replacement.`);
  }
  if ((c.review ?? 0) > 0) {
    lines.push(`Needs review: ${c.review}`);
  }
  return lines.join('\n');
}
