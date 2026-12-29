/* ============================================================================
 * AUREM — Offer Manager (Pure Price Comparison)
 * ----------------------------------------------------------------------------
 * STOCK REPORT + OFFER REPORT = PRICE COMPARISON
 * Shows two clean tabs: Not Updated (default) and Updated, plus a compact
 * collapsible warning for unmatched or unclear-price rows.
 * Preserves existing IndexedDB keys (`auremOfferCampaignsV1`,
 * `auremOfferTasksV1`, `auremOfferImportHistoryV1`) for backward compatibility.
 * ============================================================================ */

import { parseDelimited, detectTextEncoding } from './core.js';
import { parseXlsxAll } from './xlsx.js';
import {
  OFFER_STORAGE_KEYS,
  CAMPAIGN_TYPES,
  escapeHtml,
  getLocalTodayIso,
  formatDisplayDate,
  addDaysIso,
  validateCampaignDates,
  detectCombinedSummarySheets,
  deduplicateImportedItems,
  buildCampaignAndTasks,
  replaceCampaignTasks,
  compareOfferSets,
  collectOfferItemsForComparison,
  parseOfferOcrText,
  isLegacyBinaryXls,
  parseHtmlTableRows
} from './offer_manager_helpers.js';
import {
  DEFAULT_REMINDER_TIME,
  buildReminderTimestampMs,
  scheduleSharedReminder,
  cancelSharedReminder
} from './reminders.js';

const DB_NAME = 'AUREM_Offline_Data';
const STORE_NAME = 'data';

function openOfferDb() {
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

async function readOfferDataFromDb() {
  const db = await openOfferDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const out = { campaigns: [], tasks: [], imports: [] };
      const r1 = store.get(OFFER_STORAGE_KEYS.campaigns);
      const r2 = store.get(OFFER_STORAGE_KEYS.tasks);
      const r3 = store.get(OFFER_STORAGE_KEYS.imports);
      r1.onsuccess = () => { out.campaigns = Array.isArray(r1.result) ? r1.result : []; };
      r2.onsuccess = () => { out.tasks = Array.isArray(r2.result) ? r2.result : []; };
      r3.onsuccess = () => { out.imports = Array.isArray(r3.result) ? r3.result : []; };
      tx.oncomplete = () => resolve(out);
      tx.onerror = () => reject(tx.error || Error('Failed to read Offer Manager data.'));
      tx.onabort = () => reject(tx.error || Error('Offer Manager read transaction aborted.'));
    });
  } finally {
    db.close();
  }
}

async function writeOfferDataAtomic({ campaigns, tasks, imports }) {
  const db = await openOfferDb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      if (campaigns !== undefined) store.put(campaigns, OFFER_STORAGE_KEYS.campaigns);
      if (tasks !== undefined) store.put(tasks, OFFER_STORAGE_KEYS.tasks);
      if (imports !== undefined) store.put(imports, OFFER_STORAGE_KEYS.imports);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || Error('Failed to save Offer Manager data.'));
      tx.onabort = () => reject(tx.error || Error('Offer Manager save transaction aborted.'));
    });
  } finally {
    db.close();
  }
}

function formatDateTimeShort(iso) {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return String(iso);
  const d = getLocalTodayIso(dt);
  const hh = String(dt.getHours()).padStart(2, '0');
  const mm = String(dt.getMinutes()).padStart(2, '0');
  return `${formatDisplayDate(d)} ${hh}:${mm}`;
}

function nextFutureDateForTime(timeStr = DEFAULT_REMINDER_TIME) {
  const today = getLocalTodayIso();
  const ts = buildReminderTimestampMs(today, timeStr);
  if (ts && ts > Date.now() + 60000) return today;
  return addDaysIso(today, 1);
}

function fileToRawBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const s = String(reader.result || '');
      const idx = s.indexOf(',');
      resolve(idx >= 0 ? s.slice(idx + 1) : s);
    };
    reader.onerror = () => reject(reader.error || Error('Could not read image file.'));
    reader.readAsDataURL(file);
  });
}

