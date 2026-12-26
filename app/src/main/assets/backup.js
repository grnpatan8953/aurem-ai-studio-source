/* Complete Offline AUREM Backup & Restore (.zip + legacy V7 .json compatibility).
   Covers all IndexedDB business stores + referenced media assets + custom unit settings.
   Strictly excludes Google auth tokens, Keystore material, and Owner Control security state. */

import {
  OFFER_STORAGE_KEYS,
  mergeOfferCampaigns,
  mergeOfferTasks,
  mergeOfferImportHistory
} from './offer_manager_helpers.js';
import {
  VKF9_STORAGE_KEY,
  mergeVkf9Records
} from './vkf9_manager_helpers.js';

const DB_NAME = 'AUREM_Offline_Data';
const STORE_NAME = 'data';
export const BACKUP_FORMAT_V8 = 'AUREM-FULL-BACKUP-V8';
export const BACKUP_SCHEMA_VERSION = 8;

const BUSINESS_LOCALSTORAGE_KEYS = [
  'aurem_volume_custom_units_v1',
  'aurem_doormat_custom_units_v1'
];

const SECURITY_KEY_RE = /(?:auth|token|owner|keystore|credential|secret|lease|google[_-]?id|device[_-]?approval|aurem-mobile-id)/i;

export function isForbiddenSecurityKey(key) {
  return SECURITY_KEY_RE.test(String(key || ''));
}

export function formatBackupFilename(now = new Date()) {
  const pad = n => String(n).padStart(2, '0');
  const yyyy = now.getFullYear();
  const mm = pad(now.getMonth() + 1);
  const dd = pad(now.getDate());
  const hh = pad(now.getHours());
  const mi = pad(now.getMinutes());
  return `AUREM_FULL_BACKUP_${yyyy}-${mm}-${dd}_${hh}-${mi}.zip`;
}

// --- CRC-32 IEEE 802.3 ---
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export async function sha256Hex(bytes) {
  if (globalThis.crypto?.subtle?.digest) {
    const hashBuf = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(hashBuf), b => b.toString(16).padStart(2, '0')).join('');
  }
  throw Error('SHA-256 WebCrypto unavailable in this environment.');
}

async function compressRaw(bytes) {
  if (typeof CompressionStream === 'function') {
    try {
      const cs = new CompressionStream('deflate-raw');
      const writer = cs.writable.getWriter();
      const writePromise = writer.write(bytes).then(() => writer.close()).catch(() => {});
      const out = await new Response(cs.readable).arrayBuffer();
      await writePromise;
      const compressed = new Uint8Array(out);
      if (compressed.length < bytes.length) {
        return { method: 8, data: compressed };
      }
    } catch (_) { /* fallback to store */ }
  }
  return { method: 0, data: bytes };
}

async function decompressRaw(bytes, method) {
  if (method === 0) return bytes;
  if (method === 8) {
    if (typeof DecompressionStream !== 'function') {
      throw Error('Deflate decompression is not supported on this browser.');
    }
    const ds = new DecompressionStream('deflate-raw');
    const writer = ds.writable.getWriter();
    const writePromise = writer.write(bytes).then(() => writer.close()).catch(() => {});
    try {
      const out = await new Response(ds.readable).arrayBuffer();
      return new Uint8Array(out);
    } finally {
      await writePromise;
    }
  }
  throw Error(`Unsupported ZIP compression method: ${method}`);
}

function dosDateTime(date = new Date()) {
  const year = Math.max(1980, date.getFullYear());
  const dosDate = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  return { dosDate, dosTime };
}

export async function createZipArchive(entries) {
  // entries: [{ name: string, data: Uint8Array }]
  const enc = new TextEncoder();
  const { dosDate, dosTime } = dosDateTime();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const raw = entry.data instanceof Uint8Array ? entry.data : new Uint8Array(entry.data);
    const crc = crc32(raw);
    const { method, data: comp } = await compressRaw(raw);

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, method, true);
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, comp.length, true);
    lv.setUint32(22, raw.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, method, true);
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, comp.length, true);
    cv.setUint32(24, raw.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);

    localParts.push(local, comp);
    centralParts.push(central);
    offset += local.length + comp.length;
  }

  let cdSize = 0;
  for (const c of centralParts) cdSize += c.length;

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalLen = offset + cdSize + eocd.length;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const part of localParts) { out.set(part, pos); pos += part.length; }
  for (const part of centralParts) { out.set(part, pos); pos += part.length; }
  out.set(eocd, pos);
  return out;
}

