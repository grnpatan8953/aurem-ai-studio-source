/* ============================================================================
 * AUREM Phase 2 — VKF9 Manager Module (Streamlined Productivity UI)
 * ----------------------------------------------------------------------------
 * Append-only manual price-change audit record book.
 * Stores records inside existing IndexedDB `AUREM_Offline_Data` (`data` store)
 * under dedicated key: `auremVkf9RecordsV1`.
 * ============================================================================ */

import {
  VKF9_STORAGE_KEY,
  escapeHtml,
  formatDisplayDate,
  formatVkf9DateTime,
  cleanLeadingZeroCode,
  formatSpDisplay,
  lookupVkf9Product,
  searchVkf9Products,
  createVkf9Record,
  appendVkf9Record,
  updateVkf9RecordCompletion,
  updateVkf9RecordReminder,
  softDeleteVkf9Record,
  countActiveVkf9Records,
  getRecordDisplayTitle,
  filterVkf9Records
} from './vkf9_manager_helpers.js';
import {
  DEFAULT_REMINDER_TIME,
  buildReminderTimestampMs,
  formatReminderLabel,
  scheduleSharedReminder,
  cancelSharedReminder
} from './reminders.js';
import {
  ITEM_MASTER_STORAGE_KEY,
  parseItemMasterCsvRobust,
  parseItemMasterSheets,
  evaluateBelowCostChecker,
  buildBelowCostWorkbookSheets
} from './below_cost_checker.js';
import { parseXlsxAll, buildXlsxBytes } from './xlsx.js';
import { detectTextEncoding } from './core.js';
import { uint8ArrayToBase64 } from './backup.js';

const DB_NAME = 'AUREM_Offline_Data';
const STORE_NAME = 'data';
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const SEARCH_ICON_SVG = '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>';
const SCAN_ICON_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/><line x1="7" y1="8" x2="7" y2="16"/><line x1="11" y1="8" x2="11" y2="16"/><line x1="15" y1="8" x2="15" y2="16"/></svg>';
const FILTER_ICON_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></svg>';
const DOUBLE_TICK_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.5 12.5 5.5 16.5 14 7"/><path d="M8 12.5 12 16.5 22.5 6"/></svg>';
const TRASH_ICON_SVG = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>';

function openVkf9Db() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE_NAME)) {
        req.result.createObjectStore(STORE_NAME);
      }
    };
    req.onerror = () => reject(req.error || Error('Could not open AUREM IndexedDB storage.'));
    req.onsuccess = () => resolve(req.result);
  });
}

async function readVkf9RecordsFromDb() {
  const db = await openVkf9Db();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(VKF9_STORAGE_KEY);
      let records = [];
      req.onsuccess = () => { records = Array.isArray(req.result) ? req.result : []; };
      tx.oncomplete = () => resolve(records);
      tx.onerror = () => reject(tx.error || Error('Failed to read VKF9 audit records.'));
      tx.onabort = () => reject(tx.error || Error('VKF9 read transaction aborted.'));
    });
  } finally {
    db.close();
  }
}

async function writeVkf9RecordsAtomic(records) {
  const db = await openVkf9Db();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(records, VKF9_STORAGE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || Error('Failed to save VKF9 audit record.'));
      tx.onabort = () => reject(tx.error || Error('VKF9 save transaction aborted.'));
    });
  } finally {
    db.close();
  }
}

async function readItemMasterFromDb() {
  const db = await openVkf9Db();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(ITEM_MASTER_STORAGE_KEY);
      let snap = null;
      req.onsuccess = () => { snap = req.result || null; };
      tx.oncomplete = () => resolve(snap);
      tx.onerror = () => reject(tx.error || Error('Failed to read ITEM_MASTER_EXPORT.'));
      tx.onabort = () => reject(tx.error || Error('ITEM_MASTER_EXPORT read aborted.'));
    });
  } finally {
    db.close();
  }
}

async function writeItemMasterAtomic(snapshot) {
  const db = await openVkf9Db();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(snapshot, ITEM_MASTER_STORAGE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || Error('Failed to save ITEM_MASTER_EXPORT.'));
      tx.onabort = () => reject(tx.error || Error('ITEM_MASTER_EXPORT save aborted.'));
    });
  } finally {
    db.close();
  }
}

