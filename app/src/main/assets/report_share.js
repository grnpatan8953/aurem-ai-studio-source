/* AUREM — Share Imported Reports helper
 * Stores original uploaded report files (bytes + filename + mime + timestamp)
 * in IndexedDB so they can be re-shared cleanly with another AUREM user.
 * When a report was imported before this feature existed (no cached raw bytes),
 * reconstructs an importable CSV / XLSX file from the live in-memory dataset.
 */
import { buildXlsxBytes } from './xlsx.js';
import { uint8ArrayToBase64 } from './backup.js';

export const REPORT_STORE_KEY = 'auremOriginalReportsV1';
export const REPORT_MAX_CACHE_BYTES = 20 * 1024 * 1024; // 20 MB per file

const UTF8_ENC = new TextEncoder();
const UTF8_BOM = '\uFEFF';

function csvCell(val) {
  const s = String(val ?? '');
  if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

function toCsvBytes(rows) {
  const text = UTF8_BOM + rows.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
  return UTF8_ENC.encode(text);
}

function safeFileName(name, fallback) {
  const base = String(name || '').split(/[\\/]/).pop() || '';
  const cleaned = base.replace(/[^A-Za-z0-9._ -]/g, '_').trim();
  return cleaned || fallback;
}

function openReportsDb() {
  return new Promise((res, rej) => {
    const req = indexedDB.open('AUREM_Offline_Data', 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains('data')) {
        req.result.createObjectStore('data');
      }
    };
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}

export async function loadOriginalReportFiles() {
  try {
    const db = await openReportsDb();
    try {
      const val = await new Promise((res, rej) => {
        const tx = db.transaction('data', 'readonly');
        const req = tx.objectStore('data').get(REPORT_STORE_KEY);
        req.onsuccess = () => res(req.result || {});
        req.onerror = () => rej(req.error);
      });
      return val && typeof val === 'object' ? val : {};
    } finally {
      db.close();
    }
  } catch {
    return {};
  }
}

export async function saveOriginalReportFiles(patch = {}) {
  if (!patch || typeof patch !== 'object') return false;
  const entries = Object.entries(patch).filter(([, v]) => v && typeof v === 'object');
  if (!entries.length) return false;
  const db = await openReportsDb();
  try {
    const existing = await new Promise((res, rej) => {
      const tx = db.transaction('data', 'readonly');
      const req = tx.objectStore('data').get(REPORT_STORE_KEY);
      req.onsuccess = () => res(req.result || {});
      req.onerror = () => rej(req.error);
    });
    const next = { ...(existing && typeof existing === 'object' ? existing : {}) };
    for (const [kind, rec] of entries) {
      if (rec.remove) delete next[kind];
      else next[kind] = rec;
    }
    await new Promise((res, rej) => {
      const tx = db.transaction('data', 'readwrite');
      tx.objectStore('data').put(next, REPORT_STORE_KEY);
      tx.oncomplete = res;
      tx.onerror = () => rej(tx.error);
      tx.onabort = () => rej(tx.error || Error('Report cache save aborted'));
    });
    return true;
  } finally {
    db.close();
  }
}

export async function captureReportFileRecord(kind, file) {
  if (!file) return null;
  const size = Number(file.size || 0);
  const mimeType = file.type || (String(file.name || '').toLowerCase().endsWith('.xlsx')
    ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    : 'text/csv');
  const fileName = safeFileName(file.name, `${kind}_report.csv`);
  const savedAt = new Date().toISOString();
  if (size > REPORT_MAX_CACHE_BYTES) {
    return {
      kind,
      fileName,
      mimeType,
      size,
      savedAt,
      bytes: null,
      tooLargeToCache: true
    };
  }
  const ab = await file.arrayBuffer();
  return {
    kind,
    fileName,
    mimeType,
    size: ab.byteLength,
    savedAt,
    bytes: new Uint8Array(ab),
    tooLargeToCache: false
  };
}

function reconstructRegCsv(master) {
  const products = master?.products;
  if (!products || typeof products !== 'object') return null;
  const codes = Object.keys(products);
  if (!codes.length) return null;
  const rows = [['ITEM CODE', 'ITEM NAME', 'MRP', 'RETAIL', 'DEPARTMENT', 'BRAND', 'BARCODE', 'UOM', 'CLOSING STOCK']];
  for (const code of codes) {
    const p = products[code];
    if (!p) continue;
    rows.push([
      String(p.code ?? code),
      String(p.name ?? ''),
      String(p.mrp ?? ''),
      String(p.retail ?? ''),
      String(p.dept ?? p.department ?? ''),
      String(p.brand ?? ''),
      String(p.barcode ?? p.ean ?? ''),
      String(p.uom ?? p.unit ?? ''),
      String(p.stock ?? p.closingStock ?? '')
    ]);
  }
  return toCsvBytes(rows);
}

function reconstructEanCsv(eanLibrary, master) {
  const aliases = eanLibrary?.aliases && Object.keys(eanLibrary.aliases).length
    ? eanLibrary.aliases
    : (master?.lookups || {});
  const keys = Object.keys(aliases);
  if (!keys.length) return null;
  const rows = [['EAN', 'ITEM CODE']];
  for (const ean of keys) {
    const vals = Array.isArray(aliases[ean]) ? aliases[ean] : [aliases[ean]];
    for (const code of vals) {
      if (code != null && String(code).trim()) {
        rows.push([String(ean), String(code)]);
      }
    }
  }
  return rows.length > 1 ? toCsvBytes(rows) : null;
}

function reconstructFocusXlsx(focusList, permList) {
  const f = Array.isArray(focusList) ? focusList : [];
  const p = Array.isArray(permList) ? permList : [];
  if (!f.length && !p.length) return null;
  const sheets = [];
  if (f.length) {
    sheets.push({ name: 'Focus', rows: [['ITEM CODE'], ...f.map(c => [String(c)])] });
  }
  if (p.length) {
    sheets.push({ name: 'Permanent', rows: [['ITEM CODE'], ...p.map(c => [String(c)])] });
  }
  return buildXlsxBytes(sheets);
}

function reconstructNonCoreFocusCsv(list) {
  const arr = Array.isArray(list) ? list : [];
  if (!arr.length) return null;
  return toCsvBytes([['ITEM CODE'], ...arr.map(c => [String(c)])]);
}

function coerceBytes(raw) {
  if (!raw) return null;
  if (raw instanceof Uint8Array) return raw.byteLength ? raw : null;
  if (raw instanceof ArrayBuffer) return raw.byteLength ? new Uint8Array(raw) : null;
  if (ArrayBuffer.isView(raw)) return raw.byteLength ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength) : null;
  return null;
}

/**
 * Builds the list of currently available imported reports ready to share.
 * Uses cached original bytes whenever present; falls back cleanly to reconstructed
 * importable CSV / XLSX files for reports loaded before this update.
 */
export function buildShareableReportsList({ state, eanLibrary, storedReports = {} } = {}) {
  const out = [];
  const stored = storedReports && typeof storedReports === 'object' ? storedReports : {};

  // 1. Stock Report (REG-STAT)
  const regCount = Object.keys(state?.master?.products || {}).length;
  const regRec = stored.reg;
  const regRaw = coerceBytes(regRec?.bytes);
  if (regRaw) {
    out.push({
      kind: 'reg',
      label: 'Stock Report (REG-STAT)',
      fileName: safeFileName(regRec.fileName || state?.stockFile, 'REG_STAT.csv'),
      mimeType: regRec.mimeType || 'text/csv',
      source: 'original',
      countLabel: regCount ? `${regCount.toLocaleString('en-IN')} products` : '',
      bytes: regRaw
    });
  } else if (regCount > 0) {
    const built = reconstructRegCsv(state.master);
    if (built) {
      const base = safeFileName(state?.stockFile, 'REG_STAT').replace(/\.[^.]+$/, '');
      out.push({
        kind: 'reg',
        label: 'Stock Report (REG-STAT)',
        fileName: `${base}_reconstructed.csv`,
        mimeType: 'text/csv',
        source: 'reconstructed',
        countLabel: `${regCount.toLocaleString('en-IN')} products`,
        bytes: built
      });
    }
  }

  // 2. Item EAN Library
  const aliasCount = Object.keys(eanLibrary?.aliases || {}).length || Object.keys(state?.master?.lookups || {}).length;
  const eanRec = stored.ean;
  const eanRaw = coerceBytes(eanRec?.bytes);
  if (eanRaw) {
    out.push({
      kind: 'ean',
      label: 'Item EAN Report',
      fileName: safeFileName(eanRec.fileName || eanLibrary?.sourceFile || state?.eanFile, 'ITEM_EANS.csv'),
      mimeType: eanRec.mimeType || 'text/csv',
      source: 'original',
      countLabel: aliasCount ? `${aliasCount.toLocaleString('en-IN')} aliases` : '',
      bytes: eanRaw
    });
  } else if (aliasCount > 0) {
    const built = reconstructEanCsv(eanLibrary, state?.master);
    if (built) {
      out.push({
        kind: 'ean',
        label: 'Item EAN Report',
        fileName: 'ITEM_EANS_reconstructed.csv',
        mimeType: 'text/csv',
        source: 'reconstructed',
        countLabel: `${aliasCount.toLocaleString('en-IN')} aliases`,
        bytes: built
      });
    }
  }

  // 3. Focus / Permanent Monthly Report (combined or separate)
  const focusCount = Array.isArray(state?.focus) ? state.focus.length : 0;
  const permCount = Array.isArray(state?.permanent) ? state.permanent.length : 0;
  const monthlyRec = stored.monthly;
  const monthlyRaw = coerceBytes(monthlyRec?.bytes);
  const fRec = stored.focus;
  const fRaw = coerceBytes(fRec?.bytes);
  const pRec = stored.permanent;
  const pRaw = coerceBytes(pRec?.bytes);

  if (monthlyRaw) {
    out.push({
      kind: 'monthly',
      label: 'Focus & Permanent Workbook',
      fileName: safeFileName(monthlyRec.fileName || state?.monthlyFile, 'FOCUS_PERMANENT.xlsx'),
      mimeType: monthlyRec.mimeType || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      source: 'original',
      countLabel: `${focusCount} Focus · ${permCount} Permanent`,
      bytes: monthlyRaw
    });
  } else if (fRaw || pRaw) {
    if (fRaw) {
      out.push({
        kind: 'focus',
        label: 'Focus List',
        fileName: safeFileName(fRec.fileName, 'FOCUS.csv'),
        mimeType: fRec.mimeType || 'text/csv',
        source: 'original',
        countLabel: `${focusCount} items`,
        bytes: fRaw
      });
    }
    if (pRaw) {
      out.push({
        kind: 'permanent',
        label: 'Permanent List',
        fileName: safeFileName(pRec.fileName, 'PERMANENT.csv'),
        mimeType: pRec.mimeType || 'text/csv',
        source: 'original',
        countLabel: `${permCount} items`,
        bytes: pRaw
      });
    }
  } else if (focusCount > 0 || permCount > 0) {
    const built = reconstructFocusXlsx(state?.focus, state?.permanent);
    if (built) {
      out.push({
        kind: 'monthly',
        label: 'Focus & Permanent Workbook',
        fileName: 'FOCUS_PERMANENT_reconstructed.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        source: 'reconstructed',
        countLabel: `${focusCount} Focus · ${permCount} Permanent`,
        bytes: built
      });
    }
  }

  // 4. NON-CORE Focus Report
  const ncFocusCount = Array.isArray(state?.nonCoreFocus) ? state.nonCoreFocus.length : 0;
  const ncRec = stored.nonCoreFocus;
  const ncRaw = coerceBytes(ncRec?.bytes);
  if (ncRaw) {
    out.push({
      kind: 'nonCoreFocus',
      label: 'NON-CORE Focus Report',
      fileName: safeFileName(ncRec.fileName || state?.nonCoreFocusFile, 'NONCORE_FOCUS.csv'),
      mimeType: ncRec.mimeType || 'text/csv',
      source: 'original',
      countLabel: ncFocusCount ? `${ncFocusCount.toLocaleString('en-IN')} items` : '',
      bytes: ncRaw
    });
  } else if (ncFocusCount > 0) {
    const built = reconstructNonCoreFocusCsv(state?.nonCoreFocus);
    if (built) {
      out.push({
        kind: 'nonCoreFocus',
        label: 'NON-CORE Focus Report',
        fileName: 'NONCORE_FOCUS_reconstructed.csv',
        mimeType: 'text/csv',
        source: 'reconstructed',
        countLabel: `${ncFocusCount.toLocaleString('en-IN')} items`,
        bytes: built
      });
    }
  }

  return out;
}

/**
 * Triggers Android's native share sheet (ACTION_SEND / ACTION_SEND_MULTIPLE)
 * via AUREMNative.shareMultipleFiles, or falls back to Web Share API / downloads.
 */
export async function shareReportsBundle(reports, subject = 'AUREM Imported Reports') {
  const list = Array.isArray(reports) ? reports.filter(r => r?.bytes?.byteLength) : [];
  if (!list.length) throw Error('No imported reports are currently loaded to share.');

  if (typeof window !== 'undefined' && window.AUREMNative?.shareMultipleFiles) {
    const payload = list.map(r => ({
      fileName: r.fileName,
      mimeType: r.mimeType || 'application/octet-stream',
      base64: uint8ArrayToBase64(r.bytes)
    }));
    window.AUREMNative.shareMultipleFiles(JSON.stringify(payload), subject);
    return { method: 'android-native', count: list.length };
  }

  // Browser Web Share API fallback
  if (typeof navigator !== 'undefined' && typeof navigator.canShare === 'function' && typeof File === 'function') {
    const files = list.map(r => new File([r.bytes], r.fileName, { type: r.mimeType || 'application/octet-stream' }));
    if (navigator.canShare({ files })) {
      await navigator.share({ title: subject, files });
      return { method: 'web-share', count: list.length };
    }
  }

  // Desktop/browser fallback: sequential download
  if (typeof document !== 'undefined' && typeof URL !== 'undefined') {
    for (const r of list) {
      const blob = new Blob([r.bytes], { type: r.mimeType || 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = r.fileName;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    }
    return { method: 'browser-download', count: list.length };
  }

  return { method: 'none', count: list.length };
}