export async function readZipArchive(zipBytes) {
  const bytes = zipBytes instanceof Uint8Array ? zipBytes : new Uint8Array(zipBytes);
  if (bytes.length < 22) throw Error('Invalid ZIP file (too small).');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Locate EOCD scanning backwards
  let eocdOffset = -1;
  const minOff = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minOff; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw Error('Invalid ZIP archive (missing End of Central Directory).');

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  if (cdOffset >= bytes.length) throw Error('Corrupted ZIP Central Directory offset.');

  const dec = new TextDecoder();
  const files = new Map();
  let ptr = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (ptr + 46 > eocdOffset || view.getUint32(ptr, true) !== 0x02014b50) {
      throw Error('Corrupted ZIP Central Directory entry.');
    }
    const method = view.getUint16(ptr + 10, true);
    const expectedCrc = view.getUint32(ptr + 16, true);
    const compSize = view.getUint32(ptr + 20, true);
    const uncompSize = view.getUint32(ptr + 24, true);
    const nameLen = view.getUint16(ptr + 28, true);
    const extraLen = view.getUint16(ptr + 30, true);
    const commentLen = view.getUint16(ptr + 32, true);
    const localOffset = view.getUint32(ptr + 42, true);
    const name = dec.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
    ptr += 46 + nameLen + extraLen + commentLen;

    if (name.includes('..') || name.startsWith('/')) {
      throw Error(`Unsafe archive path: ${name}`);
    }
    if (localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== 0x04034b50) {
      throw Error(`Corrupted ZIP local header for ${name}`);
    }
    const lNameLen = view.getUint16(localOffset + 26, true);
    const lExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > bytes.length) {
      throw Error(`Truncated ZIP entry data for ${name}`);
    }
    const compSlice = bytes.subarray(dataStart, dataEnd);
    const plain = await decompressRaw(compSlice, method);
    if (plain.length !== uncompSize) {
      throw Error(`Size mismatch for ${name}`);
    }
    if (crc32(plain) !== expectedCrc) {
      throw Error(`CRC-32 integrity check failed for ${name}`);
    }
    files.set(name, plain);
  }
  return files;
}

// --- Media asset externalization ---
function base64ToUint8Array(b64) {
  if (typeof Buffer !== 'undefined' && typeof atob !== 'function') {
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function uint8ArrayToBase64(bytes) {
  if (typeof Buffer !== 'undefined' && typeof btoa !== 'function') {
    return Buffer.from(bytes).toString('base64');
  }
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(i + chunk, bytes.length)));
  }
  return btoa(bin);
}

const MIME_TO_EXT = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/svg+xml': 'svg'
};

async function extractMediaAssets(value, assetMap) {
  if (typeof value === 'string') {
    if (value.length > 1024 && value.startsWith('data:image/')) {
      const m = value.match(/^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/i);
      if (m) {
        const mime = m[1].toLowerCase();
        const bin = base64ToUint8Array(m[2]);
        const hash = await sha256Hex(bin);
        const ext = MIME_TO_EXT[mime] || 'bin';
        const path = `assets/${hash.slice(0, 24)}.${ext}`;
        if (!assetMap.has(path)) assetMap.set(path, bin);
        return { __auremAssetRef__: path, mime };
      }
    }
    return value;
  }
  if (Array.isArray(value)) {
    const out = new Array(value.length);
    for (let i = 0; i < value.length; i++) out[i] = await extractMediaAssets(value[i], assetMap);
    return out;
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (isForbiddenSecurityKey(k)) continue;
      out[k] = await extractMediaAssets(v, assetMap);
    }
    return out;
  }
  return value;
}

function hydrateMediaAssets(value, fileMap) {
  if (Array.isArray(value)) {
    return value.map(item => hydrateMediaAssets(item, fileMap));
  }
  if (value && typeof value === 'object') {
    if (typeof value.__auremAssetRef__ === 'string' && value.mime) {
      const bin = fileMap.get(value.__auremAssetRef__);
      if (!bin) throw Error(`Missing referenced asset in backup: ${value.__auremAssetRef__}`);
      return `data:${value.mime};base64,${uint8ArrayToBase64(bin)}`;
    }
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (isForbiddenSecurityKey(k)) continue;
      out[k] = hydrateMediaAssets(v, fileMap);
    }
    return out;
  }
  return value;
}

