/* Pure ES module helpers for Floor Walk Smart Convenience Update:
 * 1. Multi-size board variant group safety & summaries
 * 2. Unfinished manual entry partitioning (never block save/print of valid boards)
 * 3. Independent CORE / NON-CORE last-selected board size memory
 */
import { parseMoneyCents } from './core.js';

export const LAST_SIZE_STORAGE_KEYS = {
  core: 'aurem-last-size-core',
  noncore: 'aurem-last-size-noncore'
};

export const DEFAULT_STYLE20_STORAGE_KEY = 'aurem_default_style20_v1';

export function readDefaultStyle20(storage) {
  if (!storage || typeof storage.getItem !== 'function') return 'mahir';
  try {
    const raw = storage.getItem(DEFAULT_STYLE20_STORAGE_KEY);
    const val = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    return val === 'standard' ? 'standard' : 'mahir';
  } catch {
    return 'mahir';
  }
}

export function saveDefaultStyle20(storage, style) {
  const val = typeof style === 'string' ? style.trim().toLowerCase() : '';
  if (val !== 'mahir' && val !== 'standard') return false;
  if (!storage || typeof storage.setItem !== 'function') return false;
  try {
    storage.setItem(DEFAULT_STYLE20_STORAGE_KEY, val);
    return true;
  } catch {
    return false;
  }
}

export function readLastBoardSize(storage, mode, validSizes, fallback = '1/8') {
  const key = LAST_SIZE_STORAGE_KEYS[mode];
  const allowed = Array.isArray(validSizes) ? validSizes : [];
  const safeFallback = allowed.includes(fallback) ? fallback : (allowed[0] || '1/8');
  if (!key || !storage || typeof storage.getItem !== 'function') return '';
  try {
    const raw = storage.getItem(key);
    const val = typeof raw === 'string' ? raw.trim() : '';
    return val && (!allowed.length || allowed.includes(val)) ? val : '';
  } catch {
    return '';
  }
}

export function saveLastBoardSize(storage, mode, size, validSizes) {
  const key = LAST_SIZE_STORAGE_KEYS[mode];
  const allowed = Array.isArray(validSizes) ? validSizes : [];
  const val = typeof size === 'string' ? size.trim() : '';
  if (!key || !val || !storage || typeof storage.setItem !== 'function') return false;
  if (allowed.length && !allowed.includes(val)) return false;
  try {
    storage.setItem(key, val);
    return true;
  } catch {
    return false;
  }
}

export function resolveNewBoardDefaultSize(storage, mode, validSizes, fallbackSize = '1/8') {
  const remembered = readLastBoardSize(storage, mode, validSizes, fallbackSize);
  if (remembered) return remembered;
  const allowed = Array.isArray(validSizes) ? validSizes : [];
  if (fallbackSize && (!allowed.length || allowed.includes(fallbackSize))) return fallbackSize;
  return allowed[0] || '1/8';
}

function cleanNumeric(v) {
  const s = String(v ?? '').replace(/,/g, '').trim();
  if (!s) return NaN;
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}

export function isCoreManualIncomplete(code, choice, context = {}) {
  const isManual = !!(choice?.isManual || String(code || '').startsWith('MANUAL-CORE-'));
  if (!isManual) return { incomplete: false, reason: '' };
  if (!choice || typeof choice !== 'object') return { incomplete: true, reason: 'empty entry' };
  const name = String(choice.name || '').trim();
  if (!name) return { incomplete: true, reason: 'missing name' };
  const spRaw = String(choice.spOverride ?? '').trim();
  const spCents = spRaw ? parseMoneyCents(spRaw) : null;
  if (spCents === null || spCents <= 0) {
    return { incomplete: true, reason: 'missing selling price' };
  }
  const mrpRaw = String(choice.mrpOverride ?? '').trim();
  if (mrpRaw && parseMoneyCents(mrpRaw) === null) {
    return { incomplete: true, reason: 'invalid MRP' };
  }
  const copies = Number(choice.copies);
  if (!Number.isInteger(copies) || copies < 1 || copies > 300) {
    return { incomplete: true, reason: 'invalid copies' };
  }
  if (context.formatError) {
    return { incomplete: true, reason: String(context.formatError) };
  }
  if (context.overflow) {
    return { incomplete: true, reason: 'name too long for board' };
  }
  return { incomplete: false, reason: '' };
}