function runOfferOcr(rawBase64) {
  if (typeof window === 'undefined' || typeof window.AUREMNative?.recognizeFullText !== 'function') {
    return Promise.reject(Error('Photo OCR requires the AUREM Android app (ML Kit text recognition).'));
  }
  const id = `offer-ocr-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (window._auremOcrPending?.id === id) window._auremOcrPending = null;
      reject(Error('OCR timed out. Try a clearer, closer photo.'));
    }, 18000);
    window._auremOcrPending = {
      id,
      resolve: text => {
        clearTimeout(timer);
        resolve(String(text || ''));
      }
    };
    try {
      window.AUREMNative.recognizeFullText(rawBase64, id);
    } catch (err) {
      clearTimeout(timer);
      if (window._auremOcrPending?.id === id) window._auremOcrPending = null;
      reject(err);
    }
  });
}

export function mountOfferManager({ getContext = () => ({}), toast = () => {} } = {}) {
  const mount = document.getElementById('offerManagerMount');
  if (!mount) return null;

  let activeView = 'compare'; // 'compare' | 'import'
  let activeResultTab = 'not_updated'; // 'not_updated' | 'updated'
  let searchQuery = '';
  let warningsOpen = false;
  let savedListsOpen = false;

  let campaigns = [];
  let tasks = [];
  let importHistory = [];
  let loaded = false;
  let loadError = '';
  let writeChain = Promise.resolve();

  // Optional active imported offer (Compare Only default, never auto-saved)
  const createEmptyDraft = () => ({
    sourceFile: '',
    sheets: [],
    sheetAnalyses: [],
    combinedSheetNames: [],
    combinedWarnings: [],
    selectedSheets: new Set(),
    parsedItems: [],
    parseWarnings: [],
    offerName: '',
    offerType: 'festival',
    datesOpen: false,
    startDate: '',
    endDate: '',
    reminderOpen: false,
    reminderEnabled: false,
    reminderDate: '',
    reminderTime: DEFAULT_REMINDER_TIME,
    statusMsg: '',
    errorMsg: ''
  });
  let draft = createEmptyDraft();
  let comparison = { notUpdated: [], updated: [], warnings: [], hasStock: false, stockTimestamp: '', total: 0 };

  function notify(msg) {
    if (typeof toast === 'function') toast(msg);
  }

  function safeContext() {
    try { return getContext() || {}; } catch { return {}; }
  }

  function activeOfferSourceLabel() {
    if (draft.parsedItems.length) return draft.sourceFile || 'Imported Offer (Compare Only)';
    if (campaigns.length) return `${campaigns.length} saved offer list(s)`;
    return '';
  }

  function recomputeComparisons() {
    const ctx = safeContext();
    const offerItems = draft.parsedItems.length
      ? draft.parsedItems
      : collectOfferItemsForComparison(campaigns, ctx);
    comparison = compareOfferSets(offerItems, ctx);
  }

  async function ensureLoaded(force = false) {
    if (loaded && !force) return;
    try {
      const data = await readOfferDataFromDb();
      campaigns = data.campaigns;
      tasks = data.tasks;
      importHistory = data.imports;
      loaded = true;
      loadError = '';
      recomputeComparisons();
    } catch (err) {
      loadError = err?.message || 'Offline storage unavailable.';
      notify(`Offer Manager storage error: ${loadError}`);
    }
  }

  function queueSave(payload) {
    writeChain = writeChain.catch(() => {}).then(() => writeOfferDataAtomic(payload));
    return writeChain;
  }

  function recomputeDraftItems() {
    const collected = [];
    const warnings = [];
    for (const analysis of draft.sheetAnalyses) {
      if (!draft.selectedSheets.has(analysis.name)) continue;
      warnings.push(...(analysis.parsed?.warnings || []));
      if (analysis.parsed?.hasHeader) collected.push(...(analysis.parsed?.items || []));
    }
    const dedup = deduplicateImportedItems(collected);
    draft.parsedItems = dedup.items;
    draft.parseWarnings = warnings;
    recomputeComparisons();
  }

  async function handleFileSelected(file) {
    if (!file) return;
    draft = createEmptyDraft();
    draft.sourceFile = file.name || 'offer_file';
    draft.statusMsg = 'Reading file…';
    activeView = 'import';
    render();

    try {
      const lower = String(file.name || '').toLowerCase();
      const isImage = /^image\//i.test(file.type || '') || /\.(png|jpe?g|webp|bmp|heic)$/i.test(lower);
      let sheets = [];

      if (isImage) {
        draft.statusMsg = 'Scanning photo with on-device OCR…';
        render();
        const rawB64 = await fileToRawBase64(file);
        const ocrText = await runOfferOcr(rawB64);
        const parsedOcr = parseOfferOcrText(ocrText);
        if (!parsedOcr.items.length) {
          throw Error('No readable offer lines detected in this image. Try a clearer crop or import Excel/CSV.');
        }
        draft.parsedItems = parsedOcr.items;
        draft.offerName = String(file.name || 'Photo Offer').replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim();
        draft.parseWarnings = ['OCR rows extracted — unclear prices/codes are flagged under warnings and never marked Updated.'];
        draft.statusMsg = `Loaded ${parsedOcr.items.length} line(s) for Compare Only.`;
        recomputeComparisons();
        activeResultTab = 'not_updated';
        activeView = 'compare';
        render();
        return;
      }

      if (lower.endsWith('.xlsx')) {
        const parsedSheets = await parseXlsxAll(file);
        sheets = (parsedSheets || []).map((s, idx) => ({
          name: s.name || `Sheet ${idx + 1}`,
          rows: Array.isArray(s.rows) ? s.rows : []
        }));
      } else if (lower.endsWith('.xls')) {
        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf);
        if (isLegacyBinaryXls(bytes)) {
          throw Error('Legacy binary .xls (Excel 97–2003) cannot be parsed offline. Save as .xlsx or .csv and re-import.');
        }
        const encoding = detectTextEncoding(bytes);
        const text = new TextDecoder(encoding).decode(bytes);
        const rows = /<tr[\s>]/i.test(text)
          ? parseHtmlTableRows(text)
          : parseDelimited(text, text.split(/\r?\n/, 3)[0]?.includes('\t') ? '\t' : ',');
        sheets = [{ name: file.name.replace(/\.[^.]+$/, '') || 'Sheet 1', rows }];
      } else if (lower.endsWith('.csv') || lower.endsWith('.tsv') || lower.endsWith('.txt')) {
        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf);
        const encoding = detectTextEncoding(bytes);
        const text = new TextDecoder(encoding).decode(bytes);
        const firstLine = text.split(/\r?\n/, 3)[0] || '';
        const delim = lower.endsWith('.tsv') ? '\t' : (firstLine.includes('\t') && !firstLine.includes(',') ? '\t' : ',');
        sheets = [{ name: file.name.replace(/\.[^.]+$/, '') || 'Sheet 1', rows: parseDelimited(text, delim) }];
      } else {
        throw Error('Unsupported format. Use .xlsx, .xls (text/HTML), .csv, .tsv, .txt, or a photo.');
      }

      if (!sheets.length) throw Error('No worksheets or rows found in this file.');

      const analysis = detectCombinedSummarySheets(sheets);
      draft.sheets = sheets;
      draft.sheetAnalyses = analysis.sheetAnalyses;
      draft.combinedSheetNames = analysis.combinedSheetNames;
      draft.combinedWarnings = analysis.combinedWarnings;

      const combinedSet = new Set(analysis.combinedSheetNames);
      const nonCombinedValid = analysis.sheetAnalyses.filter(a => a.parsed.hasHeader && a.itemCount > 0 && !combinedSet.has(a.name));
      (nonCombinedValid.length ? nonCombinedValid : analysis.sheetAnalyses.filter(a => a.parsed.hasHeader && a.itemCount > 0))
        .forEach(a => draft.selectedSheets.add(a.name));

      draft.offerName = String(file.name || '').replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim();
      recomputeDraftItems();
      if (draft.parsedItems.length) {
        draft.statusMsg = `Loaded ${draft.parsedItems.length} item(s) — Compare Only (not saved yet).`;
        activeResultTab = 'not_updated';
        if (draft.sheetAnalyses.length <= 1 && !draft.combinedWarnings.length) {
          activeView = 'compare';
        }
      } else {
        draft.statusMsg = 'No valid offer rows detected in selected sheet(s).';
      }
      draft.errorMsg = '';
    } catch (err) {
      draft.errorMsg = err?.message || 'Could not parse offer file.';
      draft.statusMsg = '';
      notify(`Import failed: ${draft.errorMsg}`);
    }
    render();
  }

  async function handleSaveOffer() {
    if (!draft.parsedItems.length) {
      draft.errorMsg = 'Import an offer file or photo first.';
      render();
      return;
    }
    const name = String(draft.offerName || draft.sourceFile || 'Saved Offer').trim();
    if (draft.startDate || draft.endDate) {
      const dc = validateCampaignDates(draft.startDate, draft.endDate, { optional: true });
      if (!dc.ok) {
        draft.errorMsg = dc.error;
        render();
        return;
      }
    }
    if (draft.reminderEnabled) {
      const rDate = draft.reminderDate || draft.endDate || nextFutureDateForTime(draft.reminderTime);
      const ts = buildReminderTimestampMs(rDate, draft.reminderTime || DEFAULT_REMINDER_TIME);
      if (!ts || ts <= Date.now()) {
        draft.errorMsg = 'Choose a future reminder date & time, or turn off Reminder.';
        render();
        return;
      }
    }

    try {
      const nowIso = new Date().toISOString();
      const effectiveRemDate = draft.reminderEnabled
        ? (draft.reminderDate || draft.endDate || nextFutureDateForTime(draft.reminderTime))
        : '';
      const built = buildCampaignAndTasks({
        existingCampaign: null,
        existingTasks: tasks,
        mode: 'new',
        name,
        type: draft.offerType,
        startDate: draft.startDate,
        endDate: draft.endDate,
        optionalDates: true,
        reminderEnabled: draft.reminderEnabled,
        reminderDate: effectiveRemDate,
        reminderTime: draft.reminderTime || DEFAULT_REMINDER_TIME,
        sourceFile: draft.sourceFile || 'Imported Offer',
        sheets: draft.selectedSheets.size ? Array.from(draft.selectedSheets) : ['Offer List'],
        items: draft.parsedItems,
        nowIso
      });

      if (built.campaign.reminderEnabled && built.campaign.reminderDate) {
        const ts = buildReminderTimestampMs(built.campaign.reminderDate, built.campaign.reminderTime);
        if (ts && ts > Date.now()) {
          scheduleSharedReminder({
            id: built.campaign.reminderId,
            module: 'offers',
            refId: built.campaign.id,
            title: `Offer Reminder: ${built.campaign.name}`,
            body: `Review ${built.campaign.itemCount} item(s) against Stock Report.`,
            triggerAtMs: ts
          });
        }
      }

      const nextCampaigns = [built.campaign, ...campaigns];
      const nextTasks = replaceCampaignTasks(tasks, built.campaign.id, built.tasks);
      const nextImports = [built.importRecord, ...importHistory];
      await queueSave({ campaigns: nextCampaigns, tasks: nextTasks, imports: nextImports });
      campaigns = nextCampaigns;
      tasks = nextTasks;
      importHistory = nextImports;
      draft = createEmptyDraft();
      recomputeComparisons();
      activeView = 'compare';
      activeResultTab = 'not_updated';
      notify(`Saved "${built.campaign.name}" (${built.campaign.itemCount} item(s)).`);
      render();
    } catch (err) {
      draft.errorMsg = err?.message || 'Could not save offer.';
      render();
    }
  }

  async function handleDeleteSavedOffer(campaignId) {
    const camp = campaigns.find(c => c.id === campaignId);
    if (!camp) return;
    if (!confirm(`Remove saved offer list "${camp.name}"?`)) return;
    if (camp.reminderId) cancelSharedReminder(camp.reminderId);
    const nextCampaigns = campaigns.filter(c => c.id !== campaignId);
    const nextTasks = tasks.filter(t => t.campaignId !== campaignId);
    try {
      await queueSave({ campaigns: nextCampaigns, tasks: nextTasks });
      campaigns = nextCampaigns;
      tasks = nextTasks;
      recomputeComparisons();
      notify(`Removed "${camp.name}".`);
      render();
    } catch (err) {
      notify(`Could not remove offer: ${err?.message || 'Storage error'}`);
    }
  }

  function filteredRows(list) {
    const q = searchQuery.trim().toUpperCase();
    if (!q) return list;
    return list.filter(r => {
      const hay = `${r.item?.name || ''} ${r.matchedCode || ''} ${r.item?.code || ''}`.toUpperCase();
      return hay.includes(q);
    });
  }

  function buildComparisonListHtml() {
    if (!comparison.hasStock) {
      return `<div class="om-empty">No Stock Report loaded. Import REG-STAT in the <strong>Import</strong> tab to compare prices.</div>`;
    }
    if (comparison.total === 0) {
      return `<div class="om-empty">No offer prices loaded yet. Tap <strong>Import Offer</strong> above to compare.</div>`;
    }
    const sourceList = activeResultTab === 'updated' ? comparison.updated : comparison.notUpdated;
    const rows = filteredRows(sourceList);
    if (!rows.length) {
      return `<div class="om-empty">${searchQuery.trim() ? 'No matching products.' : (activeResultTab === 'updated' ? 'No matching prices yet.' : 'All matched offer prices match the Stock Report.')}</div>`;
    }
    const capped = rows.slice(0, 200);
    const html = capped.map(r => {
      const nm = escapeHtml(r.item?.name || r.matchedCode || r.item?.code || 'Item');
      const code = escapeHtml(r.matchedCode || r.item?.code || '—');
      const priceLine = activeResultTab === 'updated'
        ? `Stock ₹${escapeHtml(r.currentSp)} = Offer ₹${escapeHtml(r.offerSp)}`
        : `Stock ₹${escapeHtml(r.currentSp)} → Offer ₹${escapeHtml(r.offerSp)}`;
      return `
        <div class="om-compact-row om-cmp-row ${activeResultTab === 'updated' ? 'is-updated' : 'is-pending'}">
          <div class="om-row-main">
            <span class="om-row-name">${nm}</span>
            <span class="om-row-code">${code}</span>
          </div>
          <span class="om-row-price">${priceLine}</span>
        </div>`;
    }).join('');
    return rows.length > 200
      ? `${html}<div class="mini">Showing first 200 of ${rows.length} items. Search to narrow down.</div>`
      : html;
  }

  function updateListDom() {
    const listEl = document.getElementById('omCompareRows');
    if (listEl) listEl.innerHTML = buildComparisonListHtml();
    mount.querySelectorAll('[data-om-res-tab]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.omResTab === activeResultTab);
    });
  }

  function renderCompareViewHtml() {
    const stockStamp = comparison.hasStock
      ? (comparison.stockTimestamp ? formatDateTimeShort(comparison.stockTimestamp) : 'Imported')
      : 'Not loaded — import REG-STAT in Import tab';
    const srcLbl = activeOfferSourceLabel();
    const warnRows = comparison.warnings;

    return `
      <section class="card om-compact-card">
        <div class="om-compare-meta">
          <div class="mini" id="omStockStamp">Stock Report: <strong>${escapeHtml(stockStamp)}</strong></div>
          ${srcLbl ? `<div class="mini om-source-line"><span>Offer: <strong>${escapeHtml(srcLbl)}</strong></span>${draft.parsedItems.length ? '<button type="button" class="text-button" id="omClearDraftBtn">Clear</button>' : ''}</div>` : ''}
        </div>

        <div class="om-subtabs om-two-tabs" role="tablist" aria-label="Price comparison results">
          <button type="button" role="tab" id="omTabNotUpdated" class="om-subtab-btn ${activeResultTab === 'not_updated' ? 'active' : ''}" aria-selected="${activeResultTab === 'not_updated'}" data-om-res-tab="not_updated">Not Updated (${comparison.notUpdated.length})</button>
          <button type="button" role="tab" id="omTabUpdated" class="om-subtab-btn ${activeResultTab === 'updated' ? 'active' : ''}" aria-selected="${activeResultTab === 'updated'}" data-om-res-tab="updated">Updated (${comparison.updated.length})</button>
        </div>

        <input id="omSearchInput" class="om-compact-search" type="search" value="${escapeHtml(searchQuery)}" placeholder="Search product or code" autocomplete="off">

        ${warnRows.length ? `
          <div class="om-warn-collapse">
            <button type="button" class="om-warn-toggle" id="omToggleWarningsBtn" aria-expanded="${warningsOpen}">
              <span>⚠ ${warnRows.length} item(s) need review / unmatched</span>
              <span>${warningsOpen ? '▴' : '▾'}</span>
            </button>
            ${warningsOpen ? `
              <div class="om-warn-list">
                ${warnRows.slice(0, 80).map(w => `
                  <div class="om-warn-item">
                    <strong>${escapeHtml(w.item?.name || w.item?.code || 'Item')}</strong>
                    <span>${w.item?.code ? `${escapeHtml(w.item.code)} · ` : ''}${escapeHtml(w.detail || 'Check item')}</span>
                  </div>`).join('')}
                ${warnRows.length > 80 ? `<div class="mini">+${warnRows.length - 80} more item(s).</div>` : ''}
              </div>` : ''}
          </div>` : ''}

        <div id="omCompareRows" class="om-compact-list">${buildComparisonListHtml()}</div>
      </section>`;
  }

  function renderImportViewHtml() {
    const sheetsHtml = draft.sheetAnalyses.length > 1
      ? draft.sheetAnalyses.map(a => {
        const isCombined = draft.combinedSheetNames.includes(a.name);
        const checked = draft.selectedSheets.has(a.name);
        return `
          <label class="om-sheet-item ${isCombined ? 'is-combined' : ''}">
            <input type="checkbox" data-om-sheet-check="${escapeHtml(a.name)}" ${checked ? 'checked' : ''} ${!a.parsed.hasHeader ? 'disabled' : ''}>
            <div class="om-sheet-meta">
              <strong>${escapeHtml(a.name)} ${isCombined ? '<span class="tag">Combined</span>' : ''}</strong>
              <span>${a.parsed.hasHeader ? `${a.itemCount} item(s)` : 'No header'}</span>
            </div>
          </label>`;
      }).join('')
      : '';

    return `
      <section class="card om-compact-card">
        <div class="section-title">
          <h2>Import Offer</h2>
          <button type="button" class="action ghost compact-action" id="omBackToCompareBtn">← Results</button>
        </div>
        <div class="om-upload-row">
          <label class="action primary om-upload-btn">
            Choose File
            <input id="omOfferFile" type="file" accept=".xlsx,.xls,.csv,.tsv,.txt,image/*" hidden>
          </label>
          <label class="action ghost om-upload-btn">
            Photo / OCR
            <input id="omOfferCamera" type="file" accept="image/*" capture="environment" hidden>
          </label>
        </div>
        <div class="mini">Supports .xlsx, .xls (text/HTML), .csv, .tsv, .txt, and offer photos. Compare Only is default.</div>
        ${draft.sourceFile ? `<div class="mini">Loaded: <strong>${escapeHtml(draft.sourceFile)}</strong> · ${draft.parsedItems.length} item(s)</div>` : ''}
        ${draft.statusMsg ? `<div class="notice compact-pill">${escapeHtml(draft.statusMsg)}</div>` : ''}
        ${draft.errorMsg ? `<div class="notice warn">${escapeHtml(draft.errorMsg)}</div>` : ''}
        ${draft.parseWarnings.length ? `<div class="mini">${draft.parseWarnings.map(escapeHtml).join(' • ')}</div>` : ''}
        ${draft.combinedWarnings.map(w => `<div class="notice warn">${escapeHtml(w.message)}</div>`).join('')}
        ${sheetsHtml ? `<div class="om-sheet-list">${sheetsHtml}</div>` : ''}
        ${draft.parsedItems.length ? `
          <div class="om-btn-row">
            <button type="button" class="action primary" id="omViewResultsBtn">View Comparison</button>
            <button type="button" class="action ghost" id="omResetDraftBtn">Clear</button>
          </div>` : ''}
      </section>

      ${draft.parsedItems.length ? `
        <section class="card om-compact-card">
          <div class="section-title"><h2>Save Offer (Optional)</h2><span class="tag">Optional</span></div>
          <label class="field">Offer Name
            <input id="omOfferName" type="text" value="${escapeHtml(draft.offerName)}" placeholder="Offer name" autocomplete="off">
          </label>
          <label class="field">Type
            <select id="omOfferType">
              ${CAMPAIGN_TYPES.map(t => `<option value="${escapeHtml(t.id)}" ${draft.offerType === t.id ? 'selected' : ''}>${escapeHtml(t.label)}</option>`).join('')}
            </select>
          </label>
          <div class="om-opt-toggles">
            <button type="button" class="om-opt-chip ${draft.datesOpen ? 'active' : ''}" id="omToggleDatesBtn">+ Dates</button>
            <button type="button" class="om-opt-chip ${draft.reminderOpen || draft.reminderEnabled ? 'active' : ''}" id="omToggleReminderBtn">+ Reminder</button>
          </div>
          ${draft.datesOpen ? `
            <div class="om-optional-box">
              <div class="input-grid">
                <label class="field">Start Date<input id="omStartDate" type="date" value="${escapeHtml(draft.startDate)}"></label>
                <label class="field">End Date<input id="omEndDate" type="date" value="${escapeHtml(draft.endDate)}"></label>
              </div>
            </div>` : ''}
          ${draft.reminderOpen ? `
            <div class="om-optional-box">
              <label class="om-inline-check">
                <input type="checkbox" id="omReminderEnabled" ${draft.reminderEnabled ? 'checked' : ''}>
                <span>Optional closing reminder</span>
              </label>
              <div class="input-grid">
                <label class="field">Date<input id="omReminderDate" type="date" value="${escapeHtml(draft.reminderDate || draft.endDate || '')}"></label>
                <label class="field">Time (suggested 21:00)<input id="omReminderTime" type="time" value="${escapeHtml(draft.reminderTime || DEFAULT_REMINDER_TIME)}"></label>
              </div>
            </div>` : ''}
          <button type="button" class="action primary om-full-btn" id="omSaveCampaignBtn">Save Offer</button>
        </section>` : ''}

      ${campaigns.length ? `
        <section class="card om-compact-card">
          <button type="button" class="om-warn-toggle" id="omToggleSavedListsBtn" aria-expanded="${savedListsOpen}">
            <span>Saved Offer Lists (${campaigns.length})</span>
            <span>${savedListsOpen ? '▴' : '▾'}</span>
          </button>
          ${savedListsOpen ? `
            <div class="om-compact-list">
              ${campaigns.map(c => `
                <div class="om-compact-row">
                  <div class="om-row-main">
                    <span class="om-row-name">${escapeHtml(c.name || 'Saved Offer')}</span>
                    <span class="om-row-code">${Array.isArray(c.items) ? c.items.length : (c.itemCount || 0)} item(s)${c.endDate ? ` · End ${escapeHtml(formatDisplayDate(c.endDate))}` : ''}</span>
                  </div>
                  <button type="button" class="action ghost compact-action" data-om-delete-offer="${escapeHtml(c.id)}">Remove</button>
                </div>`).join('')}
            </div>` : ''}
        </section>` : ''}
    `;
  }

  function bindEvents() {
    document.getElementById('omImportToggleBtn')?.addEventListener('click', () => {
      activeView = activeView === 'import' ? 'compare' : 'import';
      render();
    });
    document.getElementById('omBackToCompareBtn')?.addEventListener('click', () => {
      activeView = 'compare';
      render();
    });
    document.getElementById('omViewResultsBtn')?.addEventListener('click', () => {
      activeView = 'compare';
      recomputeComparisons();
      render();
    });
    document.getElementById('omClearDraftBtn')?.addEventListener('click', () => {
      draft = createEmptyDraft();
      recomputeComparisons();
      render();
    });
    document.getElementById('omResetDraftBtn')?.addEventListener('click', () => {
      draft = createEmptyDraft();
      recomputeComparisons();
      render();
    });

    mount.querySelectorAll('[data-om-res-tab]').forEach(btn => {
      btn.addEventListener('click', () => {
        activeResultTab = btn.dataset.omResTab;
        updateListDom();
      });
    });

    // Update list in place so Android IME keyboard never closes while typing
    document.getElementById('omSearchInput')?.addEventListener('input', e => {
      searchQuery = e.target.value;
      updateListDom();
    });

    document.getElementById('omToggleWarningsBtn')?.addEventListener('click', () => {
      warningsOpen = !warningsOpen;
      render();
    });
    document.getElementById('omToggleSavedListsBtn')?.addEventListener('click', () => {
      savedListsOpen = !savedListsOpen;
      render();
    });

    document.getElementById('omOfferFile')?.addEventListener('change', e => handleFileSelected(e.target.files?.[0]));
    document.getElementById('omOfferCamera')?.addEventListener('change', e => handleFileSelected(e.target.files?.[0]));

    mount.querySelectorAll('[data-om-sheet-check]').forEach(chk => {
      chk.addEventListener('change', () => {
        const sName = chk.dataset.omSheetCheck;
        if (chk.checked) draft.selectedSheets.add(sName);
        else draft.selectedSheets.delete(sName);
        recomputeDraftItems();
        render();
      });
    });

    document.getElementById('omOfferName')?.addEventListener('input', e => { draft.offerName = e.target.value; });
    document.getElementById('omOfferType')?.addEventListener('change', e => { draft.offerType = e.target.value; });
    document.getElementById('omToggleDatesBtn')?.addEventListener('click', () => { draft.datesOpen = !draft.datesOpen; render(); });
    document.getElementById('omToggleReminderBtn')?.addEventListener('click', () => { draft.reminderOpen = !draft.reminderOpen; render(); });
    document.getElementById('omStartDate')?.addEventListener('change', e => { draft.startDate = e.target.value; });
    document.getElementById('omEndDate')?.addEventListener('change', e => { draft.endDate = e.target.value; });
    document.getElementById('omReminderEnabled')?.addEventListener('change', e => { draft.reminderEnabled = !!e.target.checked; });
    document.getElementById('omReminderDate')?.addEventListener('change', e => { draft.reminderDate = e.target.value; });
    document.getElementById('omReminderTime')?.addEventListener('change', e => { draft.reminderTime = e.target.value || DEFAULT_REMINDER_TIME; });
    document.getElementById('omSaveCampaignBtn')?.addEventListener('click', handleSaveOffer);

    mount.querySelectorAll('[data-om-delete-offer]').forEach(btn => {
      btn.addEventListener('click', () => handleDeleteSavedOffer(btn.dataset.omDeleteOffer));
    });
  }

  function render() {
    const bodyHtml = loadError
      ? `<div class="card"><div class="notice warn">Offline storage unavailable: ${escapeHtml(loadError)}</div></div>`
      : (activeView === 'import' ? renderImportViewHtml() : renderCompareViewHtml());

    mount.innerHTML = `
      <div class="om-shell" id="offerManagerShell">
        <section class="card om-header-card">
          <h1>Offer Manager</h1>
          <button type="button" class="action ${activeView === 'import' ? 'ghost' : 'primary'} compact-action" id="omImportToggleBtn">${activeView === 'import' ? '← Comparison' : 'Import Offer'}</button>
        </section>
        ${bodyHtml}
      </div>
    `;
    bindEvents();
  }

  async function show() {
    await ensureLoaded(false);
    recomputeComparisons();
    render();
  }

  async function refresh() {
    await ensureLoaded(true);
    recomputeComparisons();
    render();
  }

  // Automatically recalculate price comparisons whenever a new Stock/FOCUS report is imported
  window.addEventListener('aurem-master-updated', () => {
    if (!loaded) return;
    recomputeComparisons();
    if (!mount.classList.contains('hidden')) render();
  });

  window.auremRenderOfferManager = show;
  window.auremOfferManagerRefresh = refresh;
  window.auremSetOfferSubTab = tab => {
    activeView = tab === 'import' ? 'import' : 'compare';
    show();
  };

  return { show, refresh };
}
