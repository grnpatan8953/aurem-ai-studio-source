/* ============================================================================
 * AUREM Phase 2 — VKF9 Manager Module (Isolated from app.js)
 * ----------------------------------------------------------------------------
 * Append-only manual price-change audit record book.
 * Stores records inside existing IndexedDB `AUREM_Offline_Data` (`data` store)
 * under dedicated key: `auremVkf9RecordsV1`.
 * Reuses existing barcode scanner (`window.auremOpenScanner`), REG-STAT master
 * (`master.products[code].retail`), and Backup/Restore (`backup.js`).
 * ============================================================================ */

import {
  VKF9_STORAGE_KEY,
  VKF9_REASONS,
  escapeHtml,
  formatDisplayDate,
  formatVkf9DateTime,
  cleanLeadingZeroCode,
  formatSpDisplay,
  lookupVkf9Product,
  searchVkf9Products,
  createVkf9Record,
  appendVkf9Record,
  getRecordDisplayTitle,
  filterVkf9Records
} from './vkf9_manager_helpers.js';

const DB_NAME = 'AUREM_Offline_Data';
const STORE_NAME = 'data';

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

export function mountVkf9Manager({
  getContext = () => ({}),
  getOperator = () => '',
  toast = () => {}
} = {}) {
  const mount = document.getElementById('vkf9ManagerMount');
  if (!mount) return null;

  let activeView = 'new'; // 'new' | 'history'
  let activeDetailId = null;
  let records = [];
  let loaded = false;
  let loadError = '';
  let writeChain = Promise.resolve();

  // History filters
  let historySearch = '';
  let historyReason = 'all';
  let historyDate = '';

  // Form draft (ONLY newSp & reason are mandatory)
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
    selectedReason: VKF9_REASONS[0],
    customReason: '',
    notes: '',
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
      ? `Product matched. Previous SP (${formatSpDisplay(form.previousSp)}) captured from Stock Report.`
      : 'Product matched, but Previous SP is unavailable in the imported Stock Report. You can still save.';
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
    form.statusNote = 'Product cleared. You can save a record without identifying a product.';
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
      // Never block when Stock Report is not loaded — preserve barcode as optional field
      form.barcode = clean;
      form.productIdentified = false;
      form.previousSp = '';
      form.stockSnapshotAt = '';
      form.stockFile = '';
      form.statusNote = 'Stock Report not imported. Barcode kept (Previous SP unavailable). You can still enter New SP & Reason to save.';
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
      form.statusNote = 'Multiple products match this barcode. Pick one below or continue without selecting.';
      render();
      return;
    }

    // Fallback to text search for product name / partial code
    const hits = searchVkf9Products(raw, master, 15);
    if (hits.length) {
      form.searchResults = hits;
      form.ambiguousCandidates = [];
      form.statusNote = `Found ${hits.length} matching product(s). Tap one to attach (optional).`;
    } else {
      form.barcode = /^\d+$/.test(clean) ? clean : form.barcode;
      form.searchResults = [];
      form.ambiguousCandidates = [];
      form.statusNote = 'No matching product found in Stock Report. You can still save using New SP & Reason.';
    }
    render();
  }

  async function handleScanBarcode() {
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

  async function handleSaveRecord() {
    const operator = typeof getOperator === 'function' ? String(getOperator() || '').trim() : '';
    const built = createVkf9Record({
      productName: form.productName,
      barcode: form.barcode,
      bansalCode: form.bansalCode,
      previousSp: form.previousSp,
      newSp: form.newSp,
      selectedReason: form.selectedReason,
      customReason: form.customReason,
      notes: form.notes,
      operator,
      stockSnapshotAt: form.stockSnapshotAt,
      stockFile: form.stockFile,
      createdAt: new Date().toISOString()
    });

    if (!built.ok) {
      form.errorMsg = built.error;
      render();
      return;
    }

    const nextRecords = appendVkf9Record(records, built.record);
    try {
      await queueSave(nextRecords);
      records = nextRecords;
      const savedTitle = getRecordDisplayTitle(built.record);
      const savedMsg = `Saved VKF9 record for ${savedTitle} (New SP ${formatSpDisplay(built.record.newSp)}). Now update R-SOFT manually.`;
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

  function renderNewFormHtml() {
    const { master, importedAt } = currentMasterState();
    const hasMaster = !!(master && master.products && Object.keys(master.products).length);
    const showCustomReason = form.selectedReason === 'Other';

    const candidatesHtml = form.ambiguousCandidates.length
      ? `
        <div class="vkf9-results">
          ${form.ambiguousCandidates.map(c => `
            <button type="button" class="vkf9-result-btn" data-vkf9-pick-code="${escapeHtml(c.code)}">
              <strong>${escapeHtml(c.productName || c.code)}</strong>
              <span>Code: ${escapeHtml(c.code)} · Previous SP: ${escapeHtml(formatSpDisplay(c.previousSp))}</span>
            </button>`).join('')}
        </div>`
      : '';

    const searchResultsHtml = form.searchResults.length
      ? `
        <div class="vkf9-results" id="vkf9SearchResults">
          ${form.searchResults.map(c => `
            <button type="button" class="vkf9-result-btn" data-vkf9-pick-code="${escapeHtml(c.code)}">
              <strong>${escapeHtml(c.productName || c.code)}</strong>
              <span>Code: ${escapeHtml(c.code)}${c.barcode ? ` · Barcode: ${escapeHtml(c.barcode)}` : ''} · Previous SP: ${escapeHtml(formatSpDisplay(c.previousSp))}</span>
            </button>`).join('')}
        </div>`
      : '';

    const identifiedHtml = form.productIdentified
      ? `
        <div class="vkf9-selected-box" id="vkf9SelectedProduct">
          <div class="vkf9-selected-head">
            <div>
              <div class="mini">Identified Product (optional)</div>
              <div class="vkf9-selected-title">${escapeHtml(form.productName || form.bansalCode || form.barcode)}</div>
            </div>
            <button type="button" class="action ghost compact-action" id="vkf9ClearProductBtn">Clear Product</button>
          </div>
          <div class="vkf9-kv-grid">
            <div class="vkf9-kv-cell"><small>Bansal CODE</small><span>${escapeHtml(form.bansalCode || '—')}</span></div>
            <div class="vkf9-kv-cell"><small>Barcode</small><span>${escapeHtml(form.barcode || '—')}</span></div>
            <div class="vkf9-kv-cell"><small>Previous SP (snapshot)</small><strong>${escapeHtml(formatSpDisplay(form.previousSp))}</strong></div>
            <div class="vkf9-kv-cell"><small>Stock Report Date</small><span>${escapeHtml(form.stockSnapshotAt ? formatVkf9DateTime(form.stockSnapshotAt) : 'Not recorded')}</span></div>
          </div>
        </div>`
      : '';

    return `
      <section class="card">
        <div class="section-title">
          <h2>New Price Change Record</h2>
          <span class="tag">${hasMaster ? 'Stock Loaded' : 'Optional Lookup'}</span>
        </div>
        <p class="vkf9-note">Only <strong>New SP</strong> and <strong>Reason</strong> are mandatory. You can save even without scanning or identifying a product.</p>

        <div class="vkf9-btn-row">
          <button type="button" class="action primary" id="vkf9ScanBtn">Scan Barcode (Optional)</button>
        </div>

        <label class="field">Search product name, Barcode, or Bansal CODE (optional)
          <div class="vkf9-lookup-row">
            <input id="vkf9ProductSearch" type="search" value="${escapeHtml(form.searchQuery)}" placeholder="Type name, barcode, or code…" autocomplete="off">
            <button type="button" class="action ghost" id="vkf9LookupBtn">Find</button>
          </div>
        </label>

        ${!hasMaster ? '<div class="notice compact-pill">Stock Report (REG-STAT) is not imported yet. Previous SP will be blank unless Stock Report is loaded.</div>' : `<div class="mini">Previous SP comes from imported Stock Report${importedAt ? ` (${escapeHtml(formatVkf9DateTime(importedAt))})` : ''}. Saved snapshots never change later.</div>`}

        ${candidatesHtml}
        ${searchResultsHtml}
        ${identifiedHtml}

        ${!form.productIdentified ? `
          <details class="correction">
            <summary>Optional Product Details (Name / Barcode / Bansal CODE)</summary>
            <div class="input-grid" style="margin-top:8px">
              <label class="field">Product Name (optional)
                <input id="vkf9ManualName" type="text" value="${escapeHtml(form.productName)}" placeholder="Leave blank if unknown" autocomplete="off">
              </label>
              <label class="field">Barcode (optional)
                <input id="vkf9ManualBarcode" type="text" inputmode="numeric" value="${escapeHtml(form.barcode)}" placeholder="Leading zeros preserved" autocomplete="off">
              </label>
              <label class="field">Bansal CODE (optional)
                <input id="vkf9ManualCode" type="text" inputmode="numeric" value="${escapeHtml(form.bansalCode)}" placeholder="Optional" autocomplete="off">
              </label>
              <label class="field">Previous SP ₹ (optional)
                <input id="vkf9PrevSpDisplay" type="text" value="${escapeHtml(form.previousSp)}" readonly placeholder="Auto from Stock Report">
              </label>
            </div>
          </details>` : ''}
      </section>

      <section class="card">
        <div class="section-title"><h2>Price Change Details</h2></div>
        <div class="vkf9-price-strip">
          <div class="vkf9-price-box">
            <small>Previous SP (Snapshot)</small>
            <strong id="vkf9PrevSpReadout">${escapeHtml(formatSpDisplay(form.previousSp))}</strong>
          </div>
          <div class="vkf9-price-box is-new">
            <small>New SP <span class="vkf9-req-mark">*</span></small>
            <input id="vkf9NewSp" type="text" inputmode="decimal" value="${escapeHtml(form.newSp)}" placeholder="Enter New SP ₹" autocomplete="off">
          </div>
        </div>

        <label class="field">Reason <span class="vkf9-req-mark">*</span>
          <select id="vkf9ReasonSelect">
            ${VKF9_REASONS.map(r => `<option value="${escapeHtml(r)}" ${form.selectedReason === r ? 'selected' : ''}>${escapeHtml(r)}</option>`).join('')}
          </select>
        </label>

        ${showCustomReason ? `
          <label class="field">Custom Reason <span class="vkf9-req-mark">*</span>
            <input id="vkf9CustomReason" type="text" value="${escapeHtml(form.customReason)}" placeholder="Type reason for this price change" autocomplete="off">
          </label>` : ''}

        <label class="field">Additional Explanation (optional)
          <textarea id="vkf9Notes" rows="2" placeholder="Optional note for superiors (not required)">${escapeHtml(form.notes)}</textarea>
        </label>

        ${form.errorMsg ? `<div class="notice warn" id="vkf9ErrorNotice">${escapeHtml(form.errorMsg)}</div>` : ''}
        ${form.statusNote ? `<div class="notice compact-pill" id="vkf9StatusNotice">${escapeHtml(form.statusNote)}</div>` : ''}

        <div class="vkf9-btn-row">
          <button type="button" class="action primary" id="vkf9SaveRecordBtn">Save Record</button>
          <button type="button" class="action ghost" id="vkf9ClearFormBtn">Clear Form</button>
        </div>
      </section>
    `;
  }

  function renderRecordDetailHtml(rec) {
    const title = getRecordDisplayTitle(rec);
    return `
      <section class="card" id="vkf9RecordDetail">
        <div class="section-title">
          <h2>Record Detail</h2>
          <button type="button" class="action ghost compact-action" id="vkf9BackToHistoryBtn">← Back</button>
        </div>
        <div class="vkf9-selected-title">${escapeHtml(title)}</div>
        <div class="vkf9-price-strip">
          <div class="vkf9-price-box">
            <small>Previous SP (Snapshot)</small>
            <strong>${escapeHtml(formatSpDisplay(rec.previousSp))}</strong>
          </div>
          <div class="vkf9-price-box is-new">
            <small>New SP</small>
            <strong>${escapeHtml(formatSpDisplay(rec.newSp))}</strong>
          </div>
        </div>
        <div class="vkf9-kv-grid">
          <div class="vkf9-kv-cell"><small>Product Name</small><span>${escapeHtml(rec.productName || 'Not provided')}</span></div>
          <div class="vkf9-kv-cell"><small>Created At</small><span>${escapeHtml(formatVkf9DateTime(rec.createdAt))}</span></div>
          <div class="vkf9-kv-cell"><small>Barcode</small><span>${escapeHtml(rec.barcode || 'Not provided')}</span></div>
          <div class="vkf9-kv-cell"><small>Bansal CODE</small><span>${escapeHtml(rec.bansalCode || 'Not provided')}</span></div>
          <div class="vkf9-kv-cell"><small>Reason</small><strong>${escapeHtml(rec.reason || '—')}</strong></div>
          <div class="vkf9-kv-cell"><small>Operator</small><span>${escapeHtml(rec.operator || 'Not recorded')}</span></div>
          <div class="vkf9-kv-cell"><small>Stock Report Snapshot</small><span>${escapeHtml(rec.stockSnapshotAt ? formatVkf9DateTime(rec.stockSnapshotAt) : 'Not available')}</span></div>
          <div class="vkf9-kv-cell"><small>Record ID</small><span>${escapeHtml(rec.id)}</span></div>
        </div>
        ${rec.stockFile ? `<div class="mini">Source Stock File: ${escapeHtml(rec.stockFile)}</div>` : ''}
        ${rec.notes ? `<div class="notice"><strong>Additional Explanation:</strong> ${escapeHtml(rec.notes)}</div>` : ''}
        <div class="notice compact-pill">Append-only audit record. To record a correction, save a new VKF9 entry.</div>
      </section>
    `;
  }

  function renderHistoryHtml() {
    if (activeDetailId) {
      const rec = records.find(r => r.id === activeDetailId);
      if (rec) return renderRecordDetailHtml(rec);
      activeDetailId = null;
    }

    const filtered = filterVkf9Records(records, {
      search: historySearch,
      reason: historyReason,
      dateIso: historyDate
    });

    const listHtml = filtered.length
      ? filtered.map(rec => `
        <button type="button" class="vkf9-record-card" data-vkf9-open-record="${escapeHtml(rec.id)}">
          <div class="vkf9-record-top">
            <span class="vkf9-record-title">${escapeHtml(getRecordDisplayTitle(rec))}</span>
            <span class="vkf9-record-prices">
              ${rec.previousSp ? `<span class="vkf9-price-old">${escapeHtml(formatSpDisplay(rec.previousSp))}</span><span>→</span>` : ''}
              <span class="vkf9-price-new">${escapeHtml(formatSpDisplay(rec.newSp))}</span>
            </span>
          </div>
          <div class="vkf9-meta-line">
            <span class="vkf9-reason-badge">${escapeHtml(rec.reason)}</span>
            <span>${escapeHtml(formatVkf9DateTime(rec.createdAt))}</span>
          </div>
          ${rec.barcode || rec.bansalCode ? `
            <div class="vkf9-meta-line">
              ${rec.barcode ? `<span>Barcode: ${escapeHtml(rec.barcode)}</span>` : ''}
              ${rec.bansalCode ? `<span>Code: ${escapeHtml(rec.bansalCode)}</span>` : ''}
            </div>` : ''}
        </button>`).join('')
      : `<div class="vkf9-empty">${
        records.length
          ? 'No VKF9 records match your search or filters.'
          : 'No price-change audit records saved yet. Use "New Record" to save your first entry.'
      }</div>`;

    return `
      <section class="card">
        <div class="section-title">
          <h2>Price Change History</h2>
          <span class="tag">${filtered.length} / ${records.length}</span>
        </div>
        <div class="vkf9-filter-grid">
          <label class="field">Search (Name, Barcode, CODE, Reason)
            <input id="vkf9HistorySearch" type="search" value="${escapeHtml(historySearch)}" placeholder="Search history…" autocomplete="off">
          </label>
          <label class="field">Reason
            <select id="vkf9HistoryReason">
              <option value="all" ${historyReason === 'all' ? 'selected' : ''}>All Reasons</option>
              ${VKF9_REASONS.map(r => `<option value="${escapeHtml(r)}" ${historyReason === r ? 'selected' : ''}>${escapeHtml(r)}</option>`).join('')}
            </select>
          </label>
          <label class="field">Date
            <input id="vkf9HistoryDate" type="date" value="${escapeHtml(historyDate)}">
          </label>
        </div>
        ${historySearch || historyReason !== 'all' || historyDate
          ? `<div class="vkf9-btn-row"><button type="button" class="action ghost compact-action" id="vkf9ClearFiltersBtn">Clear Filters</button></div>`
          : ''}
        <div class="vkf9-history-list" id="vkf9HistoryList">${listHtml}</div>
      </section>
    `;
  }

  function bindEvents() {
    mount.querySelectorAll('[data-vkf9-view]').forEach(btn => {
      btn.addEventListener('click', () => {
        activeView = btn.dataset.vkf9View;
        if (activeView !== 'history') activeDetailId = null;
        render();
      });
    });

    document.getElementById('vkf9ScanBtn')?.addEventListener('click', handleScanBarcode);

    document.getElementById('vkf9ProductSearch')?.addEventListener('input', e => {
      form.searchQuery = e.target.value;
    });
    document.getElementById('vkf9ProductSearch')?.addEventListener('keydown', e => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleBarcodeOrSearchLookup(form.searchQuery);
      }
    });
    document.getElementById('vkf9LookupBtn')?.addEventListener('click', () => {
      handleBarcodeOrSearchLookup(form.searchQuery);
    });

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

    document.getElementById('vkf9NewSp')?.addEventListener('input', e => {
      form.newSp = e.target.value;
      form.errorMsg = '';
    });

    document.getElementById('vkf9ReasonSelect')?.addEventListener('change', e => {
      form.selectedReason = e.target.value;
      form.errorMsg = '';
      render();
    });

    document.getElementById('vkf9CustomReason')?.addEventListener('input', e => {
      form.customReason = e.target.value;
      form.errorMsg = '';
    });

    document.getElementById('vkf9Notes')?.addEventListener('input', e => {
      form.notes = e.target.value;
    });

    document.getElementById('vkf9SaveRecordBtn')?.addEventListener('click', handleSaveRecord);
    document.getElementById('vkf9ClearFormBtn')?.addEventListener('click', () => {
      form = createEmptyForm();
      render();
    });

    document.getElementById('vkf9HistorySearch')?.addEventListener('input', e => {
      historySearch = e.target.value;
      const caret = e.target.selectionStart;
      render();
      const el = document.getElementById('vkf9HistorySearch');
      if (el) { el.focus(); try { el.setSelectionRange(caret, caret); } catch {} }
    });
    document.getElementById('vkf9HistoryReason')?.addEventListener('change', e => {
      historyReason = e.target.value;
      render();
    });
    document.getElementById('vkf9HistoryDate')?.addEventListener('change', e => {
      historyDate = e.target.value;
      render();
    });
    document.getElementById('vkf9ClearFiltersBtn')?.addEventListener('click', () => {
      historySearch = '';
      historyReason = 'all';
      historyDate = '';
      render();
    });

    mount.querySelectorAll('[data-vkf9-open-record]').forEach(btn => {
      btn.addEventListener('click', () => {
        activeDetailId = btn.dataset.vkf9OpenRecord;
        render();
      });
    });

    document.getElementById('vkf9BackToHistoryBtn')?.addEventListener('click', () => {
      activeDetailId = null;
      render();
    });
  }

  function render() {
    const bodyHtml = loadError
      ? `<div class="card"><div class="notice warn">Offline storage unavailable: ${escapeHtml(loadError)}</div></div>`
      : (activeView === 'history' ? renderHistoryHtml() : renderNewFormHtml());

    mount.innerHTML = `
      <div class="vkf9-shell" id="vkf9ManagerShell">
        <section class="card vkf9-header-card">
          <div class="vkf9-header-top">
            <div>
              <div class="eyebrow">AUREM / VKF9 AUDIT</div>
              <h1>VKF9 Manager</h1>
            </div>
            <span class="vkf9-audit-pill">Append-Only Log</span>
          </div>
          <p class="vkf9-note">Record price-change decisions here before manually updating R-SOFT VKF9. Saved history cannot be edited or deleted.</p>
        </section>

        <nav class="vkf9-subtabs" aria-label="VKF9 Manager sections">
          <button type="button" id="vkf9TabNew" class="vkf9-subtab-btn ${activeView === 'new' ? 'active' : ''}" data-vkf9-view="new">New Record</button>
          <button type="button" id="vkf9TabHistory" class="vkf9-subtab-btn ${activeView === 'history' ? 'active' : ''}" data-vkf9-view="history">History (${records.length})</button>
        </nav>

        ${bodyHtml}
      </div>
    `;
    bindEvents();
  }

  async function show() {
    await ensureLoaded(false);
    render();
  }

  async function refresh() {
    await ensureLoaded(true);
    render();
  }

  window.auremRenderVkf9Manager = show;
  window.auremVkf9ManagerRefresh = refresh;
  window.auremSetVkf9View = view => {
    if (view === 'new' || view === 'history') {
      activeView = view;
      if (view !== 'history') activeDetailId = null;
      show();
    }
  };

  return { show, refresh };
}
