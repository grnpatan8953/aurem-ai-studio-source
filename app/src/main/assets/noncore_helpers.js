/* Pure helpers for NON-CORE PCS SET literal expressions, Doormat units/sizes, and bilingual Gujarati layout. */

export const DOORMAT_DEFAULT_UNITS = ['CM', 'INCH', 'FEET'];
const DOORMAT_UNIT_STORAGE_KEY = 'aurem_doormat_custom_units_v1';
const DOORMAT_UNIT_IDB_KEY = 'auremDoormatUnits';

export const VOLUME_DEFAULT_UNITS = ['ML', 'LTR', 'GM', 'KG'];
const VOLUME_UNIT_STORAGE_KEY = 'aurem_volume_custom_units_v1';
const VOLUME_UNIT_IDB_KEY = 'auremVolumeUnits';

const EXPLICIT_OFF_RE = /^(?:OFF|NO|NONE|FALSE|0|DISABLE|DISABLED)$/i;
export function isExplicitOffValue(raw) {
  return EXPLICIT_OFF_RE.test(String(raw ?? '').trim());
}

export function normalizeVolumeUnit(raw) {
  let u = String(raw ?? '').trim().toUpperCase().replace(/\s+/g, ' ');
  if (!u || u.length > 20) return '';
  if (!/^[A-Z0-9./\- ]+$/.test(u)) return '';
  return u;
}

export function normalizeVolumeAmount(raw) {
  const s = String(raw ?? '').trim().replace(/,/g, '');
  if (!s) return '';
  if (!/^\d+(?:\.\d+)?$/.test(s)) return '';
  const n = Number(s);
  if (!Number.isFinite(n) || n <= 0) return '';
  return s.replace(/^0+(?=\d)/, '').replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '');
}

export function loadCustomVolumeUnitsSync() {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(VOLUME_UNIT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.map(normalizeVolumeUnit).filter(u => u && !VOLUME_DEFAULT_UNITS.includes(u)))];
  } catch {
    return [];
  }
}

export function saveCustomVolumeUnitsSync(units) {
  const custom = [...new Set((units || []).map(normalizeVolumeUnit).filter(u => u && !VOLUME_DEFAULT_UNITS.includes(u)))];
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(VOLUME_UNIT_STORAGE_KEY, JSON.stringify(custom));
    }
  } catch {
    // Ignore storage quota errors cleanly
  }
  return custom;
}

export async function loadCustomVolumeUnitsFromDb(openDbFn) {
  const fromLocal = loadCustomVolumeUnitsSync();
  try {
    if (typeof indexedDB === 'undefined' || typeof openDbFn !== 'function') return fromLocal;
    const db = await openDbFn();
    try {
      const fromIdb = await new Promise((res, rej) => {
        const r = db.transaction('data').objectStore('data').get(VOLUME_UNIT_IDB_KEY);
        r.onsuccess = () => res(Array.isArray(r.result) ? r.result : []);
        r.onerror = () => rej(r.error);
      });
      const merged = [...new Set([...fromLocal, ...fromIdb].map(normalizeVolumeUnit).filter(u => u && !VOLUME_DEFAULT_UNITS.includes(u)))];
      saveCustomVolumeUnitsSync(merged);
      return merged;
    } finally {
      db.close();
    }
  } catch {
    return fromLocal;
  }
}

export async function saveCustomVolumeUnit(unitRaw, openDbFn) {
  const clean = normalizeVolumeUnit(unitRaw);
  if (!clean) throw Error('Enter a valid unit name (e.g., ML, LTR, GM, KG, MG).');
  const existing = loadCustomVolumeUnitsSync();
  if (VOLUME_DEFAULT_UNITS.includes(clean)) return { unit: clean, customUnits: existing };
  const updated = saveCustomVolumeUnitsSync([...existing, clean]);
  try {
    if (typeof indexedDB !== 'undefined' && typeof openDbFn === 'function') {
      const db = await openDbFn();
      try {
        await new Promise((res, rej) => {
          const tx = db.transaction('data', 'readwrite');
          tx.objectStore('data').put(updated, VOLUME_UNIT_IDB_KEY);
          tx.oncomplete = res;
          tx.onerror = () => rej(tx.error);
        });
      } finally {
        db.close();
      }
    }
  } catch {
    // localStorage backup already saved
  }
  return { unit: clean, customUnits: updated };
}

export function formatVolumeTag(amountRaw, unitRaw = 'ML') {
  const amt = normalizeVolumeAmount(amountRaw);
  const unit = normalizeVolumeUnit(unitRaw) || 'ML';
  if (!amt) return '';
  return `${amt} ${unit}`;
}