// --- IndexedDB & LocalStorage Read / Write ---
function openAppDb() {
  return new Promise((ok, no) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => {
      if (!r.result.objectStoreNames.contains(STORE_NAME)) r.result.createObjectStore(STORE_NAME);
    };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  });
}

export async function collectAllBusinessData() {
  const db = await openAppDb();
  const idbRecords = {};
  try {
    const keys = await new Promise((ok, no) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const r = tx.objectStore(STORE_NAME).getAllKeys();
      r.onsuccess = () => ok(r.result || []);
      r.onerror = () => no(r.error);
    });
    await new Promise((ok, no) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const obj = tx.objectStore(STORE_NAME);
      for (const k of keys) {
        const keyStr = String(k);
        if (isForbiddenSecurityKey(keyStr)) continue;
        const r = obj.get(k);
        r.onsuccess = () => {
          if (r.result !== undefined) idbRecords[keyStr] = r.result;
        };
      }
      tx.oncomplete = ok;
      tx.onerror = () => no(tx.error);
    });
  } finally {
    db.close();
  }

  const localPrefs = {};
  if (typeof localStorage !== 'undefined') {
    for (const k of BUSINESS_LOCALSTORAGE_KEYS) {
      if (isForbiddenSecurityKey(k)) continue;
      const v = localStorage.getItem(k);
      if (v !== null) localPrefs[k] = v;
    }
  }
  return { idbRecords, localPrefs };
}

export function summarizeBusinessData(idbRecords = {}, localPrefs = {}) {
  const counts = {};
  if (idbRecords.session?.master?.productCount) counts.regStatProducts = idbRecords.session.master.productCount;
  else if (idbRecords.session?.master?.products) counts.regStatProducts = Object.keys(idbRecords.session.master.products).length;
  if (idbRecords.master?.aliases) counts.eanAliases = Object.keys(idbRecords.master.aliases).length;
  if (idbRecords.auremVerifiedProductsV7 && typeof idbRecords.auremVerifiedProductsV7 === 'object') {
    counts.verifiedProducts = Object.keys(idbRecords.auremVerifiedProductsV7).length;
  }
  if (idbRecords.auremAuditLocationsV7 && typeof idbRecords.auremAuditLocationsV7 === 'object') {
    counts.racks = (idbRecords.auremAuditLocationsV7.racks || []).length;
    counts.categories = (idbRecords.auremAuditLocationsV7.categories || []).length;
  }
  if (idbRecords.session?.selected) counts.coreWalkBoards = Object.keys(idbRecords.session.selected).length;
  if (idbRecords.noncore?.selected) counts.nonCoreWalkBoards = Object.keys(idbRecords.noncore.selected).length;
  if (Array.isArray(idbRecords.printHistory)) counts.corePrintHistory = idbRecords.printHistory.length;
  if (Array.isArray(idbRecords.noncoreHistory)) counts.nonCorePrintHistory = idbRecords.noncoreHistory.length;
  if (Array.isArray(idbRecords.floorWalkHistory)) counts.floorWalkHistory = idbRecords.floorWalkHistory.length;
  if (idbRecords.auremLooseConfirmedMappings) counts.looseMappings = Object.keys(idbRecords.auremLooseConfirmedMappings).length;
  if (idbRecords.auremLoosePriceMemory) counts.loosePrices = Object.keys(idbRecords.auremLoosePriceMemory).length;
  if (Array.isArray(idbRecords.auremNotebookBoards)) counts.notebookBoards = idbRecords.auremNotebookBoards.length;
  if (Array.isArray(idbRecords.auremCreativeBoards)) counts.studioDesigns = idbRecords.auremCreativeBoards.length;
  if (Array.isArray(idbRecords.auremSmartReplicas)) counts.smartReplicas = idbRecords.auremSmartReplicas.length;
  if (Array.isArray(idbRecords[OFFER_STORAGE_KEYS.campaigns])) counts.offerCampaigns = idbRecords[OFFER_STORAGE_KEYS.campaigns].length;
  if (Array.isArray(idbRecords[OFFER_STORAGE_KEYS.tasks])) counts.offerTasks = idbRecords[OFFER_STORAGE_KEYS.tasks].length;
  if (Array.isArray(idbRecords[OFFER_STORAGE_KEYS.imports])) counts.offerImports = idbRecords[OFFER_STORAGE_KEYS.imports].length;
  if (Array.isArray(idbRecords[VKF9_STORAGE_KEY])) counts.vkf9Records = idbRecords[VKF9_STORAGE_KEY].length;
  counts.storageKeys = Object.keys(idbRecords).length;
  counts.preferenceKeys = Object.keys(localPrefs).length;
  return counts;
}

