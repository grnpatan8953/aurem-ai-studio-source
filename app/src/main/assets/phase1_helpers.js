/* Pure helpers for AUREM Phase 1: Bulk Edit + Undo, Dual Price geometry, and Stock Product Code Finder. */
import { normalizeBansal, parseMoneyCents, isNonCoreProduct } from './core.js';

export function normalizeBulkSize(size, validSizes) {
  const s = String(size || '').trim();
  if (!s) return '';
  if (validSizes && typeof validSizes.has === 'function') {
    return validSizes.has(s) ? s : null;
  }
  if (Array.isArray(validSizes)) {
    return validSizes.includes(s) ? s : null;
  }
  return s;
}

export function normalizeBulkCopies(copies) {
  if (copies === '' || copies === null || copies === undefined) return null;
  const raw = String(copies).trim();
  if (!raw) return null;
  if (!/^\d+$/.test(raw)) return NaN;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 300) return NaN;
  return n;
}

export function applyBulkEditToMap(selectedMap, targetCodes, { size = '', copies = '', validSizes = null } = {}) {
  const src = selectedMap && typeof selectedMap === 'object' ? selectedMap : {};
  const codes = [...new Set(Array.isArray(targetCodes) ? targetCodes : [])].filter(c => !!src[c]);
  if (!codes.length) {
    return { ok: false, error: 'No matching prepared boards to update.', changedCount: 0, snapshot: null, nextMap: { ...src } };
  }

  const nextSize = normalizeBulkSize(size, validSizes);
  if (size && nextSize === null) {
    return { ok: false, error: 'Select a valid supported board size.', changedCount: 0, snapshot: null, nextMap: { ...src } };
  }

  const nextCopies = normalizeBulkCopies(copies);
  if (Number.isNaN(nextCopies)) {
    return { ok: false, error: 'Copies must be a whole number from 1 to 300.', changedCount: 0, snapshot: null, nextMap: { ...src } };
  }

  if (!nextSize && nextCopies === null) {
    return { ok: false, error: 'Choose a Board Size or enter Copies to apply.', changedCount: 0, snapshot: null, nextMap: { ...src } };
  }

  const snapshot = [];
  const nextMap = { ...src };
  let changedCount = 0;

  for (const code of codes) {
    const prev = src[code];
    if (!prev) continue;
    const prevClone = structuredClone(prev);
    const updated = { ...prevClone };
    let changed = false;
    if (nextSize && updated.size !== nextSize) {
      updated.size = nextSize;
      changed = true;
    }
    if (nextCopies !== null && Number(updated.copies) !== nextCopies) {
      updated.copies = nextCopies;
      changed = true;
    }
    snapshot.push({ code, prevChoice: prevClone });
    nextMap[code] = updated;
    if (changed) changedCount++;
  }

  return { ok: true, error: '', changedCount, touchedCount: snapshot.length, snapshot, nextMap };
}

export function undoBulkEditOnMap(selectedMap, snapshot) {
  const src = selectedMap && typeof selectedMap === 'object' ? selectedMap : {};
  if (!Array.isArray(snapshot) || !snapshot.length) {
    return { ok: false, error: 'Nothing to undo.', restoredCount: 0, nextMap: { ...src } };
  }
  const nextMap = { ...src };
  let restoredCount = 0;
  for (const entry of snapshot) {
    if (!entry || !entry.code || !entry.prevChoice) continue;
    nextMap[entry.code] = structuredClone(entry.prevChoice);
    restoredCount++;
  }
  return { ok: true, error: '', restoredCount, nextMap };
}

export function computeDualPriceMetrics({ pr1 = '0', pr2 = '0', hasGujarati = false, hasWarranty = false, second = false } = {}) {
  const len1 = String(pr1 ?? '').length;
  const len2 = String(pr2 ?? '').length;

  const w1 = Math.min(358, Math.max(198, len1 * 92));
  const w2 = Math.min(254, Math.max(166, len2 * 80));

  const f1 = hasGujarati
    ? (hasWarranty
      ? (len1 >= 6 ? 164 : len1 >= 5 ? 188 : len1 === 4 ? 210 : 232)
      : (len1 >= 6 ? 172 : len1 >= 5 ? 200 : len1 === 4 ? 224 : 248))
    : (hasWarranty
      ? (len1 >= 6 ? 205 : len1 >= 5 ? 235 : len1 === 4 ? 265 : 292)
      : (len1 >= 6 ? 220 : len1 >= 5 ? 255 : len1 === 4 ? 295 : 322));

  const f2 = hasGujarati
    ? (hasWarranty
      ? (len2 >= 6 ? 150 : len2 >= 5 ? 172 : len2 === 4 ? 194 : 214)
      : (len2 >= 6 ? 158 : len2 >= 5 ? 184 : len2 === 4 ? 208 : 230))
    : (hasWarranty
      ? (len2 >= 6 ? 185 : len2 >= 5 ? 212 : len2 === 4 ? 242 : 268)
      : (len2 >= 6 ? 200 : len2 >= 5 ? 230 : len2 === 4 ? 265 : 295));

  const py = hasGujarati
    ? (hasWarranty ? (second ? 268 : 284) : (second ? 256 : 268))
    : (hasWarranty ? 372 : (second ? 360 : 374));

  const ry = hasGujarati
    ? (hasWarranty ? (second ? 242 : 256) : (second ? 230 : 242))
    : (hasWarranty ? 336 : (second ? 326 : 338));

  const rf = hasGujarati
    ? (hasWarranty ? 88 : 98)
    : (hasWarranty ? 104 : 118);

  const divT = hasGujarati ? (hasWarranty ? 100 : 30) : (hasWarranty ? 110 : 40);
  const divB = hasGujarati ? (hasWarranty ? 298 : 284) : (hasWarranty ? 406 : 392);

  const onlyFont = hasGujarati ? (hasWarranty ? 66 : 72) : (hasWarranty ? 74 : 82);
  const onlyLen = hasGujarati ? (hasWarranty ? 114 : 122) : (hasWarranty ? 122 : 132);

  return {
    f1,
    f2,
    w1,
    w2,
    cx1: 288,
    cx2: 708,
    rupee1X: 26,
    rupee2X: 502,
    onlyX: 974,
    onlyFont,
    onlyLen,
    py,
    ry,
    rf,
    divX: 486,
    divT,
    divB
  };
}