export function isNonCoreManualIncomplete(code, choice) {
  const isManual = !!(choice?.isManual || String(code || '').startsWith('MANUAL-'));
  if (!isManual) return { incomplete: false, reason: '' };
  if (!choice || typeof choice !== 'object') return { incomplete: true, reason: 'empty entry' };
  const name = String(choice.name || '').trim();
  if (!name) return { incomplete: true, reason: 'missing name' };
  const copies = Number(choice.copies);
  if (!Number.isInteger(copies) || copies < 1 || copies > 300) {
    return { incomplete: true, reason: 'invalid copies' };
  }
  if (choice.kind === 'dual') {
    const rawSp = cleanNumeric(choice.sp);
    const p1 = Number.isFinite(rawSp) && rawSp > 0 ? rawSp : cleanNumeric(choice.price1);
    const p2 = cleanNumeric(choice.price2);
    const mrp = cleanNumeric(choice.mrp);
    if (!(Number.isFinite(p1) && p1 > 0) || !(Number.isFinite(p2) && p2 > 0)) {
      return { incomplete: true, reason: 'missing dual price' };
    }
    if (choice.footerKind === 'save' && !(Number.isFinite(mrp) && mrp >= p1)) {
      return { incomplete: true, reason: 'MRP below primary SP' };
    }
  } else {
    const sp = cleanNumeric(choice.sp);
    const mrp = cleanNumeric(choice.mrp);
    if (!(Number.isFinite(sp) && sp > 0)) {
      return { incomplete: true, reason: 'missing selling price' };
    }
    if (choice.kind === 'save' && !(Number.isFinite(mrp) && mrp >= sp)) {
      return { incomplete: true, reason: 'MRP below selling price' };
    }
  }
  return { incomplete: false, reason: '' };
}

export function partitionWalkEntries(selectedMap, checkIncompleteFn) {
  const completedEntries = [];
  const incompleteManualEntries = [];
  const completedCodes = new Set();
  const incompleteManualCodes = [];
  const completedMap = {};
  const incompleteManualMap = {};

  for (const [code, choice] of Object.entries(selectedMap || {})) {
    const res = typeof checkIncompleteFn === 'function' ? checkIncompleteFn(code, choice) : { incomplete: false, reason: '' };
    const isInc = typeof res === 'object' ? !!res?.incomplete : !!res;
    const reason = typeof res === 'object' ? String(res?.reason || '') : '';
    if (isInc) {
      incompleteManualEntries.push([code, choice, reason]);
      incompleteManualCodes.push(code);
      incompleteManualMap[code] = choice;
    } else {
      completedEntries.push([code, choice]);
      completedCodes.add(code);
      completedMap[code] = choice;
    }
  }

  return {
    completedEntries,
    incompleteManualEntries,
    completedCodes,
    incompleteManualCodes,
    completedMap,
    incompleteManualMap
  };
}

export function formatIncompleteManualWarning(count) {
  const n = Math.max(0, Number(count) || 0);
  if (!n) return '';
  return n === 1
    ? '1 unfinished manual entry skipped — saved separately to finish later.'
    : `${n} unfinished manual entries skipped — saved separately to finish later.`;
}