export async function buildBackupZipBytes({ idbRecords, localPrefs }, { appVersion = '8.0', now = new Date() } = {}) {
  const enc = new TextEncoder();
  const assetMap = new Map();
  const zipEntries = [];
  const entryHashes = {};

  const safeIdb = {};
  for (const [key, val] of Object.entries(idbRecords || {})) {
    if (isForbiddenSecurityKey(key)) continue;
    safeIdb[key] = await extractMediaAssets(val, assetMap);
  }
  const safePrefs = {};
  for (const [key, val] of Object.entries(localPrefs || {})) {
    if (isForbiddenSecurityKey(key)) continue;
    safePrefs[key] = val;
  }

  for (const [key, val] of Object.entries(safeIdb)) {
    const entryName = `records/${encodeURIComponent(key)}.json`;
    const data = enc.encode(JSON.stringify(val));
    entryHashes[entryName] = { sha256: await sha256Hex(data), bytes: data.length, key };
    zipEntries.push({ name: entryName, data });
  }

  const prefsBytes = enc.encode(JSON.stringify(safePrefs));
  entryHashes['prefs/localStorage.json'] = { sha256: await sha256Hex(prefsBytes), bytes: prefsBytes.length };
  zipEntries.push({ name: 'prefs/localStorage.json', data: prefsBytes });

  for (const [assetPath, bin] of assetMap.entries()) {
    entryHashes[assetPath] = { sha256: await sha256Hex(bin), bytes: bin.length };
    zipEntries.push({ name: assetPath, data: bin });
  }

  const counts = summarizeBusinessData(idbRecords, safePrefs);
  counts.mediaAssets = assetMap.size;

  const manifest = {
    format: BACKUP_FORMAT_V8,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    appVersion,
    createdAt: now.toISOString(),
    counts,
    excludedSecurityKeys: [
      'Google OAuth / ID tokens',
      'Android Keystore private keys',
      'Owner Control authorization leases & device secrets',
      'Device pairing token (aurem-mobile-id)'
    ],
    entries: entryHashes
  };

  zipEntries.unshift({
    name: 'manifest.json',
    data: enc.encode(JSON.stringify(manifest, null, 2))
  });

  const zipBytes = await createZipArchive(zipEntries);
  return { zipBytes, manifest, counts };
}

export async function parseAndVerifyBackupBytes(rawBytes, fileName = '') {
  const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
  const dec = new TextDecoder();

  // Check PKZIP magic bytes 0x50 0x4B 0x03 0x04
  const looksZip = bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
  if (looksZip || /\.zip$/i.test(fileName)) {
    const fileMap = await readZipArchive(bytes);
    const manifestBytes = fileMap.get('manifest.json');
    if (!manifestBytes) throw Error('Backup ZIP is missing manifest.json');
    const manifest = JSON.parse(dec.decode(manifestBytes));
    if (manifest.format !== BACKUP_FORMAT_V8) {
      throw Error(`Unsupported backup archive format: ${manifest.format || 'unknown'}`);
    }
    if (typeof manifest.schemaVersion !== 'number' || manifest.schemaVersion > BACKUP_SCHEMA_VERSION) {
      throw Error(`Backup schema v${manifest.schemaVersion} is newer than this app supports.`);
    }
    if (!manifest.entries || typeof manifest.entries !== 'object') {
      throw Error('Backup manifest is missing integrity table.');
    }

    // Verify SHA-256 of EVERY manifest entry before decoding or touching DB
    for (const [entryName, meta] of Object.entries(manifest.entries)) {
      const content = fileMap.get(entryName);
      if (!content) throw Error(`Missing backup entry: ${entryName}`);
      if (meta.bytes !== undefined && content.length !== meta.bytes) {
        throw Error(`Byte size mismatch for ${entryName}`);
      }
      const actualHash = await sha256Hex(content);
      if (actualHash !== meta.sha256) {
        throw Error(`Integrity verification failed (SHA-256 mismatch) for ${entryName}`);
      }
    }

    const idbRecords = {};
    let localPrefs = {};
    for (const [entryName, meta] of Object.entries(manifest.entries)) {
      if (entryName.startsWith('records/') && entryName.endsWith('.json')) {
        const key = meta.key || decodeURIComponent(entryName.slice('records/'.length, -'.json'.length));
        if (isForbiddenSecurityKey(key)) continue;
        const parsed = JSON.parse(dec.decode(fileMap.get(entryName)));
        idbRecords[key] = hydrateMediaAssets(parsed, fileMap);
      } else if (entryName === 'prefs/localStorage.json') {
        const rawPrefs = JSON.parse(dec.decode(fileMap.get(entryName)));
        for (const [pk, pv] of Object.entries(rawPrefs || {})) {
          if (!isForbiddenSecurityKey(pk)) localPrefs[pk] = String(pv);
        }
      }
    }

    return {
      format: manifest.format,
      schemaVersion: manifest.schemaVersion,
      createdAt: manifest.createdAt,
      counts: summarizeBusinessData(idbRecords, localPrefs),
      idbRecords,
      localPrefs
    };
  }

  // Backward-compatible legacy V7 JSON backup
  const doc = JSON.parse(dec.decode(bytes));
  if (doc?.format === 'AUREM-FULL-BACKUP-V7' && doc.records && typeof doc.records === 'object' && !Array.isArray(doc.records)) {
    const idbRecords = {};
    for (const [k, v] of Object.entries(doc.records)) {
      if (!isForbiddenSecurityKey(k)) idbRecords[k] = v;
    }
    return {
      format: 'AUREM-FULL-BACKUP-V7',
      schemaVersion: 7,
      createdAt: doc.date || '',
      counts: summarizeBusinessData(idbRecords, {}),
      idbRecords,
      localPrefs: {}
    };
  }

  throw Error('Unsupported backup file. Choose an AUREM .zip backup or legacy V7 .json backup.');
}