export function parseVolumeInput(raw, knownUnits = VOLUME_DEFAULT_UNITS, defaultUnit = 'ML') {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return { empty: true, off: false, amount: '', unit: defaultUnit, formatted: '', invalid: false, discoveredUnit: '' };
  if (isExplicitOffValue(trimmed)) return { empty: false, off: true, amount: '', unit: defaultUnit, formatted: '', invalid: false, discoveredUnit: '' };
  const upper = trimmed.toUpperCase().replace(/\s+/g, ' ');
  const m = upper.match(/^(\d+(?:\.\d+)?)\s*(?:([A-Z][A-Z0-9./\- ]{0,19}))?$/);
  if (!m) {
    return { empty: false, off: false, amount: '', unit: defaultUnit, formatted: '', invalid: true, discoveredUnit: '' };
  }
  const amount = normalizeVolumeAmount(m[1]);
  if (!amount) {
    return { empty: false, off: false, amount: '', unit: defaultUnit, formatted: '', invalid: true, discoveredUnit: '' };
  }
  const rawUnit = m[2] ? normalizeVolumeUnit(m[2]) : (normalizeVolumeUnit(defaultUnit) || 'ML');
  if (!rawUnit) {
    return { empty: false, off: false, amount: '', unit: defaultUnit, formatted: '', invalid: true, discoveredUnit: '' };
  }
  const allUnits = new Set([...VOLUME_DEFAULT_UNITS, ...(knownUnits || [])].map(normalizeVolumeUnit).filter(Boolean));
  return {
    empty: false,
    off: false,
    amount,
    unit: rawUnit,
    formatted: formatVolumeTag(amount, rawUnit),
    invalid: false,
    discoveredUnit: allUnits.has(rawUnit) ? '' : rawUnit
  };
}

export function normalizePcsExpression(raw) {
  const cleaned = String(raw ?? '').trim().replace(/\s*\+\s*/g, '+').replace(/\s+/g, '');
  if (!cleaned) return '';
  if (!/^\d{1,4}(?:\+\d{1,4})*$/.test(cleaned)) return '';
  const parts = cleaned.split('+');
  if (parts.some(p => Number(p) < 1 || Number(p) > 9999)) return '';
  return parts.map(p => String(Number(p))).join('+');
}

export function isValidPcsExpression(raw) {
  return !!normalizePcsExpression(raw);
}

export function formatPcsSetTag(raw) {
  const norm = normalizePcsExpression(raw);
  return norm ? `(${norm} PCS SET)` : '';
}

export function normalizeDoormatUnit(raw) {
  let u = String(raw ?? '').trim().toUpperCase().replace(/\s+/g, ' ');
  u = u.replace(/(?:\s*\bAPPROX\b\.?)+$/i, '').trim();
  if (!u || u.length > 20) return '';
  if (!/^[A-Z0-9./\- ]+$/.test(u)) return '';
  return u;
}

export function stripTrailingApprox(raw) {
  let s = String(raw ?? '').trim().toUpperCase().replace(/\s+/g, ' ');
  while (/(?:^|\s)APPROX\.?$/.test(s)) {
    s = s.replace(/(?:^|\s)APPROX\.?$/, '').trim();
  }
  return s;
}

export function loadCustomDoormatUnitsSync() {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(DOORMAT_UNIT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.map(normalizeDoormatUnit).filter(u => u && !DOORMAT_DEFAULT_UNITS.includes(u)))];
  } catch {
    return [];
  }
}

export function saveCustomDoormatUnitsSync(units) {
  const custom = [...new Set((units || []).map(normalizeDoormatUnit).filter(u => u && !DOORMAT_DEFAULT_UNITS.includes(u)))];
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(DOORMAT_UNIT_STORAGE_KEY, JSON.stringify(custom));
    }
  } catch {
    // Ignore storage quota errors cleanly
  }
  return custom;
}

export async function loadCustomDoormatUnitsFromDb(openDbFn) {
  const fromLocal = loadCustomDoormatUnitsSync();
  try {
    if (typeof indexedDB === 'undefined' || typeof openDbFn !== 'function') return fromLocal;
    const db = await openDbFn();
    try {
      const fromIdb = await new Promise((res, rej) => {
        const r = db.transaction('data').objectStore('data').get(DOORMAT_UNIT_IDB_KEY);
        r.onsuccess = () => res(Array.isArray(r.result) ? r.result : []);
        r.onerror = () => rej(r.error);
      });
      const merged = [...new Set([...fromLocal, ...fromIdb].map(normalizeDoormatUnit).filter(u => u && !DOORMAT_DEFAULT_UNITS.includes(u)))];
      saveCustomDoormatUnitsSync(merged);
      return merged;
    } finally {
      db.close();
    }
  } catch {
    return fromLocal;
  }
}

