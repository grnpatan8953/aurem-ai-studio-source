/* AUREM — CSV & Excel (.xlsx) Data Portability Module
 * Exports and imports All AUREM Data, Remembered Data, or Both in:
 *   - CSV (.csv for Remembered Data, structured .zip CSV bundle for multi-dataset)
 *   - Excel (.xlsx multi-sheet workbook with text-formatted cells preserving leading zeros & Gujarati UTF-8)
 * Preserves existing .zip V8 and legacy .json V7 backup/restore compatibility.
 */
import { createZipArchive, readZipArchive, isForbiddenSecurityKey } from './backup.js';
import { buildXlsxBytes, parseXlsxAll } from './xlsx.js';

export const PORTABILITY_FORMAT_CSV = 'csv';
export const PORTABILITY_FORMAT_XLSX = 'xlsx';
export const PORTABILITY_SCOPE_ALL = 'all';
export const PORTABILITY_SCOPE_REMEMBERED = 'remembered';
export const PORTABILITY_SCOPE_BOTH = 'both';
export const PORTABILITY_MANIFEST_TYPE = 'AUREM-DATA-PORTABILITY-V1';

const UTF8_ENC = new TextEncoder();
const UTF8_DEC = new TextDecoder('utf-8');
const UTF8_BOM = '\uFEFF';
const CHUNK_LEN = 28000; // safely below Excel's 32,767 char cell limit

function dateStamp(now = new Date()) {
  const d = now instanceof Date ? now : new Date(now);
  return d.toISOString().slice(0, 10);
}