export function mountVkf9Manager({
  getContext = () => ({}),
  getOperator = () => '',
  toast = () => {}
} = {}) {
  const mount = document.getElementById('vkf9ManagerMount');
  if (!mount) return null;

  let activeSection = 'records'; // 'records' | 'below_cost'
  let activeView = 'new'; // 'new' | 'history'
  let activeDetailId = null;
  let records = [];
  let loaded = false;
  let loadError = '';
  let writeChain = Promise.resolve();

  // BELOW COST CHECKER state
  let itemMasterSnap = null;
  let itemMasterLoaded = false;
  let bccStockFilter = 'all'; // 'all' | 'hide_zero' | 'positive_only'
  let bccMainCodes = new Set(); // empty = Select All
  let bccSearch = '';
  let bccExpandedCode = '';
  let bccReviewOpen = false;
  let bccMainOpen = false;
  let bccImportStatus = '';
  let bccImportError = '';
  let bccEval = null;

  // History filters (date filter collapsed behind Filter icon)
  let historySearch = '';
  let historyDate = '';
  let historyFilterOpen = false;

  // Form draft (ONLY newSp & free-text reason are mandatory)
  const createEmptyForm = () => ({
    searchQuery: '',
    searchResults: [],
    ambiguousCandidates: [],
    productName: '',
    barcode: '',
    bansalCode: '',
    previousSp: '',
    stockSnapshotAt: '',
    stockFile: '',
    productIdentified: false,
    newSp: '',
    reasonText: '',
    notes: '',
    periodOpen: false,
    periodStart: '',
    periodEnd: '',
    reminderOpen: false,
    reminderEnabled: false,
    reminderDate: '',
    reminderTime: DEFAULT_REMINDER_TIME,
    statusNote: '',
    errorMsg: ''
  });
  let form = createEmptyForm();

  function notify(msg) {
    if (typeof toast === 'function') toast(msg);
  }

  function currentMasterState() {
    const ctx = typeof getContext === 'function' ? getContext() : {};
    return {
      master: ctx?.master || null,
      overrides: ctx?.overrides || {},
      importedAt: ctx?.importedAt || '',
      stockFile: ctx?.stockFile || ''
    };
  }

  async function ensureLoaded(force = false) {
    if (loaded && !force) return;
    try {
      records = await readVkf9RecordsFromDb();
      loaded = true;
      loadError = '';
    } catch (err) {
      loadError = err?.message || 'Offline storage unavailable.';
      notify(`VKF9 storage error: ${loadError}`);
    }
  }

  function queueSave(nextRecords) {
    writeChain = writeChain.catch(() => {}).then(() => writeVkf9RecordsAtomic(nextRecords));
    return writeChain;
  }

  function applyIdentifiedProduct(item, scannedBarcode = '') {
    const { importedAt, stockFile } = currentMasterState();
    form.productIdentified = true;
    form.productName = item.productName || '';
    form.barcode = cleanLeadingZeroCode(scannedBarcode || item.barcode || '');
    form.bansalCode = cleanLeadingZeroCode(item.code || '');
    form.previousSp = item.previousSp || '';
    form.stockSnapshotAt = importedAt ? String(importedAt) : '';
    form.stockFile = stockFile ? String(stockFile) : '';
    form.searchResults = [];
    form.ambiguousCandidates = [];
    form.errorMsg = '';
    form.statusNote = form.previousSp
      ? `Matched · Prev SP ${formatSpDisplay(form.previousSp)}`
      : 'Matched · Prev SP unavailable in Stock Report.';
    render();
  }

  function clearSelectedProduct() {
    form.productIdentified = false;
    form.productName = '';
    form.barcode = '';
    form.bansalCode = '';
    form.previousSp = '';
    form.stockSnapshotAt = '';
    form.stockFile = '';
    form.searchResults = [];
    form.ambiguousCandidates = [];
    form.statusNote = 'Product cleared.';
    render();
  }

  function handleBarcodeOrSearchLookup(raw) {
    const clean = cleanLeadingZeroCode(raw);
    if (!clean) {
      form.searchResults = [];
      form.ambiguousCandidates = [];
      render();
      return;
    }
    const { master, overrides } = currentMasterState();
    if (!master || !master.products) {
      form.barcode = clean;
      form.productIdentified = false;
      form.previousSp = '';
      form.stockSnapshotAt = '';
      form.stockFile = '';
      form.statusNote = 'Stock Report not imported. Barcode kept.';
      render();
      return;
    }

    const res = lookupVkf9Product(clean, master, overrides);
    if (res.status === 'MATCH') {
      applyIdentifiedProduct(res, clean);
      return;
    }
    if (res.status === 'AMBIGUOUS') {
      form.barcode = clean;
      form.ambiguousCandidates = res.candidates || [];
      form.searchResults = [];
      form.statusNote = 'Multiple matches. Pick one below.';
      render();
      return;
    }

    const hits = searchVkf9Products(raw, master, 15);
    if (hits.length) {
      form.searchResults = hits;
      form.ambiguousCandidates = [];
      form.statusNote = `Found ${hits.length} product(s).`;
    } else {
      form.barcode = /^\d+$/.test(clean) ? clean : form.barcode;
      form.searchResults = [];
      form.ambiguousCandidates = [];
      form.statusNote = 'No match in Stock Report. You can still save.';
    }
    render();
  }

  async function handleScanBarcodeForNew() {
    if (typeof window.auremOpenScanner !== 'function') {
      notify('Barcode scanner is unavailable on this screen.');
      return;
    }
    try {
      await window.auremOpenScanner(raw => {
        if (!raw) return;
        window.auremPlayScanSuccessSound?.();
        const clean = cleanLeadingZeroCode(raw);
        form.searchQuery = clean;
        handleBarcodeOrSearchLookup(clean);
      }, 'barcode');
    } catch (err) {
      notify(`Scanner could not open: ${err?.message || 'Camera unavailable'}`);
    }
  }

  async function handleScanBarcodeForHistory() {
    if (typeof window.auremOpenScanner !== 'function') {
      notify('Barcode scanner is unavailable on this screen.');
      return;
    }
    try {
      await window.auremOpenScanner(raw => {
        if (!raw) return;
        window.auremPlayScanSuccessSound?.();
        const clean = cleanLeadingZeroCode(raw);
        historySearch = clean;
        const input = document.getElementById('vkf9HistorySearch');
        if (input) input.value = clean;
        updateHistoryListDom();
      }, 'barcode');
    } catch (err) {
      notify(`Scanner could not open: ${err?.message || 'Camera unavailable'}`);
    }
  }

  async function handleSaveRecord() {
    const operator = typeof getOperator === 'function' ? String(getOperator() || '').trim() : '';
    const remDate = form.reminderEnabled ? (form.reminderDate || form.periodEnd || '') : '';
    if (form.reminderEnabled) {
      const ts = buildReminderTimestampMs(remDate, form.reminderTime || DEFAULT_REMINDER_TIME);
      if (!ts || ts <= Date.now()) {
        form.errorMsg = 'Choose a future closing reminder date & time, or turn it off.';
        render();
        return;
      }
    }

    const built = createVkf9Record({
      productName: form.productName,
      barcode: form.barcode,
      bansalCode: form.bansalCode,
      previousSp: form.previousSp,
      newSp: form.newSp,
      reason: form.reasonText,
      notes: form.notes,
      operator,
      stockSnapshotAt: form.stockSnapshotAt,
      stockFile: form.stockFile,
      periodStart: form.periodOpen ? form.periodStart : '',
      periodEnd: form.periodOpen ? form.periodEnd : '',
      reminderEnabled: form.reminderEnabled,
      reminderDate: remDate,
      reminderTime: form.reminderEnabled ? (form.reminderTime || DEFAULT_REMINDER_TIME) : '',
      createdAt: new Date().toISOString()
    });

    if (!built.ok) {
      form.errorMsg = built.error;
      render();
      return;
    }

    let reminderNote = '';
    if (built.record.reminderEnabled && built.record.reminderDate) {
      const ts = buildReminderTimestampMs(built.record.reminderDate, built.record.reminderTime);
      const rRes = scheduleSharedReminder({
        id: built.record.reminderId,
        module: 'vkf9',
        refId: built.record.id,
        title: `VKF9 Closing Reminder`,
        body: `${getRecordDisplayTitle(built.record)} · ${built.record.reason}`,
        triggerAtMs: ts
      });
      if (rRes.mode === 'inexact') reminderNote = ' (Inexact alarm)';
      else if (rRes.mode === 'saved_only') reminderNote = ' (Saved in app)';
      else if (rRes.notificationsEnabled === false) reminderNote = ' (Notifications off in Android)';
    }

    const nextRecords = appendVkf9Record(records, built.record);
    try {
      await queueSave(nextRecords);
      records = nextRecords;
      const savedMsg = `Saved ${getRecordDisplayTitle(built.record)} (${formatSpDisplay(built.record.newSp)})${reminderNote}.`;
      form = createEmptyForm();
      form.statusNote = savedMsg;
      notify(savedMsg);
      render();
    } catch (err) {
      form.errorMsg = err?.message || 'Could not save record to offline storage.';
      notify(`Save failed: ${form.errorMsg}`);
      render();
    }
  }

  async function handleToggleCompletion(id, kind) {
    const nextRecords = updateVkf9RecordCompletion(records, id, kind, new Date().toISOString());
    try {
      await queueSave(nextRecords);
      records = nextRecords;
      notify(kind === 'closing' ? 'Updated closing confirmation.' : 'Updated R-SOFT entry confirmation.');
      if (activeDetailId === id) render();
      else updateHistoryListDom();
    } catch (err) {
      notify(`Could not update confirmation: ${err?.message || 'Storage error'}`);
    }
  }

  async function handleUpdateReminder(id) {
    const rec = records.find(r => r.id === id);
    if (!rec) return;
    const dVal = document.getElementById('vkf9DetailRemDate')?.value || '';
    const tVal = document.getElementById('vkf9DetailRemTime')?.value || DEFAULT_REMINDER_TIME;
    const ts = buildReminderTimestampMs(dVal, tVal);
    if (!ts || ts <= Date.now()) {
      notify('Choose a future reminder date & time.');
      return;
    }
    const remId = rec.reminderId || `vkf9:${rec.id}`;
    const nextRecords = updateVkf9RecordReminder(records, id, {
      reminderEnabled: true,
      reminderDate: dVal,
      reminderTime: tVal,
      reminderId: remId
    });
    try {
      await queueSave(nextRecords);
      records = nextRecords;
      scheduleSharedReminder({
        id: remId,
        module: 'vkf9',
        refId: rec.id,
        title: 'VKF9 Closing Reminder',
        body: `${getRecordDisplayTitle(rec)} · ${rec.reason}`,
        triggerAtMs: ts
      });
      notify(`Reminder set for ${formatReminderLabel(dVal, tVal)}.`);
      render();
    } catch (err) {
      notify(`Could not save reminder: ${err?.message || 'Storage error'}`);
    }
  }

  async function handleCancelReminder(id) {
    const rec = records.find(r => r.id === id);
    if (!rec) return;
    if (rec.reminderId) cancelSharedReminder(rec.reminderId);
    const nextRecords = updateVkf9RecordReminder(records, id, { reminderEnabled: false });
    try {
      await queueSave(nextRecords);
      records = nextRecords;
      notify('Closing reminder canceled.');
      render();
    } catch (err) {
      notify(`Could not cancel reminder: ${err?.message || 'Storage error'}`);
    }
  }

  async function handleDeleteRecord(id) {
    const rec = records.find(r => r && r.id === id && !r.deleted);
    if (!rec) return;
    const title = getRecordDisplayTitle(rec);
    if (!confirm(`Delete this VKF9 record?\n\n${title}`)) return;
    if (rec.reminderId) {
      try { cancelSharedReminder(rec.reminderId); } catch {}
    }
    const nextRecords = softDeleteVkf9Record(records, id, new Date().toISOString());
    try {
      await queueSave(nextRecords);
      records = nextRecords;
      if (activeDetailId === id) activeDetailId = null;
      const activeCount = countActiveVkf9Records(records);
      const tabBtn = document.getElementById('vkf9TabHistory');
      if (tabBtn) tabBtn.textContent = `History (${activeCount})`;
      notify(`Deleted "${title}" from VKF9 History.`);
      if (activeView === 'history' && !document.getElementById('vkf9RecordDetail')) {
        updateHistoryListDom();
      } else {
        render();
      }
    } catch (err) {
      notify(`Could not delete record: ${err?.message || 'Storage error'}`);
    }
  }

  function renderNewFormHtml() {
    const { master } = currentMasterState();
    const hasMaster = !!(master && master.products && Object.keys(master.products).length);

    const candidatesHtml = form.ambiguousCandidates.length
      ? `<div class="vkf9-results">${form.ambiguousCandidates.map(c => `
          <button type="button" class="vkf9-result-btn" data-vkf9-pick-code="${escapeHtml(c.code)}">
            <strong>${escapeHtml(c.productName || c.code)}</strong>
            <span>Code: ${escapeHtml(c.code)} · Prev: ${escapeHtml(formatSpDisplay(c.previousSp))}</span>
          </button>`).join('')}</div>`
      : '';

    const searchResultsHtml = form.searchResults.length
      ? `<div class="vkf9-results" id="vkf9SearchResults">${form.searchResults.map(c => `
          <button type="button" class="vkf9-result-btn" data-vkf9-pick-code="${escapeHtml(c.code)}">
            <strong>${escapeHtml(c.productName || c.code)}</strong>
            <span>${escapeHtml(c.code)}${c.barcode ? ` · ${escapeHtml(c.barcode)}` : ''} · Prev: ${escapeHtml(formatSpDisplay(c.previousSp))}</span>
          </button>`).join('')}</div>`
      : '';

    const identifiedHtml = form.productIdentified
      ? `<div class="vkf9-selected-box" id="vkf9SelectedProduct">
          <div class="vkf9-selected-head">
            <div>
              <div class="vkf9-selected-title">${escapeHtml(form.productName || form.bansalCode || form.barcode)}</div>
              <div class="mini">${escapeHtml(form.bansalCode || '—')}${form.barcode ? ` · ${escapeHtml(form.barcode)}` : ''}</div>
            </div>
            <button type="button" class="action ghost compact-action" id="vkf9ClearProductBtn">Clear</button>
          </div>
        </div>`
      : '';

    return `
      <section class="card vkf9-compact-card">
        <div class="vkf9-top-search-row">
          <input id="vkf9ProductSearch" type="search" value="${escapeHtml(form.searchQuery)}" placeholder="Name / Barcode / CODE" autocomplete="off">
          <button type="button" class="action ghost vkf9-icon-btn" id="vkf9LookupBtn" aria-label="Search product" title="Search">${SEARCH_ICON_SVG}</button>
          <button type="button" class="action primary vkf9-icon-btn" id="vkf9ScanBtn" aria-label="Scan barcode" title="Scan barcode">${SCAN_ICON_SVG}</button>
        </div>
        ${!hasMaster ? '<div class="mini">Stock Report not imported — Prev SP optional.</div>' : ''}
        ${candidatesHtml}
        ${searchResultsHtml}
        ${identifiedHtml}

        <div class="vkf9-price-strip">
          <div class="vkf9-price-box">
            <small>Prev SP (Snapshot)</small>
            <strong id="vkf9PrevSpReadout">${escapeHtml(formatSpDisplay(form.previousSp))}</strong>
          </div>
          <div class="vkf9-price-box is-new">
            <small>New SP <span class="vkf9-req-mark">*</span></small>
            <input id="vkf9NewSp" type="text" inputmode="decimal" value="${escapeHtml(form.newSp)}" placeholder="₹ New SP" autocomplete="off">
          </div>
        </div>

        <label class="field">Reason for price change <span class="vkf9-req-mark">*</span>
          <textarea id="vkf9ReasonInput" rows="2" placeholder="Type your reason… (English / ગુજરાતી)" autocomplete="off">${escapeHtml(form.reasonText)}</textarea>
        </label>

        <div class="vkf9-opt-toggles">
          <button type="button" class="vkf9-opt-chip ${form.periodOpen ? 'active' : ''}" id="vkf9TogglePeriodBtn">+ Period</button>
          <button type="button" class="vkf9-opt-chip ${form.reminderOpen || form.reminderEnabled ? 'active' : ''}" id="vkf9ToggleReminderBtn">+ Closing Reminder</button>
        </div>

        ${form.periodOpen ? `
          <div class="vkf9-optional-box">
            <div class="input-grid">
              <label class="field">Start Date
                <input id="vkf9PeriodStart" type="date" value="${escapeHtml(form.periodStart)}">
              </label>
              <label class="field">End Date
                <input id="vkf9PeriodEnd" type="date" value="${escapeHtml(form.periodEnd)}">
              </label>
            </div>
          </div>` : ''}

        ${form.reminderOpen ? `
          <div class="vkf9-optional-box">
            <label class="vkf9-inline-check">
              <input type="checkbox" id="vkf9ReminderEnabled" ${form.reminderEnabled ? 'checked' : ''}>
              <span>Closing reminder notification</span>
            </label>
            <div class="input-grid">
              <label class="field">Date
                <input id="vkf9ReminderDate" type="date" value="${escapeHtml(form.reminderDate || form.periodEnd || '')}">
              </label>
              <label class="field">Time (suggested 21:00)
                <input id="vkf9ReminderTime" type="time" value="${escapeHtml(form.reminderTime || DEFAULT_REMINDER_TIME)}">
              </label>
            </div>
          </div>` : ''}

        ${!form.productIdentified ? `
          <details class="correction">
            <summary>Optional: Manual Product Details / Note</summary>
            <div class="input-grid" style="margin-top:8px">
              <label class="field">Product Name
                <input id="vkf9ManualName" type="text" value="${escapeHtml(form.productName)}" placeholder="Optional" autocomplete="off">
              </label>
              <label class="field">Barcode
                <input id="vkf9ManualBarcode" type="text" inputmode="numeric" value="${escapeHtml(form.barcode)}" placeholder="Leading zeros kept" autocomplete="off">
              </label>
              <label class="field">Bansal CODE
                <input id="vkf9ManualCode" type="text" inputmode="numeric" value="${escapeHtml(form.bansalCode)}" placeholder="Optional" autocomplete="off">
              </label>
              <label class="field">Note
                <input id="vkf9Notes" type="text" value="${escapeHtml(form.notes)}" placeholder="Optional" autocomplete="off">
              </label>
            </div>
          </details>` : `
          <label class="field">Note (optional)
            <input id="vkf9Notes" type="text" value="${escapeHtml(form.notes)}" placeholder="Optional note" autocomplete="off">
          </label>`}

        ${form.errorMsg ? `<div class="notice warn" id="vkf9ErrorNotice">${escapeHtml(form.errorMsg)}</div>` : ''}
        ${form.statusNote ? `<div class="notice compact-pill" id="vkf9StatusNotice">${escapeHtml(form.statusNote)}</div>` : ''}

        <div class="vkf9-btn-row">
          <button type="button" class="action primary" id="vkf9SaveRecordBtn">Save Record</button>
          <button type="button" class="action ghost" id="vkf9ClearFormBtn">Clear</button>
        </div>
      </section>
    `;
  }

  function renderRecordDetailHtml(rec) {
    const title = getRecordDisplayTitle(rec);
    const hasPeriod = !!(rec.periodStart || rec.periodEnd);
    const initDone = !!rec.initialDoneAt;
    const closeDone = !!rec.closingDoneAt;
    return `
      <section class="card vkf9-compact-card" id="vkf9RecordDetail">
        <div class="section-title">
          <h2>Record Detail</h2>
          <button type="button" class="action ghost compact-action" id="vkf9BackToHistoryBtn">← Back</button>
        </div>
        <div class="vkf9-selected-title">${escapeHtml(title)}</div>
        <div class="vkf9-price-strip">
          <div class="vkf9-price-box">
            <small>Previous SP</small>
            <strong>${escapeHtml(formatSpDisplay(rec.previousSp))}</strong>
          </div>
          <div class="vkf9-price-box is-new">
            <small>New SP</small>
            <strong>${escapeHtml(formatSpDisplay(rec.newSp))}</strong>
          </div>
        </div>
        <div class="vkf9-kv-grid">
          <div class="vkf9-kv-cell"><small>Reason</small><strong>${escapeHtml(rec.reason || '—')}</strong></div>
          <div class="vkf9-kv-cell"><small>Recorded</small><span>${escapeHtml(formatVkf9DateTime(rec.createdAt))}</span></div>
          <div class="vkf9-kv-cell"><small>Barcode</small><span>${escapeHtml(rec.barcode || '—')}</span></div>
          <div class="vkf9-kv-cell"><small>Bansal CODE</small><span>${escapeHtml(rec.bansalCode || '—')}</span></div>
          ${hasPeriod ? `<div class="vkf9-kv-cell"><small>Period</small><span>${escapeHtml(rec.periodStart ? formatDisplayDate(rec.periodStart) : '—')} → ${escapeHtml(rec.periodEnd ? formatDisplayDate(rec.periodEnd) : '—')}</span></div>` : ''}
          ${rec.operator ? `<div class="vkf9-kv-cell"><small>Operator</small><span>${escapeHtml(rec.operator)}</span></div>` : ''}
        </div>
        ${rec.notes ? `<div class="notice">${escapeHtml(rec.notes)}</div>` : ''}

        <div class="vkf9-btn-row">
          <button type="button" class="action ${initDone ? 'ghost' : 'primary'}" data-vkf9-toggle-done="${escapeHtml(rec.id)}" data-vkf9-kind="initial">
            ${initDone ? '✓✓ R-SOFT Entered' : '✓✓ Mark R-SOFT Entered'}
          </button>
          ${(hasPeriod || rec.reminderEnabled) ? `
            <button type="button" class="action ${closeDone ? 'ghost' : 'primary'}" data-vkf9-toggle-done="${escapeHtml(rec.id)}" data-vkf9-kind="closing">
              ${closeDone ? '✓✓ Closing Done' : '✓✓ Confirm Closing'}
            </button>` : ''}
        </div>

        <div class="vkf9-optional-box">
          <div class="mini"><strong>Closing Reminder</strong> ${rec.reminderEnabled && rec.reminderDate ? `· ${escapeHtml(formatReminderLabel(rec.reminderDate, rec.reminderTime || DEFAULT_REMINDER_TIME))}` : '· None'}</div>
          <div class="input-grid">
            <input id="vkf9DetailRemDate" type="date" value="${escapeHtml(rec.reminderDate || rec.periodEnd || '')}">
            <input id="vkf9DetailRemTime" type="time" value="${escapeHtml(rec.reminderTime || DEFAULT_REMINDER_TIME)}">
          </div>
          <div class="vkf9-btn-row">
            <button type="button" class="action ghost compact-action" id="vkf9SaveRemBtn">${rec.reminderEnabled ? 'Update Reminder' : 'Set Reminder'}</button>
            ${rec.reminderEnabled ? `<button type="button" class="action ghost compact-action" id="vkf9CancelRemBtn">Cancel Reminder</button>` : ''}
          </div>
        </div>

        <div class="mini">Audit values (prices, reason, date) are append-only and never altered.</div>
      </section>`;
  }

  function buildHistoryListHtml() {
    const filtered = filterVkf9Records(records, {
      search: historySearch,
      dateIso: historyDate
    });
    const listHtml = filtered.length
      ? filtered.map(rec => {
        const hasClosing = !!(rec.periodEnd || rec.reminderEnabled);
        const toggleKind = hasClosing && rec.initialDoneAt ? 'closing' : 'initial';
        const isDone = toggleKind === 'closing' ? !!rec.closingDoneAt : !!rec.initialDoneAt;
        const priceBit = `${rec.previousSp ? `${escapeHtml(formatSpDisplay(rec.previousSp))} → ` : ''}${escapeHtml(formatSpDisplay(rec.newSp))}`;
        const metaParts = [
          rec.bansalCode || rec.barcode ? escapeHtml(rec.bansalCode || rec.barcode) : '',
          escapeHtml(formatVkf9DateTime(rec.createdAt).split(' ')[0]),
          rec.reminderEnabled && rec.reminderDate ? `Rem ${escapeHtml(formatDisplayDate(rec.reminderDate))}` : ''
        ].filter(Boolean).join(' · ');

        return `
          <div class="vkf9-compact-row ${isDone ? 'is-done' : ''}">
            <button type="button" class="vkf9-row-main" data-vkf9-open-record="${escapeHtml(rec.id)}">
              <span class="vkf9-row-top">
                <span class="vkf9-row-title">${escapeHtml(getRecordDisplayTitle(rec))}</span>
                <span class="vkf9-row-price">${priceBit}</span>
              </span>
              <span class="vkf9-row-sub">${escapeHtml(rec.reason || '')}${metaParts ? ` · ${metaParts}` : ''}</span>
            </button>
            <div class="vkf9-row-actions">
              <button type="button" class="vkf9-tick-btn ${isDone ? 'is-done' : ''}" data-vkf9-toggle-done="${escapeHtml(rec.id)}" data-vkf9-kind="${toggleKind}" aria-label="${toggleKind === 'closing' ? 'Confirm closing' : 'Confirm R-SOFT entered'}" title="${toggleKind === 'closing' ? 'Closing confirmation' : 'R-SOFT entered'}">${DOUBLE_TICK_SVG}</button>
              <button type="button" class="vkf9-del-btn" data-vkf9-delete="${escapeHtml(rec.id)}" aria-label="Delete VKF9 record" title="Delete record">${TRASH_ICON_SVG}</button>
            </div>
          </div>`;
      }).join('')
      : `<div class="vkf9-empty">${countActiveVkf9Records(records) ? 'No matching VKF9 records.' : 'No VKF9 records yet.'}</div>`;
    return { filteredCount: filtered.length, html: listHtml };
  }

  /* CRITICAL FIX (Req #16): Update ONLY list, count & clear-filter button in place.
     Never replace #vkf9HistorySearch DOM node while typing so Android IME stays open! */
  function updateHistoryListDom() {
    const listEl = document.getElementById('vkf9HistoryList');
    if (!listEl) return;
    const { filteredCount, html } = buildHistoryListHtml();
    listEl.innerHTML = html;

    const totalActive = countActiveVkf9Records(records);
    const countEl = document.getElementById('vkf9HistoryCount');
    if (countEl) countEl.textContent = `${filteredCount}/${totalActive}`;
    const tabBtn = document.getElementById('vkf9TabHistory');
    if (tabBtn) tabBtn.textContent = `History (${totalActive})`;

    const clearWrap = document.getElementById('vkf9ClearFiltersWrap');
    if (clearWrap) {
      const hasFilter = !!(historySearch || historyDate);
      clearWrap.innerHTML = hasFilter
        ? '<button type="button" class="action ghost compact-action" id="vkf9ClearFiltersBtn">Clear Filters</button>'
        : '';
      document.getElementById('vkf9ClearFiltersBtn')?.addEventListener('click', () => {
        historySearch = '';
        historyDate = '';
        const s = document.getElementById('vkf9HistorySearch');
        const d = document.getElementById('vkf9HistoryDate');
        if (s) s.value = '';
        if (d) d.value = '';
        updateHistoryListDom();
      });
    }

    listEl.querySelectorAll('[data-vkf9-open-record]').forEach(btn => {
      btn.addEventListener('click', () => {
        activeDetailId = btn.dataset.vkf9OpenRecord;
        render();
      });
    });
    listEl.querySelectorAll('[data-vkf9-toggle-done]').forEach(btn => {
      btn.addEventListener('click', () => {
        handleToggleCompletion(btn.dataset.vkf9ToggleDone, btn.dataset.vkf9Kind);
      });
    });
    listEl.querySelectorAll('[data-vkf9-delete]').forEach(btn => {
      btn.addEventListener('click', () => {
        handleDeleteRecord(btn.dataset.vkf9Delete);
      });
    });
  }

  function renderHistoryHtml() {
    if (activeDetailId) {
      const rec = records.find(r => r && r.id === activeDetailId && !r.deleted);
      if (rec) return renderRecordDetailHtml(rec);
      activeDetailId = null;
    }

    const { filteredCount, html } = buildHistoryListHtml();
    const totalActive = countActiveVkf9Records(records);
    const hasFilter = !!(historySearch || historyDate);

    return `
      <section class="card vkf9-compact-card">
        <div class="section-title">
          <h2>History</h2>
          <span class="tag" id="vkf9HistoryCount">${filteredCount}/${totalActive}</span>
        </div>
        <div class="vkf9-top-search-row">
          <input id="vkf9HistorySearch" type="search" value="${escapeHtml(historySearch)}" placeholder="Name / Barcode / CODE / Reason" autocomplete="off">
          <button type="button" class="action ghost vkf9-icon-btn" id="vkf9HistoryScanBtn" aria-label="Scan barcode to search history" title="Scan to search">${SCAN_ICON_SVG}</button>
          <button type="button" class="action ${historyFilterOpen || historyDate ? 'primary' : 'ghost'} vkf9-icon-btn" id="vkf9HistoryFilterToggleBtn" aria-label="Toggle date filter" title="Date filter">${FILTER_ICON_SVG}</button>
        </div>
        <div id="vkf9HistoryFilterPanel" class="${historyFilterOpen ? '' : 'hidden'}">
          <label class="field">Filter by Date
            <input id="vkf9HistoryDate" type="date" value="${escapeHtml(historyDate)}">
          </label>
        </div>
        <div id="vkf9ClearFiltersWrap">${hasFilter ? '<button type="button" class="action ghost compact-action" id="vkf9ClearFiltersBtn">Clear Filters</button>' : ''}</div>
        <div class="vkf9-history-list" id="vkf9HistoryList">${html}</div>
      </section>`;
  }

  function currentBccMaster() {
    const ctx = (() => { try { return getContext() || {}; } catch { return {}; } })();
    if (!ctx?.master) return null;
    return { ...ctx.master, importedAt: ctx.importedAt || ctx.master.importedAt || '' };
  }

  function recomputeBcc() {
    bccEval = evaluateBelowCostChecker(currentBccMaster(), itemMasterSnap, {
      stockFilter: bccStockFilter,
      mainCodes: bccMainCodes.size ? bccMainCodes : null,
      search: bccSearch
    });
  }

  async function ensureItemMasterLoaded(force = false) {
    if (itemMasterLoaded && !force) return;
    try {
      itemMasterSnap = await readItemMasterFromDb();
      itemMasterLoaded = true;
    } catch {
      itemMasterSnap = null;
      itemMasterLoaded = true;
    }
    recomputeBcc();
  }

  async function handleImportItemMaster(file) {
    if (!file) return;
    bccImportError = '';
    bccImportStatus = 'Reading ITEM_MASTER_EXPORT…';
    render();
    try {
      const lower = String(file.name || '').toLowerCase();
      const nowIso = new Date().toISOString();
      let parsed;
      if (lower.endsWith('.xlsx')) {
        const sheets = await parseXlsxAll(file);
        parsed = parseItemMasterSheets(sheets, { fileName: file.name, nowIso });
      } else if (lower.endsWith('.csv') || lower.endsWith('.tsv') || lower.endsWith('.txt')) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const text = new TextDecoder(detectTextEncoding(bytes)).decode(bytes);
        parsed = parseItemMasterCsvRobust(text, { fileName: file.name, nowIso });
      } else {
        throw Error('Unsupported format. Use .csv, .xlsx, or .txt.');
      }
      // Save atomically; if parse or write fails, previous valid dataset remains untouched!
      await writeItemMasterAtomic(parsed);
      itemMasterSnap = parsed;
      bccMainCodes.clear();
      bccImportStatus = `Loaded ${parsed.validCount} item permission(s)${parsed.issues.length ? ` · ${parsed.issues.length} review` : ''}.`;
      bccImportError = '';
      recomputeBcc();
      toast(`ITEM_MASTER_EXPORT loaded (${parsed.validCount} items).`);
    } catch (err) {
      bccImportStatus = '';
      bccImportError = `Import failed (previous dataset kept): ${err?.message || 'Invalid file.'}`;
      toast(`Import failed: ${err?.message || 'Invalid file.'}`);
    }
    render();
  }

  function handleExportBccExcel() {
    recomputeBcc();
    if (!bccEval || bccEval.status !== 'ready' || !bccEval.exceeded.length) {
      return toast('No exceeded rows to export.');
    }
    try {
      const sheets = buildBelowCostWorkbookSheets(bccEval);
      const bytes = buildXlsxBytes(sheets);
      const fileName = `AUREM_Below_Cost_Exceeded_${new Date().toISOString().slice(0, 10)}.xlsx`;
      if (window.AUREMNative?.saveFile) {
        window.AUREMNative.saveFile(uint8ArrayToBase64(bytes), fileName, XLSX_MIME);
        toast(`Saved ${fileName}`);
      } else {
        const blob = new Blob([bytes], { type: XLSX_MIME });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1500);
        toast(`Downloaded ${fileName}`);
      }
    } catch (err) {
      toast(`Export failed: ${err?.message || 'Could not build Excel file.'}`);
    }
  }

  function formatBccStamp(isoOrMs) {
    if (!isoOrMs) return 'Not loaded';
    const dt = new Date(isoOrMs);
    if (Number.isNaN(dt.getTime())) return String(isoOrMs);
    const dd = String(dt.getDate()).padStart(2, '0');
    const mm = String(dt.getMonth() + 1).padStart(2, '0');
    const yyyy = dt.getFullYear();
    const hh = String(dt.getHours()).padStart(2, '0');
    const mi = String(dt.getMinutes()).padStart(2, '0');
    return `${dd}-${mm}-${yyyy} ${hh}:${mi}`;
  }

  function buildBccListHtml() {
    const ev = bccEval;
    if (!ev || ev.status === 'stock_required') {
      return `<div class="vkf9-empty">Import REG-STAT Stock Report in the <strong>Import</strong> tab first.</div>`;
    }
    if (ev.status === 'import_required') {
      return `<div class="vkf9-empty">Import <strong>ITEM_MASTER_EXPORT</strong> (CSV/XLSX) above to check below-cost permissions. No items are flagged until a valid file is loaded.</div>`;
    }
    if (!ev.exceeded.length) {
      return `<div class="vkf9-empty">No below-cost exceeded items match the current filters.</div>`;
    }
    const html = ev.exceeded.slice(0, 200).map(r => {
      const expanded = bccExpandedCode === r.code;
      return `
        <div class="vkf9-bcc-card ${expanded ? 'is-expanded' : ''}">
          <button type="button" class="vkf9-bcc-row-btn" data-bcc-expand="${escapeHtml(r.code)}" aria-expanded="${expanded}">
            <div class="vkf9-row-top">
              <span class="vkf9-row-title">${escapeHtml(r.name)}</span>
              <span class="vkf9-bcc-pct">${escapeHtml(r.actualPctDisplay)}% &gt; ${escapeHtml(r.allowedPctText)}%</span>
            </div>
            <div class="vkf9-row-sub">
              ${escapeHtml(r.code)} · ${escapeHtml(r.mainCode)} · Qty ${escapeHtml(r.qtyDisplay)} · Cost ₹${escapeHtml(r.cost)} · SP ₹${escapeHtml(r.sp)}
            </div>
            <div class="vkf9-bcc-src">${escapeHtml(r.permissionSource)}</div>
          </button>
          ${expanded ? `
            <div class="vkf9-bcc-detail">
              <div><span>Allowed Below Cost</span><strong>${escapeHtml(r.allowedPctText)}%</strong></div>
              <div><span>Actual Below Cost</span><strong>${escapeHtml(r.actualPctDisplay)}%</strong></div>
              <div><span>Min Permitted SP</span><strong>₹${escapeHtml(r.minPermittedSp)}</strong></div>
              <div><span>Source</span><strong>${escapeHtml(r.permissionSource)}</strong></div>
            </div>` : ''}
        </div>`;
    }).join('');
    return ev.exceeded.length > 200
      ? `${html}<div class="mini">Showing first 200 of ${ev.exceeded.length} rows. Search or export Excel for the full list.</div>`
      : html;
  }

  function updateBccListDom() {
    recomputeBcc();
    const listEl = document.getElementById('vkf9BccList');
    if (listEl) {
      listEl.innerHTML = buildBccListHtml();
      mount.querySelectorAll('[data-bcc-expand]').forEach(btn => {
        btn.addEventListener('click', () => {
          const c = btn.dataset.bccExpand;
          bccExpandedCode = bccExpandedCode === c ? '' : c;
          updateBccListDom();
        });
      });
    }
    const cnt = document.getElementById('vkf9BccExceededCount');
    if (cnt) cnt.textContent = String(bccEval?.counts?.exceeded ?? 0);
    const expBtn = document.getElementById('vkf9BccExportBtn');
    if (expBtn) expBtn.disabled = !(bccEval?.exceeded?.length > 0);
  }

  function renderBelowCostHtml() {
    recomputeBcc();
    const ev = bccEval || { status: 'import_required', counts: { exceeded: 0, review: 0 }, availableMainCodes: [], review: [] };
    const stockStamp = ev.stockTimestamp ? formatBccStamp(ev.stockTimestamp) : 'Not loaded';
    const imStamp = ev.itemMasterTimestamp ? `${ev.itemMasterFile || 'Imported'} · ${formatBccStamp(ev.itemMasterTimestamp)}` : 'Not loaded';
    const mainLabel = bccMainCodes.size ? `MAIN CODE (${bccMainCodes.size})` : 'MAIN CODE: All';

    return `
      <section class="card vkf9-compact-card" id="vkf9BelowCostSection">
        <div class="section-title">
          <h2>Below Cost Checker</h2>
          <span class="tag vkf9-bcc-badge">Exceeded: <b id="vkf9BccExceededCount">${ev.counts?.exceeded ?? 0}</b></span>
        </div>
        <div class="mini">Stock Report: <strong>${escapeHtml(stockStamp)}</strong></div>
        <div class="mini">Item Master: <strong>${escapeHtml(imStamp)}</strong></div>

        <div class="vkf9-btn-row">
          <label class="action primary vkf9-upload-btn">
            ${itemMasterSnap?.loaded ? 'Replace ITEM MASTER' : 'Import ITEM MASTER'}
            <input type="file" id="vkf9ItemMasterInput" accept=".csv,.xlsx,.tsv,.txt" hidden>
          </label>
          <button type="button" class="action ghost" id="vkf9BccExportBtn" ${(ev.exceeded?.length > 0) ? '' : 'disabled'}>Export Excel</button>
        </div>
        ${bccImportStatus ? `<div class="notice good">${escapeHtml(bccImportStatus)}</div>` : ''}
        ${bccImportError ? `<div class="notice warn">${escapeHtml(bccImportError)}</div>` : ''}

        ${ev.status === 'ready' ? `
          <div class="vkf9-opt-toggles" role="group" aria-label="Stock filter">
            <button type="button" class="vkf9-opt-chip ${bccStockFilter === 'all' ? 'active' : ''}" data-bcc-stock="all">All Stock</button>
            <button type="button" class="vkf9-opt-chip ${bccStockFilter === 'hide_zero' ? 'active' : ''}" data-bcc-stock="hide_zero">Hide Zero Stock</button>
            <button type="button" class="vkf9-opt-chip ${bccStockFilter === 'positive_only' ? 'active' : ''}" data-bcc-stock="positive_only">Positive Stock Only</button>
          </div>

          <div class="vkf9-top-search-row">
            <input id="vkf9BccSearch" type="search" value="${escapeHtml(bccSearch)}" placeholder="Search product, CODE or MAIN CODE" autocomplete="off">
            <button type="button" class="action ${bccMainCodes.size ? 'primary' : 'ghost'} compact-action" id="vkf9BccMainToggleBtn" aria-expanded="${bccMainOpen}">${escapeHtml(mainLabel)}</button>
          </div>

          ${bccMainOpen && ev.availableMainCodes.length ? `
            <div class="vkf9-optional-box">
              <div class="vkf9-bcc-main-grid">
                <button type="button" class="vkf9-opt-chip ${!bccMainCodes.size ? 'active' : ''}" id="vkf9BccMainAllBtn">Select All</button>
                ${ev.availableMainCodes.map(mc => `
                  <button type="button" class="vkf9-opt-chip ${bccMainCodes.has(mc) ? 'active' : ''}" data-bcc-main="${escapeHtml(mc)}">${escapeHtml(mc)}</button>`).join('')}
              </div>
            </div>` : ''}

          ${ev.review.length ? `
            <div class="vkf9-bcc-review-box">
              <button type="button" class="vkf9-bcc-review-toggle" id="vkf9BccReviewToggle" aria-expanded="${bccReviewOpen}">
                <span>⚠ Review (${ev.review.length})</span>
                <span>${bccReviewOpen ? '▴' : '▾'}</span>
              </button>
              ${bccReviewOpen ? `
                <div class="vkf9-bcc-review-list">
                  ${ev.review.slice(0, 80).map(w => `
                    <div class="vkf9-bcc-review-item">
                      <strong>${escapeHtml(w.name || w.code || 'Row')}</strong>
                      <span>${w.code ? `${escapeHtml(w.code)} · ` : ''}${escapeHtml(w.reason || 'Review')}</span>
                    </div>`).join('')}
                </div>` : ''}
            </div>` : ''}
        ` : ''}

        <div id="vkf9BccList" class="vkf9-history-list">${buildBccListHtml()}</div>
      </section>`;
  }

  function bindEvents() {
    mount.querySelectorAll('[data-vkf9-section]').forEach(btn => {
      btn.addEventListener('click', () => {
        activeSection = btn.dataset.vkf9Section;
        render();
      });
    });

    mount.querySelectorAll('[data-vkf9-view]').forEach(btn => {
      btn.addEventListener('click', () => {
        activeView = btn.dataset.vkf9View;
        if (activeView !== 'history') activeDetailId = null;
        render();
      });
    });

    // BELOW COST CHECKER events
    document.getElementById('vkf9ItemMasterInput')?.addEventListener('change', e => {
      const f = e.target.files?.[0];
      e.target.value = '';
      if (f) handleImportItemMaster(f);
    });
    document.getElementById('vkf9BccExportBtn')?.addEventListener('click', handleExportBccExcel);
    mount.querySelectorAll('[data-bcc-stock]').forEach(btn => {
      btn.addEventListener('click', () => {
        bccStockFilter = btn.dataset.bccStock;
        render();
      });
    });
    document.getElementById('vkf9BccSearch')?.addEventListener('input', e => {
      bccSearch = e.target.value;
      updateBccListDom();
    });
    document.getElementById('vkf9BccMainToggleBtn')?.addEventListener('click', () => {
      bccMainOpen = !bccMainOpen;
      render();
    });
    document.getElementById('vkf9BccMainAllBtn')?.addEventListener('click', () => {
      bccMainCodes.clear();
      render();
    });
    mount.querySelectorAll('[data-bcc-main]').forEach(btn => {
      btn.addEventListener('click', () => {
        const mc = btn.dataset.bccMain;
        if (bccMainCodes.has(mc)) bccMainCodes.delete(mc);
        else bccMainCodes.add(mc);
        render();
      });
    });
    document.getElementById('vkf9BccReviewToggle')?.addEventListener('click', () => {
      bccReviewOpen = !bccReviewOpen;
      render();
    });
    mount.querySelectorAll('[data-bcc-expand]').forEach(btn => {
      btn.addEventListener('click', () => {
        const c = btn.dataset.bccExpand;
        bccExpandedCode = bccExpandedCode === c ? '' : c;
        updateBccListDom();
      });
    });

    document.getElementById('vkf9ScanBtn')?.addEventListener('click', handleScanBarcodeForNew);
    document.getElementById('vkf9ProductSearch')?.addEventListener('input', e => { form.searchQuery = e.target.value; });
    document.getElementById('vkf9ProductSearch')?.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); handleBarcodeOrSearchLookup(form.searchQuery); }
    });
    document.getElementById('vkf9LookupBtn')?.addEventListener('click', () => handleBarcodeOrSearchLookup(form.searchQuery));

    mount.querySelectorAll('[data-vkf9-pick-code]').forEach(btn => {
      btn.addEventListener('click', () => {
        const code = btn.dataset.vkf9PickCode;
        const { master } = currentMasterState();
        if (!master?.products?.[code]) return;
        const res = lookupVkf9Product(code, master);
        if (res.status === 'MATCH') applyIdentifiedProduct(res, form.barcode || res.barcode);
      });
    });
    document.getElementById('vkf9ClearProductBtn')?.addEventListener('click', clearSelectedProduct);
    document.getElementById('vkf9ManualName')?.addEventListener('input', e => { form.productName = e.target.value; });
    document.getElementById('vkf9ManualBarcode')?.addEventListener('input', e => { form.barcode = e.target.value; });
    document.getElementById('vkf9ManualCode')?.addEventListener('input', e => { form.bansalCode = e.target.value; });
    document.getElementById('vkf9NewSp')?.addEventListener('input', e => { form.newSp = e.target.value; form.errorMsg = ''; });
    document.getElementById('vkf9ReasonInput')?.addEventListener('input', e => { form.reasonText = e.target.value; form.errorMsg = ''; });
    document.getElementById('vkf9Notes')?.addEventListener('input', e => { form.notes = e.target.value; });
    document.getElementById('vkf9TogglePeriodBtn')?.addEventListener('click', () => { form.periodOpen = !form.periodOpen; render(); });
    document.getElementById('vkf9ToggleReminderBtn')?.addEventListener('click', () => { form.reminderOpen = !form.reminderOpen; render(); });
    document.getElementById('vkf9PeriodStart')?.addEventListener('change', e => { form.periodStart = e.target.value; });
    document.getElementById('vkf9PeriodEnd')?.addEventListener('change', e => { form.periodEnd = e.target.value; });
    document.getElementById('vkf9ReminderEnabled')?.addEventListener('change', e => { form.reminderEnabled = !!e.target.checked; });
    document.getElementById('vkf9ReminderDate')?.addEventListener('change', e => { form.reminderDate = e.target.value; });
    document.getElementById('vkf9ReminderTime')?.addEventListener('change', e => { form.reminderTime = e.target.value || DEFAULT_REMINDER_TIME; });
    document.getElementById('vkf9SaveRecordBtn')?.addEventListener('click', handleSaveRecord);
    document.getElementById('vkf9ClearFormBtn')?.addEventListener('click', () => { form = createEmptyForm(); render(); });

    // History search updates ONLY list DOM — NEVER calls render()!
    document.getElementById('vkf9HistorySearch')?.addEventListener('input', e => {
      historySearch = e.target.value;
      updateHistoryListDom();
    });
    document.getElementById('vkf9HistoryScanBtn')?.addEventListener('click', handleScanBarcodeForHistory);
    document.getElementById('vkf9HistoryFilterToggleBtn')?.addEventListener('click', () => {
      historyFilterOpen = !historyFilterOpen;
      document.getElementById('vkf9HistoryFilterPanel')?.classList.toggle('hidden', !historyFilterOpen);
    });
    document.getElementById('vkf9HistoryDate')?.addEventListener('change', e => {
      historyDate = e.target.value;
      updateHistoryListDom();
    });
    document.getElementById('vkf9ClearFiltersBtn')?.addEventListener('click', () => {
      historySearch = '';
      historyDate = '';
      const s = document.getElementById('vkf9HistorySearch');
      const d = document.getElementById('vkf9HistoryDate');
      if (s) s.value = '';
      if (d) d.value = '';
      updateHistoryListDom();
    });

    mount.querySelectorAll('[data-vkf9-open-record]').forEach(btn => {
      btn.addEventListener('click', () => { activeDetailId = btn.dataset.vkf9OpenRecord; render(); });
    });
    mount.querySelectorAll('[data-vkf9-toggle-done]').forEach(btn => {
      btn.addEventListener('click', () => handleToggleCompletion(btn.dataset.vkf9ToggleDone, btn.dataset.vkf9Kind));
    });
    mount.querySelectorAll('[data-vkf9-delete]').forEach(btn => {
      btn.addEventListener('click', () => handleDeleteRecord(btn.dataset.vkf9Delete));
    });
    document.getElementById('vkf9BackToHistoryBtn')?.addEventListener('click', () => { activeDetailId = null; render(); });
    document.getElementById('vkf9SaveRemBtn')?.addEventListener('click', () => activeDetailId && handleUpdateReminder(activeDetailId));
    document.getElementById('vkf9CancelRemBtn')?.addEventListener('click', () => activeDetailId && handleCancelReminder(activeDetailId));
  }

  function render() {
    let bodyHtml = '';
    if (loadError) {
      bodyHtml = `<div class="card"><div class="notice warn">Offline storage unavailable: ${escapeHtml(loadError)}</div></div>`;
    } else if (activeSection === 'below_cost') {
      bodyHtml = renderBelowCostHtml();
    } else {
      bodyHtml = `
        <nav class="vkf9-subtabs" aria-label="VKF9 record views">
          <button type="button" id="vkf9TabNew" class="vkf9-subtab-btn ${activeView === 'new' ? 'active' : ''}" data-vkf9-view="new">New Record</button>
          <button type="button" id="vkf9TabHistory" class="vkf9-subtab-btn ${activeView === 'history' ? 'active' : ''}" data-vkf9-view="history">History (${countActiveVkf9Records(records)})</button>
        </nav>
        ${activeView === 'history' ? renderHistoryHtml() : renderNewFormHtml()}
      `;
    }

    mount.innerHTML = `
      <div class="vkf9-shell" id="vkf9ManagerShell">
        <section class="card vkf9-header-card">
          <div class="vkf9-header-top">
            <div>
              <div class="eyebrow">AUREM / VKF9 AUDIT</div>
              <h1>VKF9 Manager</h1>
            </div>
            <span class="vkf9-audit-pill">${activeSection === 'below_cost' ? 'Read-Only' : 'Append-Only'}</span>
          </div>
        </section>

        <nav class="vkf9-subtabs" role="tablist" aria-label="VKF9 Manager sections">
          <button type="button" role="tab" id="vkf9SecRecords" class="vkf9-subtab-btn ${activeSection === 'records' ? 'active' : ''}" data-vkf9-section="records" aria-selected="${activeSection === 'records'}">VKF9 RECORDS</button>
          <button type="button" role="tab" id="vkf9SecBelowCost" class="vkf9-subtab-btn ${activeSection === 'below_cost' ? 'active' : ''}" data-vkf9-section="below_cost" aria-selected="${activeSection === 'below_cost'}">BELOW COST CHECKER</button>
        </nav>

        ${bodyHtml}
      </div>
    `;
    bindEvents();
  }

  async function show() {
    await ensureLoaded(false);
    await ensureItemMasterLoaded(false);
    render();
  }

  async function refresh() {
    await ensureLoaded(true);
    await ensureItemMasterLoaded(true);
    render();
  }

  window.addEventListener('aurem-master-updated', () => {
    ensureItemMasterLoaded(true).then(() => {
      if (!mount.classList.contains('hidden')) render();
    }).catch(() => {});
  });

  window.auremRenderVkf9Manager = show;
  window.auremVkf9ManagerRefresh = refresh;
  window.auremSetVkf9View = view => {
    if (view === 'below_cost') {
      activeSection = 'below_cost';
      show();
    } else if (view === 'new' || view === 'history') {
      activeSection = 'records';
      activeView = view;
      if (view !== 'history') activeDetailId = null;
      show();
    }
  };

  window.auremGetVkf9Summary = async () => {
    await ensureLoaded(false);
    await ensureItemMasterLoaded(false);
    recomputeBcc();
    const activeCount = Array.isArray(records) ? records.filter(r => !r?.deleted).length : 0;
    window.auremLogEvent?.('INFO', 'vkf9', 'summary_read', { result: 'ok', detail: `records=${activeCount} master=${Boolean(itemMasterSnap)}` });
    return {
      recordsCount: activeCount,
      itemMasterLoaded: Boolean(itemMasterSnap && Array.isArray(itemMasterSnap.items) ? itemMasterSnap.items.length > 0 : itemMasterSnap),
      itemMasterCount: Number(itemMasterSnap?.itemCount || itemMasterSnap?.items?.length || 0),
      belowCost: bccEval ? {
        status: bccEval.status || 'ready',
        exceeded: Array.isArray(bccEval.exceeded) ? bccEval.exceeded.length : Number(bccEval.counts?.exceeded || 0),
        review: Array.isArray(bccEval.review) ? bccEval.review.length : Number(bccEval.counts?.review || 0)
      } : { status: 'not_loaded', exceeded: 0, review: 0 }
    };
  };

  return { show, refresh };
}