export async function saveCustomDoormatUnit(unitRaw, openDbFn) {
  const clean = normalizeDoormatUnit(unitRaw);
  if (!clean) throw Error('Enter a valid unit name (e.g., MM, METER, YARD).');
  const existing = loadCustomDoormatUnitsSync();
  if (DOORMAT_DEFAULT_UNITS.includes(clean)) return { unit: clean, customUnits: existing };
  const updated = saveCustomDoormatUnitsSync([...existing, clean]);
  try {
    if (typeof indexedDB !== 'undefined' && typeof openDbFn === 'function') {
      const db = await openDbFn();
      try {
        await new Promise((res, rej) => {
          const tx = db.transaction('data', 'readwrite');
          tx.objectStore('data').put(updated, DOORMAT_UNIT_IDB_KEY);
          tx.oncomplete = res;
          tx.onerror = () => rej(tx.error);
        });
      } finally {
        db.close();
      }
    }
  } catch {
    // localStorage backup already saved
  }
  return { unit: clean, customUnits: updated };
}

export function formatDoormatSize(dimsRaw, unitRaw = 'CM') {
  const unit = normalizeDoormatUnit(unitRaw);
  let dims = stripTrailingApprox(dimsRaw);
  if (!dims) return '';
  if (unit) {
    const unitEsc = unit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const trailingUnitRe = new RegExp(`(?:^|\\s)${unitEsc}$`, 'i');
    if (trailingUnitRe.test(dims)) {
      return `${dims} APPROX`;
    }
    return `${dims} ${unit} APPROX`;
  }
  return `${dims} APPROX`;
}

export function parseDoormatSize(rawSize, knownUnits = DOORMAT_DEFAULT_UNITS, savedDims = '', savedUnit = '') {
  const allUnits = [...new Set([...DOORMAT_DEFAULT_UNITS, ...(knownUnits || []), savedUnit].map(normalizeDoormatUnit).filter(Boolean))]
    .sort((a, b) => b.length - a.length);
  const explicitDims = stripTrailingApprox(savedDims);
  const explicitUnit = normalizeDoormatUnit(savedUnit);
  if (explicitDims && explicitUnit) {
    return {
      dims: explicitDims,
      unit: explicitUnit,
      legacyRaw: '',
      unparsed: false,
      formatted: formatDoormatSize(explicitDims, explicitUnit)
    };
  }
  const cleanRaw = stripTrailingApprox(rawSize);
  if (!cleanRaw) {
    return { dims: '', unit: 'CM', legacyRaw: '', unparsed: false, formatted: '' };
  }
  for (const u of allUnits) {
    const escU = u.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = cleanRaw.match(new RegExp(`^(.+?)\\s+${escU}$`, 'i'));
    if (match && match[1].trim()) {
      const dims = match[1].trim();
      return {
        dims,
        unit: u,
        legacyRaw: '',
        unparsed: false,
        formatted: formatDoormatSize(dims, u)
      };
    }
  }
  // Try detecting an ad-hoc trailing alphabetical unit after numeric dimensions (e.g. "24 X 36 MTR")
  const adhoc = cleanRaw.match(/^(.+?\d)\s+([A-Z]{2,12})$/);
  if (adhoc) {
    const dims = adhoc[1].trim();
    const u = normalizeDoormatUnit(adhoc[2]);
    if (dims && u && u !== 'APPROX') {
      return {
        dims,
        unit: u,
        discoveredUnit: !allUnits.includes(u) ? u : '',
        legacyRaw: '',
        unparsed: false,
        formatted: formatDoormatSize(dims, u)
      };
    }
  }
  return {
    dims: cleanRaw,
    unit: explicitUnit || 'CM',
    legacyRaw: String(rawSize || '').trim().toUpperCase(),
    unparsed: true,
    formatted: formatDoormatSize(cleanRaw, '')
  };
}

const GUJ_COMBINING_RE = /[\u0A81-\u0A83\u0ABC\u0ABE-\u0ACD\u0AE2-\u0AE3\u0AFA-\u0AFF\u200C\u200D\uFE00-\uFE0F]/;

export function estimateGujaratiTextWidth(text, fontSize) {
  const s = String(text ?? '');
  if (!s) return 0;
  let units = 0;
  for (const ch of s) {
    if (ch === ' ') units += 0.34;
    else if (GUJ_COMBINING_RE.test(ch)) {
      if (ch === '\u0ACD') units -= 0.05;
      else if (ch === '\u0ABE' || ch === '\u0ABF' || ch === '\u0AC0' || ch === '\u0ACB' || ch === '\u0ACC') units += 0.24;
      else units += 0.05;
    } else if (/[\u0A80-\u0AFF]/.test(ch)) units += 0.78;
    else if (/[A-Z]/.test(ch)) units += 0.68;
    else if (/[a-z0-9]/.test(ch)) units += 0.56;
    else units += 0.52;
  }
  return Math.max(0, units * fontSize);
}