export function findStockProductsByFilters(master, filters = {}, looseMaster = [], verifiedNameFn = null) {
  const products = master?.products;
  if (!products || typeof products !== 'object') {
    return { matches: [], totalCount: 0, hasCriteria: false };
  }

  const rawMrp = String(filters.mrp ?? '').trim();
  const rawSp = String(filters.sp ?? '').trim();
  const rawName = String(filters.name ?? '').trim().toLowerCase();
  const matchMode = ['startsWith', 'exact'].includes(filters.matchMode) ? filters.matchMode : 'contains';
  const rawUom = String(filters.uom ?? '').trim().toLowerCase();
  const rawMachine = String(filters.machineCode ?? '').trim();
  const rawCode = String(filters.bansalCode ?? '').trim().replace(/\s+/g, '');

  const hasCriteria = !!(rawMrp || rawSp || rawName || rawUom || rawMachine || rawCode);
  if (!hasCriteria) {
    return { matches: [], totalCount: 0, hasCriteria: false };
  }

  let targetMrpCents = null;
  if (rawMrp) {
    targetMrpCents = parseMoneyCents(rawMrp);
    if (targetMrpCents === null) return { matches: [], totalCount: 0, hasCriteria: true, error: 'Enter a valid numeric MRP.' };
  }

  let targetSpCents = null;
  if (rawSp) {
    targetSpCents = parseMoneyCents(rawSp);
    if (targetSpCents === null) return { matches: [], totalCount: 0, hasCriteria: true, error: 'Enter a valid numeric Selling Price (SP).' };
  }

  const looseByBansal = new Map();
  const machineTargetCodes = new Set();
  const normMachineQuery = /^\d{1,2}$/.test(rawMachine) ? rawMachine.padStart(2, '0') : rawMachine.toUpperCase();

  for (const item of Array.isArray(looseMaster) ? looseMaster : []) {
    const canonBansal = normalizeBansal(item?.bansal || '');
    const mStr = String(item?.machine || '').trim().padStart(2, '0');
    if (canonBansal && mStr) looseByBansal.set(canonBansal, mStr);
    if (rawMachine && (mStr === normMachineQuery || mStr.toUpperCase() === normMachineQuery)) {
      if (canonBansal) machineTargetCodes.add(canonBansal);
    }
  }

  const allMatches = [];
  for (const [code, p] of Object.entries(products)) {
    if (!p) continue;
    const codeStr = String(code);

    if (rawCode) {
      // Preserve leading zeros: match exact/substring against canonical zero-padded code
      if (!codeStr.includes(rawCode)) continue;
    }

    if (targetMrpCents !== null) {
      const itemMrp = parseMoneyCents(p.mrp);
      if (itemMrp !== targetMrpCents) continue;
    }

    if (targetSpCents !== null) {
      const itemSp = parseMoneyCents(p.retail);
      if (itemSp !== targetSpCents) continue;
    }

    const displayName = typeof verifiedNameFn === 'function' ? verifiedNameFn(codeStr, p.name) : String(p.name || '');
    if (rawName) {
      const hayDisplay = String(displayName || '').trim().toLowerCase();
      const hayStock = String(p.name || '').trim().toLowerCase();
      const matchedName = matchMode === 'exact'
        ? (hayDisplay === rawName || hayStock === rawName)
        : matchMode === 'startsWith'
          ? (hayDisplay.startsWith(rawName) || hayStock.startsWith(rawName))
          : (hayDisplay.includes(rawName) || hayStock.includes(rawName));
      if (!matchedName) continue;
    }

    if (rawUom) {
      const hayUom = [p.stockUnit, p.unit, p.uom, p.pack, p.packSize, displayName, p.name]
        .filter(Boolean).join(' ').toLowerCase();
      const compactUom = hayUom.replace(/\s+/g, '');
      const needleCompact = rawUom.replace(/\s+/g, '');
      if (!hayUom.includes(rawUom) && !compactUom.includes(needleCompact)) continue;
    }

    const mappedMachine = looseByBansal.get(codeStr) || String(p.machineCode || p.machine || '').trim();
    if (rawMachine) {
      const prodMachine = String(p.machineCode || p.machine || '').trim().toUpperCase();
      const hitLoose = machineTargetCodes.has(codeStr);
      const hitProdField = prodMachine && (prodMachine === normMachineQuery || prodMachine.padStart(2, '0') === normMachineQuery);
      if (!hitLoose && !hitProdField) continue;
    }

    allMatches.push({
      code: codeStr,
      name: displayName || p.name || codeStr,
      stockName: p.name || '',
      mrp: p.mrp ?? '',
      retail: p.retail ?? '',
      cost: p.cost ?? '',
      openingStock: p.openingStock ?? '',
      stock: p.stock ?? '',
      stockUnit: p.stockUnit || '',
      supplier: p.supplier || '',
      lastPurDate: p.lastPurDate || '',
      isNonCore: isNonCoreProduct(p),
      machineCode: mappedMachine
    });
  }

  allMatches.sort((a, b) => a.code.localeCompare(b.code));
  return {
    matches: allMatches,
    totalCount: allMatches.length,
    hasCriteria: true
  };
}