function mergeArrayByKey(existing, incoming, keyFn) {
  const cur = Array.isArray(existing) ? existing : [];
  const inc = Array.isArray(incoming) ? incoming : [];
  const map = new Map();
  cur.forEach((item, idx) => map.set(keyFn(item, `cur-${idx}`), item));
  inc.forEach((item, idx) => map.set(keyFn(item, `inc-${idx}`), item));
  return Array.from(map.values());
}

export function mergeRecordValue(key, existingVal, incomingVal) {
  if (existingVal === undefined || existingVal === null) return incomingVal;
  if (key === 'auremVerifiedProductsV7' || key === 'auremLoosePriceMemory' || key === 'auremLooseConfirmedMappings') {
    const out = { ...(existingVal || {}) };
    for (const [entryKey, inc] of Object.entries(incomingVal || {})) {
      const cur = out[entryKey];
      const curTs = Number(cur?.updatedAt || cur?.verifiedAt || 0);
      const incTs = Number(inc?.updatedAt || inc?.verifiedAt || 0);
      if (!cur || incTs >= curTs) out[entryKey] = inc;
    }
    return out;
  }
  if (key === 'auremAuditLocationsV7') {
    const racks = Array.from(new Set([...(existingVal?.racks || []), ...(incomingVal?.racks || [])]));
    const categories = Array.from(new Set([...(existingVal?.categories || []), ...(incomingVal?.categories || [])]));
    return { racks, categories };
  }
  if (key === 'auremSmartReplicas' || key === 'auremNotebookBoards' || key === 'auremCreativeBoards') {
    return mergeArrayByKey(existingVal, incomingVal, (x, fb) => String(x?.id || x?.savedAt || fb));
  }
  if (key === OFFER_STORAGE_KEYS.campaigns) {
    return mergeOfferCampaigns(existingVal, incomingVal);
  }
  if (key === OFFER_STORAGE_KEYS.tasks) {
    return mergeOfferTasks(existingVal, incomingVal);
  }
  if (key === OFFER_STORAGE_KEYS.imports) {
    return mergeOfferImportHistory(existingVal, incomingVal);
  }
  if (key === VKF9_STORAGE_KEY) {
    return mergeVkf9Records(existingVal, incomingVal);
  }
  if (key === 'floorWalkHistory') {
    return mergeArrayByKey(existingVal, incomingVal, (x, fb) => String(x?.sessionId || x?.completedAt || fb));
  }
  if (key === 'printHistory' || key === 'noncoreHistory') {
    return mergeArrayByKey(existingVal, incomingVal, (x, fb) => String(x?.at || fb)).slice(0, 100);
  }
  if (key === 'session' && typeof existingVal === 'object' && typeof incomingVal === 'object') {
    return {
      ...existingVal,
      ...incomingVal,
      master: incomingVal.master || existingVal.master,
      selected: { ...(existingVal.selected || {}), ...(incomingVal.selected || {}) },
      overrides: { ...(existingVal.overrides || {}), ...(incomingVal.overrides || {}) },
      nameOverrides: { ...(existingVal.nameOverrides || {}), ...(incomingVal.nameOverrides || {}) },
      focus: Array.from(new Set([...(existingVal.focus || []), ...(incomingVal.focus || [])])),
      permanent: Array.from(new Set([...(existingVal.permanent || []), ...(incomingVal.permanent || [])])),
      nonCoreFocus: Array.from(new Set([...(existingVal.nonCoreFocus || []), ...(incomingVal.nonCoreFocus || [])]))
    };
  }
  if (key === 'noncore' && typeof existingVal === 'object' && typeof incomingVal === 'object') {
    return {
      ...existingVal,
      ...incomingVal,
      selected: { ...(existingVal.selected || {}), ...(incomingVal.selected || {}) },
      pending: { ...(existingVal.pending || {}), ...(incomingVal.pending || {}) }
    };
  }
  if (key === 'master' && typeof existingVal === 'object' && typeof incomingVal === 'object') {
    return {
      ...existingVal,
      ...incomingVal,
      aliases: { ...(existingVal.aliases || {}), ...(incomingVal.aliases || {}) }
    };
  }
  return incomingVal;
}