function csvEscapeCell(val) {
  const s = String(val ?? '');
  if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

export function encodeCsv(rows) {
  const list = Array.isArray(rows) ? rows : [];
  return UTF8_BOM + list.map(r => (Array.isArray(r) ? r : []).map(csvEscapeCell).join(',')).join('\r\n') + '\r\n';
}

export function parseCsv(text) {
  const input = String(text ?? '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      if (input[i + 1] === '\n') i++;
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter(r => r.some(c => c !== ''));
}

function sanitizeSheetName(name, used = new Set()) {
  const clean = String(name || 'Sheet').replace(/[\\/*?:\[\]]/g, '_').trim().slice(0, 31) || 'Sheet';
  let candidate = clean;
  let n = 2;
  while (used.has(candidate.toLowerCase())) {
    const suffix = `_${n++}`;
    candidate = clean.slice(0, Math.max(1, 31 - suffix.length)) + suffix;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

function sanitizeBusinessSnapshot(idbRecords = {}, localPrefs = {}) {
  const safeIdb = {};
  for (const [k, v] of Object.entries(idbRecords || {})) {
    if (isForbiddenSecurityKey(k)) continue;
    safeIdb[k] = v;
  }
  const safePrefs = {};
  for (const [k, v] of Object.entries(localPrefs || {})) {
    if (isForbiddenSecurityKey(k)) continue;
    safePrefs[k] = String(v ?? '');
  }
  return { idbRecords: safeIdb, localPrefs: safePrefs };
}

function rememberedEntriesFromSource({ idbRecords = {}, verifiedRecords = null } = {}) {
  const rawMap = verifiedRecords && typeof verifiedRecords === 'object'
    ? verifiedRecords
    : (idbRecords.verified && typeof idbRecords.verified === 'object' ? idbRecords.verified : {});
  return Object.entries(rawMap).sort(([a], [b]) => String(a).localeCompare(String(b)));
}

const REMEMBERED_HEADERS = [
  'code', 'name', 'gujaratiName', 'kind', 'coreSize', 'noncoreSize',
  'noncoreKind', 'qty', 'unit', 'homeSize', 'homeDims', 'homeUnit',
  'infoVolume', 'volumeAmount', 'volumeUnit', 'infoWarranty',
  'warrantyDuration', 'warrantyUnit', 'warrantyText', 'useGujarati',
  'rack', 'category', 'auditNote', 'extraJson'
];

function buildRememberedRows(entries) {
  const rows = [REMEMBERED_HEADERS.slice()];
  const knownKeys = new Set([
    'code', 'name', 'gujaratiName', 'kind', 'coreSize', 'noncoreSize',
    'noncoreKind', 'qty', 'unit', 'homeSize', 'homeDims', 'homeUnit',
    'infoVolume', 'volumeAmount', 'volumeUnit', 'infoWarranty',
    'warrantyDuration', 'warrantyUnit', 'warrantyText', 'useGujarati',
    'rack', 'category', 'auditNote'
  ]);
  for (const [code, rec] of entries) {
    if (!rec || typeof rec !== 'object') continue;
    const extra = {};
    for (const [k, v] of Object.entries(rec)) {
      if (!knownKeys.has(k) && v !== undefined) extra[k] = v;
    }
    rows.push([
      String(code),
      String(rec.name ?? ''),
      String(rec.gujaratiName ?? ''),
      String(rec.kind ?? ''),
      String(rec.coreSize ?? ''),
      String(rec.noncoreSize ?? ''),
      String(rec.noncoreKind ?? ''),
      String(rec.qty ?? ''),
      String(rec.unit ?? ''),
      String(rec.homeSize ?? ''),
      String(rec.homeDims ?? ''),
      String(rec.homeUnit ?? ''),
      rec.infoVolume ? 'true' : '',
      String(rec.volumeAmount ?? ''),
      String(rec.volumeUnit ?? ''),
      rec.infoWarranty ? 'true' : '',
      String(rec.warrantyDuration ?? ''),
      String(rec.warrantyUnit ?? ''),
      String(rec.warrantyText ?? ''),
      rec.useGujarati ? 'true' : '',
      String(rec.rack ?? ''),
      String(rec.category ?? ''),
      String(rec.auditNote ?? ''),
      Object.keys(extra).length ? JSON.stringify(extra) : ''
    ]);
  }
  return rows;
}

function parseRememberedRows(rows) {
  if (!Array.isArray(rows) || rows.length < 2) return {};
  const header = rows[0].map(h => String(h ?? '').trim());
  const idx = name => header.indexOf(name);
  const codeIdx = idx('code') >= 0 ? idx('code') : idx('ITEM CODE');
  if (codeIdx < 0) throw Error('Missing "code" column in Remembered Data.');
  const out = {};
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    if (!Array.isArray(row)) continue;
    const code = String(row[codeIdx] ?? '').trim();
    if (!code) continue;
    const rec = { code };
    const take = (col) => {
      const i = idx(col);
      return i >= 0 ? String(row[i] ?? '') : '';
    };
    const extraRaw = take('extraJson');
    if (extraRaw) {
      try {
        const parsed = JSON.parse(extraRaw);
        if (parsed && typeof parsed === 'object') Object.assign(rec, parsed);
      } catch { /* ignore malformed extraJson */ }
    }
    const strFields = [
      'name', 'gujaratiName', 'kind', 'coreSize', 'noncoreSize', 'noncoreKind',
      'qty', 'unit', 'homeSize', 'homeDims', 'homeUnit', 'volumeAmount',
      'volumeUnit', 'warrantyDuration', 'warrantyUnit', 'warrantyText',
      'rack', 'category', 'auditNote'
    ];
    for (const f of strFields) {
      const i = idx(f);
      if (i >= 0) {
        const val = String(row[i] ?? '');
        if (val !== '') rec[f] = val;
      }
    }
    const boolFields = ['infoVolume', 'infoWarranty', 'useGujarati'];
    for (const f of boolFields) {
      const i = idx(f);
      if (i >= 0 && String(row[i] ?? '').trim().toLowerCase() === 'true') rec[f] = true;
    }
    out[code] = rec;
  }
  return out;
}

function buildEanAliasRows(idbRecords = {}) {
  const aliases = idbRecords?.eanLibrary?.aliases || idbRecords?.master?.lookups || {};
  const rows = [['ean', 'code']];
  for (const [ean, vals] of Object.entries(aliases)) {
    const arr = Array.isArray(vals) ? vals : [vals];
    for (const code of arr) {
      if (code != null && String(code).trim()) rows.push([String(ean), String(code)]);
    }
  }
  return rows;
}

function buildRegStatRows(idbRecords = {}) {
  const products = idbRecords?.master?.products || {};
  const rows = [['code', 'name', 'mrp', 'retail', 'dept', 'brand', 'barcode', 'uom', 'stock']];
  for (const [code, p] of Object.entries(products)) {
    if (!p || typeof p !== 'object') continue;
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
  return rows;
}

function buildFocusPermanentRows(idbRecords = {}) {
  const s = idbRecords?.session || {};
  const rows = [['listType', 'code']];
  for (const c of (s.focus || [])) rows.push(['focus', String(c)]);
  for (const c of (s.permanent || [])) rows.push(['permanent', String(c)]);
  for (const c of (s.nonCoreFocus || [])) rows.push(['nonCoreFocus', String(c)]);
  return rows;
}

function buildWalkBoardRows(selected = {}) {
  const rows = [['key', 'baseCode', 'name', 'size', 'style20', 'copies', 'qty', 'unit', 'mrpOverride', 'spOverride', 'manualFormat', 'isManual', 'isVariant']];
  for (const [key, ch] of Object.entries(selected || {})) {
    if (!ch || typeof ch !== 'object') continue;
    rows.push([
      String(key),
      String(ch.baseCode ?? key),
      String(ch.name ?? ''),
      String(ch.size ?? ''),
      String(ch.style20 ?? ''),
      String(ch.copies ?? ''),
      String(ch.qty ?? ''),
      String(ch.unit ?? ''),
      String(ch.mrpOverride ?? ch.mrp ?? ''),
      String(ch.spOverride ?? ch.sp ?? ''),
      String(ch.manualFormat ?? ''),
      ch.isManual ? 'true' : 'false',
      ch.isVariant ? 'true' : 'false'
    ]);
  }
  return rows;
}

function buildSimpleArrayRows(items, defaultKey = 'record') {
  const arr = Array.isArray(items) ? items : [];
  const rows = [['id', 'title', 'status', 'date', 'json']];
  for (let i = 0; i < arr.length; i++) {
    const it = arr[i];
    if (it && typeof it === 'object') {
      rows.push([
        String(it.id ?? it.code ?? `${defaultKey}_${i + 1}`),
        String(it.title ?? it.name ?? it.productName ?? it.campaignName ?? ''),
        String(it.status ?? ''),
        String(it.date ?? it.updatedAt ?? it.createdAt ?? it.startDate ?? ''),
        JSON.stringify(it)
      ]);
    } else {
      rows.push([`${defaultKey}_${i + 1}`, '', '', '', JSON.stringify(it)]);
    }
  }
  return rows;
}

function buildKeyValueRows(obj = {}) {
  const rows = [['key', 'value']];
  for (const [k, v] of Object.entries(obj || {})) {
    rows.push([String(k), typeof v === 'string' ? v : JSON.stringify(v)]);
  }
  return rows;
}

function buildLosslessRawRows(idbRecords = {}, localPrefs = {}) {
  const rows = [['kind', 'storeKey', 'chunkIndex', 'chunkTotal', 'payload']];
  for (const [k, v] of Object.entries(idbRecords || {})) {
    if (isForbiddenSecurityKey(k)) continue;
    const json = JSON.stringify(v);
    if (json === undefined) continue;
    const total = Math.max(1, Math.ceil(json.length / CHUNK_LEN));
    for (let i = 0; i < total; i++) {
      rows.push(['idb', String(k), String(i), String(total), json.slice(i * CHUNK_LEN, (i + 1) * CHUNK_LEN)]);
    }
  }
  for (const [k, v] of Object.entries(localPrefs || {})) {
    if (isForbiddenSecurityKey(k)) continue;
    const str = String(v ?? '');
    const total = Math.max(1, Math.ceil(str.length / CHUNK_LEN));
    for (let i = 0; i < total; i++) {
      rows.push(['pref', String(k), String(i), String(total), str.slice(i * CHUNK_LEN, (i + 1) * CHUNK_LEN)]);
    }
  }
  return rows;
}

function reconstructFromLosslessRawRows(rows) {
  if (!Array.isArray(rows) || rows.length < 2) return null;
  const header = rows[0].map(h => String(h ?? '').trim());
  const kIdx = header.indexOf('kind');
  const sIdx = header.indexOf('storeKey');
  const iIdx = header.indexOf('chunkIndex');
  const pIdx = header.indexOf('payload');
  if (kIdx < 0 || sIdx < 0 || iIdx < 0 || pIdx < 0) return null;

  const grouped = new Map();
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    if (!row) continue;
    const kind = String(row[kIdx] ?? '').trim();
    const key = String(row[sIdx] ?? '');
    const chunkIdx = Number(row[iIdx] ?? 0);
    const payload = String(row[pIdx] ?? '');
    if (!kind || !key || isForbiddenSecurityKey(key)) continue;
    const gk = `${kind}::${key}`;
    if (!grouped.has(gk)) grouped.set(gk, { kind, key, chunks: [] });
    grouped.get(gk).chunks.push({ idx: chunkIdx, payload });
  }

  const idbRecords = {};
  const localPrefs = {};
  for (const { kind, key, chunks } of grouped.values()) {
    chunks.sort((a, b) => a.idx - b.idx);
    const joined = chunks.map(c => c.payload).join('');
    if (kind === 'pref') {
      localPrefs[key] = joined;
    } else if (kind === 'idb') {
      try {
        idbRecords[key] = JSON.parse(joined);
      } catch {
        throw Error(`Corrupted JSON payload for store "${key}".`);
      }
    }
  }
  return { idbRecords, localPrefs };
}

export function buildPortabilityDatasets({ idbRecords = {}, localPrefs = {}, verifiedRecords = null, scope = PORTABILITY_SCOPE_ALL } = {}) {
  const safe = sanitizeBusinessSnapshot(idbRecords, localPrefs);
  const remEntries = rememberedEntriesFromSource({ idbRecords: safe.idbRecords, verifiedRecords });
  const normalizedScope = [PORTABILITY_SCOPE_REMEMBERED, PORTABILITY_SCOPE_BOTH, PORTABILITY_SCOPE_ALL].includes(scope)
    ? scope
    : PORTABILITY_SCOPE_ALL;

  const datasets = [
    { name: 'remembered_products', sheetName: 'Remembered_Products', rows: buildRememberedRows(remEntries) }
  ];

  if (normalizedScope === PORTABILITY_SCOPE_ALL || normalizedScope === PORTABILITY_SCOPE_BOTH) {
    const s = safe.idbRecords.session || {};
    const nc = safe.idbRecords.noncore || {};
    const om = safe.idbRecords.auremOfferManagerV1 || {};
    const vkf = safe.idbRecords.auremVkf9ManagerV1 || {};
    const inv = safe.idbRecords.inventory || {};

    datasets.push(
      { name: 'ean_aliases', sheetName: 'EAN_Aliases', rows: buildEanAliasRows(safe.idbRecords) },
      { name: 'reg_stat_products', sheetName: 'REG_STAT_Products', rows: buildRegStatRows(safe.idbRecords) },
      { name: 'focus_permanent', sheetName: 'Focus_Permanent', rows: buildFocusPermanentRows(safe.idbRecords) },
      { name: 'core_walk', sheetName: 'CORE_Walk', rows: buildWalkBoardRows(s.selected || {}) },
      { name: 'noncore_walk', sheetName: 'NONCORE_Walk', rows: buildWalkBoardRows(nc.selected || {}) },
      { name: 'offer_campaigns', sheetName: 'Offer_Campaigns', rows: buildSimpleArrayRows(om.campaigns || [], 'campaign') },
      { name: 'offer_tasks', sheetName: 'Offer_Tasks', rows: buildSimpleArrayRows(om.tasks || [], 'task') },
      { name: 'vkf9_records', sheetName: 'VKF9_Records', rows: buildSimpleArrayRows(vkf.records || [], 'vkf9') },
      { name: 'audit_locations', sheetName: 'Audit_Locations', rows: buildKeyValueRows({ racks: inv.racks || [], categories: inv.categories || [], items: inv.items || [] }) },
      { name: 'loose_mappings', sheetName: 'Loose_Mappings', rows: buildKeyValueRows(safe.idbRecords.auremLooseConfirmedMappings || {}) },
      { name: 'loose_prices', sheetName: 'Loose_Prices', rows: buildKeyValueRows(safe.idbRecords.auremLoosePriceMemory || {}) },
      { name: 'notebook_boards', sheetName: 'Notebook_Boards', rows: buildKeyValueRows(safe.idbRecords.auremNotebookBoards || {}) },
      { name: 'settings', sheetName: 'Settings', rows: buildKeyValueRows(safe.localPrefs) },
      { name: 'aurem_raw_records', sheetName: 'AUREM_RAW_RECORDS', rows: buildLosslessRawRows(safe.idbRecords, safe.localPrefs) }
    );
  }

  return {
    scope: normalizedScope,
    datasets,
    counts: {
      rememberedCount: remEntries.length,
      storageKeys: Object.keys(safe.idbRecords).length,
      prefKeys: Object.keys(safe.localPrefs).length
    }
  };
}

export async function exportDataAsCsv({ idbRecords = {}, localPrefs = {}, verifiedRecords = null, scope = PORTABILITY_SCOPE_ALL, now = new Date() } = {}) {
  const { scope: normalizedScope, datasets, counts } = buildPortabilityDatasets({ idbRecords, localPrefs, verifiedRecords, scope });
  const stamp = dateStamp(now);

  if (normalizedScope === PORTABILITY_SCOPE_REMEMBERED) {
    const csvText = encodeCsv(datasets[0].rows);
    return {
      bytes: UTF8_ENC.encode(csvText),
      fileName: `AUREM_REMEMBERED_DATA_${stamp}.csv`,
      mimeType: 'text/csv;charset=utf-8',
      format: PORTABILITY_FORMAT_CSV,
      scope: normalizedScope,
      counts
    };
  }

  const entries = datasets.map(ds => ({
    name: `${ds.name}.csv`,
    data: UTF8_ENC.encode(encodeCsv(ds.rows))
  }));
  const manifest = {
    type: PORTABILITY_MANIFEST_TYPE,
    format: PORTABILITY_FORMAT_CSV,
    scope: normalizedScope,
    exportedAt: (now instanceof Date ? now : new Date(now)).toISOString(),
    files: entries.map(e => e.name),
    counts
  };
  entries.push({
    name: 'manifest.json',
    data: UTF8_ENC.encode(JSON.stringify(manifest, null, 2))
  });
  const zipBytes = await createZipArchive(entries);
  return {
    bytes: zipBytes,
    fileName: `AUREM_DATA_CSV_BUNDLE_${stamp}.zip`,
    mimeType: 'application/zip',
    format: PORTABILITY_FORMAT_CSV,
    scope: normalizedScope,
    counts
  };
}

export function exportDataAsExcel({ idbRecords = {}, localPrefs = {}, verifiedRecords = null, scope = PORTABILITY_SCOPE_ALL, now = new Date() } = {}) {
  const { scope: normalizedScope, datasets, counts } = buildPortabilityDatasets({ idbRecords, localPrefs, verifiedRecords, scope });
  const stamp = dateStamp(now);
  const used = new Set();
  const sheets = datasets.map(ds => ({
    name: sanitizeSheetName(ds.sheetName, used),
    rows: ds.rows
  }));
  const xlsxBytes = buildXlsxBytes(sheets);
  const prefix = normalizedScope === PORTABILITY_SCOPE_REMEMBERED ? 'AUREM_REMEMBERED_DATA' : 'AUREM_ALL_DATA';
  return {
    bytes: xlsxBytes,
    fileName: `${prefix}_${stamp}.xlsx`,
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    format: PORTABILITY_FORMAT_XLSX,
    scope: normalizedScope,
    counts
  };
}

/**
 * Parses a Remembered Data OR Full AUREM Data import file in:
 *   - .csv (single Remembered Products CSV)
 *   - .xlsx (Excel workbook exported by AUREM)
 *   - .zip (AUREM CSV bundle ZIP — callers should route V8 Backup ZIPs to parseAndVerifyBackupBytes)
 */
export async function parsePortabilityBundle(rawBytes, fileName = '') {
  const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
  const lower = String(fileName || '').toLowerCase();

  if (lower.endsWith('.csv')) {
    const rows = parseCsv(UTF8_DEC.decode(bytes));
    const remembered = parseRememberedRows(rows);
    return {
      kind: 'remembered',
      format: 'CSV',
      remembered,
      count: Object.keys(remembered).length
    };
  }

  if (lower.endsWith('.xlsx')) {
    const fileLike = {
      name: fileName,
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
    };
    const sheets = await parseXlsxAll(fileLike);
    const rawSheet = sheets.find(s => String(s.name || '').toUpperCase() === 'AUREM_RAW_RECORDS');
    const remSheet = sheets.find(s => String(s.name || '').toUpperCase().includes('REMEMBERED'));
    const remembered = remSheet ? parseRememberedRows(remSheet.rows) : {};
    if (rawSheet) {
      const full = reconstructFromLosslessRawRows(rawSheet.rows);
      if (full) {
        return {
          kind: 'full',
          format: 'EXCEL-XLSX',
          idbRecords: full.idbRecords,
          localPrefs: full.localPrefs,
          remembered,
          count: Object.keys(full.idbRecords).length
        };
      }
    }
    if (remSheet) {
      return {
        kind: 'remembered',
        format: 'EXCEL-XLSX',
        remembered,
        count: Object.keys(remembered).length
      };
    }
    throw Error('No recognized AUREM sheets found in this Excel file.');
  }

  if (lower.endsWith('.zip')) {
    const files = await readZipArchive(bytes);
    const getEntry = name => (files instanceof Map ? files.get(name) : files?.[name]);
    const manifestEntry = getEntry('manifest.json');
    if (!manifestEntry) return null; // caller can handle as V8 backup zip
    const manifest = JSON.parse(UTF8_DEC.decode(manifestEntry));
    if (manifest?.type !== PORTABILITY_MANIFEST_TYPE) return null; // not a CSV portability bundle
    const remEntry = getEntry('remembered_products.csv');
    const remembered = remEntry ? parseRememberedRows(parseCsv(UTF8_DEC.decode(remEntry))) : {};
    const rawEntry = getEntry('aurem_raw_records.csv');
    if (rawEntry) {
      const full = reconstructFromLosslessRawRows(parseCsv(UTF8_DEC.decode(rawEntry)));
      if (full) {
        return {
          kind: 'full',
          format: 'CSV-BUNDLE-ZIP',
          createdAt: manifest.exportedAt || null,
          idbRecords: full.idbRecords,
          localPrefs: full.localPrefs,
          remembered,
          count: Object.keys(full.idbRecords).length
        };
      }
    }
    return {
      kind: 'remembered',
      format: 'CSV-BUNDLE-ZIP',
      createdAt: manifest.exportedAt || null,
      remembered,
      count: Object.keys(remembered).length
    };
  }

  throw Error('Unsupported file format. Choose .csv, .xlsx, .zip, or .json.');
}