export function removeBoardKeyPreservingGroup(selectedMap, targetKey, getBaseKey) {
  const src = selectedMap && typeof selectedMap === 'object' ? selectedMap : {};
  const nextMap = { ...src };
  if (!Object.prototype.hasOwnProperty.call(nextMap, targetKey)) {
    return { nextMap, promotedKey: null, remainingGroupKeys: [] };
  }
  const removed = nextMap[targetKey];
  const baseOf = typeof getBaseKey === 'function'
    ? getBaseKey
    : (k, c) => String(c?.baseCode || String(k || '').split('__V')[0]);
  const groupBase = baseOf(targetKey, removed);
  delete nextMap[targetKey];

  const remainingGroupKeys = Object.keys(nextMap).filter(k => baseOf(k, nextMap[k]) === groupBase);
  let promotedKey = null;
  if (remainingGroupKeys.length > 0) {
    const hasPrimary = remainingGroupKeys.some(k => !nextMap[k]?.isVariant);
    if (!hasPrimary) {
      promotedKey = remainingGroupKeys[0];
      nextMap[promotedKey] = {
        ...nextMap[promotedKey],
        baseCode: groupBase,
        isVariant: false
      };
    }
  }
  return { nextMap, promotedKey, remainingGroupKeys };
}

export function computeGroupSizeSummary(groupEntries) {
  const entries = Array.isArray(groupEntries) ? groupEntries : [];
  if (!entries.length) return { variantCount: 0, totalCopies: 0, label: '' };
  let totalCopies = 0;
  const distinctSizes = new Set();
  for (const [, choice] of entries) {
    if (choice?.size) distinctSizes.add(String(choice.size));
    const cp = Number(choice?.copies);
    totalCopies += Number.isInteger(cp) && cp > 0 ? cp : 1;
  }
  const variantCount = entries.length;
  const label = variantCount > 1
    ? `${variantCount} sizes · ${totalCopies} boards`
    : '';
  return { variantCount, totalCopies, distinctSizes: [...distinctSizes], label };
}

export function findGroupVariants(selectedMap, baseCode, getBaseKey) {
  const src = selectedMap && typeof selectedMap === 'object' ? selectedMap : {};
  const target = String(baseCode || '');
  if (!target) return [];
  const baseOf = typeof getBaseKey === 'function'
    ? getBaseKey
    : (k, c) => String(c?.baseCode || String(k || '').split('__V')[0]);
  return Object.entries(src).filter(([k, c]) => baseOf(k, c) === target);
}

export function variantSettingsMatch(a, b, mode = 'core') {
  if (!a || !b) return false;
  if (String(a.size || '') !== String(b.size || '')) return false;
  const s = v => String(v ?? '').trim().toUpperCase();
  if (mode === 'noncore') {
    return (
      s(a.kind) === s(b.kind) &&
      s(a.footerKind) === s(b.footerKind) &&
      s(a.sp) === s(b.sp) &&
      s(a.mrp) === s(b.mrp) &&
      s(a.price1) === s(b.price1) &&
      s(a.price2) === s(b.price2) &&
      s(a.name) === s(b.name) &&
      Boolean(a.useGujarati) === Boolean(b.useGujarati) &&
      s(a.gujaratiName) === s(b.gujaratiName)
    );
  }
  return (
    s(a.manualFormat) === s(b.manualFormat) &&
    s(a.style20) === s(b.style20) &&
    s(a.name) === s(b.name) &&
    s(a.qty) === s(b.qty) &&
    s(a.unit) === s(b.unit) &&
    s(a.mrpOverride) === s(b.mrpOverride) &&
    s(a.spOverride) === s(b.spOverride)
  );
}

export function findMatchingVariantForSize(groupEntries, targetSize, candidateSettings = null, mode = 'core') {
  const entries = Array.isArray(groupEntries) ? groupEntries : [];
  const sizeStr = String(targetSize || '');
  const sameSize = entries.filter(([, ch]) => String(ch?.size || '') === sizeStr);
  if (!sameSize.length) return null;
  if (!candidateSettings) return sameSize[0];
  return sameSize.find(([, ch]) => variantSettingsMatch(ch, { ...candidateSettings, size: sizeStr }, mode)) || null;
}

export function shouldIgnoreDuplicateScan(lastCode, lastAtMs, nextCode, nowMs, windowMs = 1200) {
  if (!lastCode || !nextCode) return false;
  if (String(lastCode) !== String(nextCode)) return false;
  const elapsed = Number(nowMs) - Number(lastAtMs);
  return Number.isFinite(elapsed) && elapsed >= 0 && elapsed < windowMs;
}