export async function applyVerifiedRestore(parsedBackup, mode = 'replace') {
  const { idbRecords, localPrefs } = parsedBackup;
  const snapshot = await collectAllBusinessData();
  const db = await openAppDb();

  try {
    const finalRecords = {};
    for (const [k, v] of Object.entries(idbRecords || {})) {
      if (isForbiddenSecurityKey(k)) continue;
      finalRecords[k] = mode === 'merge' ? mergeRecordValue(k, snapshot.idbRecords[k], v) : v;
    }

    await new Promise((ok, no) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const obj = tx.objectStore(STORE_NAME);
      if (mode === 'replace') {
        for (const existingKey of Object.keys(snapshot.idbRecords)) {
          if (!isForbiddenSecurityKey(existingKey) && !(existingKey in finalRecords)) {
            obj.delete(existingKey);
          }
        }
      }
      for (const [k, v] of Object.entries(finalRecords)) {
        obj.put(structuredClone(v), k);
      }
      tx.oncomplete = ok;
      tx.onerror = () => no(tx.error);
      tx.onabort = () => no(tx.error || Error('Transaction aborted during restore.'));
    });

    if (typeof localStorage !== 'undefined') {
      for (const k of BUSINESS_LOCALSTORAGE_KEYS) {
        if (isForbiddenSecurityKey(k)) continue;
        if (k in (localPrefs || {})) {
          if (mode === 'merge') {
            try {
              const curArr = JSON.parse(localStorage.getItem(k) || '[]');
              const incArr = JSON.parse(localPrefs[k] || '[]');
              if (Array.isArray(curArr) && Array.isArray(incArr)) {
                localStorage.setItem(k, JSON.stringify(Array.from(new Set([...curArr, ...incArr]))));
                continue;
              }
            } catch (_) { /* fall through */ }
          }
          localStorage.setItem(k, localPrefs[k]);
        } else if (mode === 'replace') {
          localStorage.removeItem(k);
        }
      }
    }

    return {
      restoredKeys: Object.keys(finalRecords).length,
      counts: summarizeBusinessData(finalRecords, localPrefs)
    };
  } catch (err) {
    // Rollback to pre-restore snapshot so failed restore leaves zero half-written state
    try {
      await new Promise((ok, no) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const obj = tx.objectStore(STORE_NAME);
        for (const k of Object.keys(idbRecords || {})) {
          if (!isForbiddenSecurityKey(k) && !(k in snapshot.idbRecords)) obj.delete(k);
        }
        for (const [k, v] of Object.entries(snapshot.idbRecords)) {
          if (!isForbiddenSecurityKey(k)) obj.put(structuredClone(v), k);
        }
        tx.oncomplete = ok;
        tx.onerror = () => no(tx.error);
      });
    } catch (_) { /* best effort rollback */ }
    throw err;
  } finally {
    db.close();
  }
}