export function splitGujaratiLines(text, measureFn = null, fontSize = 72) {
  const clean = String(text ?? '').trim().replace(/\s+/g, ' ').slice(0, 80);
  if (!clean) return [];
  const widthOf = s => {
    if (typeof measureFn === 'function') {
      const m = measureFn(s, fontSize);
      if (Number.isFinite(m) && m > 0) return m;
    }
    return estimateGujaratiTextWidth(s, fontSize);
  };
  const words = clean.split(' ');
  if (words.length === 1) {
    if (clean.length <= 24) return [clean];
    const mid = Math.ceil(clean.length / 2);
    return [clean.slice(0, mid), clean.slice(mid)];
  }
  let best = null;
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(' ');
    const b = words.slice(i).join(' ');
    const wa = widthOf(a);
    const wb = widthOf(b);
    const score = Math.max(wa, wb) + Math.abs(wa - wb) * 0.22;
    if (!best || score < best.score) best = { lines: [a, b], score };
  }
  return best ? best.lines : [clean];
}

export function computeGujaratiLayout(gujRaw, hasWarranty, second, measureFn = null) {
  const clean = String(gujRaw ?? '').trim().replace(/\s+/g, ' ').slice(0, 80);
  const spec = !hasWarranty && !second
    ? { baseFont: 114, singleY: 430, singleStroke: 1.6, twoFont: 76, twoYs: [376, 456], twoStroke: 1.3 }
    : !hasWarranty && second
      ? { baseFont: 102, singleY: 406, singleStroke: 1.5, twoFont: 68, twoYs: [354, 424], twoStroke: 1.2 }
      : hasWarranty && !second
        ? { baseFont: 104, singleY: 440, singleStroke: 1.5, twoFont: 70, twoYs: [386, 460], twoStroke: 1.2 }
        : { baseFont: 94, singleY: 412, singleStroke: 1.4, twoFont: 64, twoYs: [364, 432], twoStroke: 1.1 };

  const MAX_WIDTH = 926;
  const MIN_SCALE_X = 0.56;
  const measureWidth = (text, fontSize) => {
    if (!text) return 0;
    if (typeof measureFn === 'function') {
      try {
        const w = measureFn(text, fontSize);
        if (Number.isFinite(w) && w > 0) return w;
      } catch {
        // fallback to heuristic width below
      }
    }
    return estimateGujaratiTextWidth(text, fontSize);
  };

  if (!clean) {
    return {
      lines: [],
      yPositions: [spec.singleY],
      fontSize: spec.baseFont,
      scaleX: 1,
      lineScales: [],
      strokeWidth: spec.singleStroke
    };
  }

  for (const factor of [1.0, 0.94, 0.89, 0.84]) {
    const fontSize = Math.round(spec.baseFont * factor);
    const w = measureWidth(clean, fontSize);
    const rawScale = w > 0 ? MAX_WIDTH / w : 1;
    if (rawScale >= MIN_SCALE_X || !clean.includes(' ')) {
      const clampedScale = Math.min(1, Math.max(clean.includes(' ') ? MIN_SCALE_X : 0.42, rawScale));
      const scaleX = Number(clampedScale.toFixed(4));
      return {
        lines: [clean],
        yPositions: [spec.singleY],
        fontSize,
        scaleX,
        lineScales: [scaleX],
        strokeWidth: spec.singleStroke
      };
    }
  }

  const lines = splitGujaratiLines(clean, measureFn, spec.twoFont);
  let chosenFont = spec.twoFont;
  let lineScales = lines.map(() => 1);
  for (const factor of [1.0, 0.9, 0.82]) {
    const f = Math.round(spec.twoFont * factor);
    const scales = lines.map(l => {
      const w = measureWidth(l, f);
      return w > 0 ? Math.min(1, MAX_WIDTH / w) : 1;
    });
    chosenFont = f;
    lineScales = scales.map(s => Number(s.toFixed(4)));
    if (Math.min(...scales) >= MIN_SCALE_X) break;
  }

  return {
    lines,
    yPositions: lines.length === 1 ? [spec.singleY] : spec.twoYs,
    fontSize: chosenFont,
    scaleX: Math.min(...lineScales),
    lineScales,
    strokeWidth: spec.twoStroke
  };
}
