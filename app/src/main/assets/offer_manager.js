/* ============================================================================
 * AUREM Phase 1 — Offer Date Manager Module (Isolated from app.js)
 * ----------------------------------------------------------------------------
 * Persists exclusively inside existing IndexedDB `AUREM_Offline_Data` (`data`
 * store) under versioned keys:
 *   - auremOfferCampaignsV1
 *   - auremOfferTasksV1
 *   - auremOfferImportHistoryV1
 * Automatically covered by AUREM Backup/Restore (`backup.js`).
 * ============================================================================ */

import { parseDelimited, detectTextEncoding } from './core.js';
import { parseXlsxAll } from './xlsx.js';
import {
  OFFER_STORAGE_KEYS,
  CAMPAIGN_TYPES,
  escapeHtml,
  getCampaignTypeLabel,
  isFocusCampaignType,
  getLocalTodayIso,
  formatDisplayDate,
  addDaysIso,
  getMonthDateRange,
  validateCampaignDates,
  getCampaignValidityStatus,
  getValidityBadgeLabel,
  parseOfferRows,
  detectCombinedSummarySheets,
  deduplicateImportedItems,
  detectDuplicateCampaigns,
  buildCampaignAndTasks,
  replaceCampaignTasks,
  toggleTaskStatus,
  getTaskOperationalStatus,
  computeTodaySummary,
  filterCampaignHistory
} from './offer_manager_helpers.js';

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

function defaultMonthValue(todayIso) {
  return String(todayIso || getLocalTodayIso()).slice(0, 7);
}

function formatDateTimeShort(iso) {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return String(iso);
  const d = getLocalTodayIso(dt);
  const hh = String(dt.getHours()).padStart(2, '0');
  const mm = String(dt.getMinutes()).padStart(2, '0');
  return `${formatDisplayDate(d)} ${hh}:${mm}`;
}

export function mountOfferManager({ toast = () => {} } = {}) {
  const mount = document.getElementById('offerManagerMount');
  if (!mount) return null;

  let activeSubTab = 'summary'; // 'summary' | 'import' | 'history'
  let campaigns = [];
  let tasks = [];
  let importHistory = [];
  let loaded = false;
  let loadError = '';
  let writeChain = Promise.resolve();

  // Summary UI state
  let summaryFilter = 'actionable'; // 'actionable' | 'overdue' | 'due_today' | 'start' | 'expiry' | 'completed' | 'all'
  let summarySearch = '';

  // History UI state
  let historySearch = '';
  let historyTypeFilter = 'all';
  let historyStatusFilter = 'all';
  let activeDetailCampaignId = null;

  // Import draft state (never silently assumes dates from filename/sheet)
  const createEmptyDraft = () => ({
    sourceFile: '',
    sheets: [], // [{ name, rows }]
    sheetAnalyses: [],
    combinedSheetNames: [],
    combinedWarnings: [],
    selectedSheets: new Set(),
    parsedItems: [],
    duplicateRowsRemoved: 0,
    parseWarnings: [],
    campaignName: '',
    campaignType: 'festival',
    focusMonth: defaultMonthValue(getLocalTodayIso()),
    startDate: '',
    endDate: '',
    datesConfirmed: false,
    duplicateMatches: [],
    pendingSaveError: '',
    pendingStatusNote: ''
  });
  let draft = createEmptyDraft();

  function notify(msg, isError = false) {
    if (typeof toast === 'function') toast(msg);
    if (isError) {
      const box = document.getElementById('omGlobalNotice');
      if (box) {
        box.textContent = msg;
        box.className = 'notice warn';
        box.classList.remove('hidden');
      }
    }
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
    } catch (err) {
      loadError = err?.message || 'Offline storage unavailable.';
      notify(`Offer Manager storage error: ${loadError}`, true);
    }
  }

  function queueSave(payload) {
    writeChain = writeChain.catch(() => {}).then(() => writeOfferDataAtomic(payload));
    return writeChain;
  }

  function recomputeDraftItems() {
    const collected = [];
    const warnings = [];
    let dupCount = 0;

    for (const analysis of draft.sheetAnalyses) {
      if (!draft.selectedSheets.has(analysis.name)) continue;
      if (!analysis.parsed?.hasHeader) {
        warnings.push(...(analysis.parsed?.warnings || []));
        continue;
      }
      warnings.push(...(analysis.parsed?.warnings || []));
      collected.push(...(analysis.parsed?.items || []));
    }

    const dedup = deduplicateImportedItems(collected);
    dupCount = dedup.duplicateCount;
    draft.parsedItems = dedup.items;
    draft.duplicateRowsRemoved = dupCount;
    draft.parseWarnings = warnings;
    draft.duplicateMatches = [];
  }

  async function handleFileSelected(file) {
    if (!file) return;
    draft = createEmptyDraft();
    draft.sourceFile = file.name || 'offers_file';
    draft.pendingStatusNote = 'Reading file…';
    render();

    try {
      const lower = String(file.name || '').toLowerCase();
      let sheets = [];

      if (lower.endsWith('.xlsx')) {
        const parsedSheets = await parseXlsxAll(file);
        sheets = (parsedSheets || []).map((s, idx) => ({
          name: s.name || `Sheet ${idx + 1}`,
          rows: Array.isArray(s.rows) ? s.rows : []
        }));
      } else if (lower.endsWith('.csv') || lower.endsWith('.tsv') || lower.endsWith('.txt')) {
        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf);
        const encoding = detectTextEncoding(bytes);
        const text = new TextDecoder(encoding).decode(bytes);
        const delim = lower.endsWith('.tsv')
          ? '\t'
          : (text.split(/\r?\n/, 3)[0]?.includes('\t') && !text.split(/\r?\n/, 3)[0]?.includes(',') ? '\t' : ',');
        const rows = parseDelimited(text, delim);
        sheets = [{ name: file.name.replace(/\.[^.]+$/, '') || 'Sheet 1', rows }];
      } else {
        throw Error('Unsupported file format. Please choose .xlsx, .csv, .tsv, or .txt.');
      }

      if (!sheets.length) {
        throw Error('No worksheets or rows found in this file.');
      }

      const analysis = detectCombinedSummarySheets(sheets);
      draft.sheets = sheets;
      draft.sheetAnalyses = analysis.sheetAnalyses;
      draft.combinedSheetNames = analysis.combinedSheetNames;
      draft.combinedWarnings = analysis.combinedWarnings;

      // Default selection: select valid non-combined sheets to prevent accidental duplicates.
      const combinedSet = new Set(analysis.combinedSheetNames);
      const nonCombinedValid = analysis.sheetAnalyses.filter(a => a.parsed.hasHeader && a.itemCount > 0 && !combinedSet.has(a.name));
      if (nonCombinedValid.length) {
        nonCombinedValid.forEach(a => draft.selectedSheets.add(a.name));
      } else {
        analysis.sheetAnalyses
          .filter(a => a.parsed.hasHeader && a.itemCount > 0)
          .forEach(a => draft.selectedSheets.add(a.name));
      }

      // Suggest campaign name from filename (editable), NEVER auto-assume dates!
      draft.campaignName = String(file.name || '').replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim();
      draft.startDate = '';
      draft.endDate = '';
      draft.datesConfirmed = false;
      recomputeDraftItems();
      draft.pendingStatusNote = draft.parsedItems.length
        ? `Loaded ${draft.parsedItems.length} offer product(s). Set and confirm Start & End dates before saving.`
        : 'No valid offer rows detected in the selected worksheet(s).';
      draft.pendingSaveError = '';
    } catch (err) {
      draft.pendingSaveError = err?.message || 'Could not parse offer file.';
      draft.pendingStatusNote = '';
      notify(`Import failed: ${draft.pendingSaveError}`, true);
    }
    render();
  }

  function applyFocusMonthProposal() {
    const range = getMonthDateRange(draft.focusMonth);
    if (!range) {
      draft.pendingSaveError = 'Choose a valid month (YYYY-MM).';
      render();
      return;
    }
    draft.startDate = range.startDate;
    draft.endDate = range.endDate;
    draft.datesConfirmed = false; // User must explicitly confirm proposed dates
    draft.pendingSaveError = '';
    draft.pendingStatusNote = `Proposed ${formatDisplayDate(range.startDate)} to ${formatDisplayDate(range.endDate)} (inclusive). Review and tick confirmation before saving.`;
    render();
  }

  function validateDraftForSave() {
    if (!draft.sourceFile && !draft.parsedItems.length) {
      return 'Please select an Excel (.xlsx) or CSV/TSV/TXT offer file first.';
    }
    if (!draft.selectedSheets.size) {
      return 'Select at least one worksheet to import.';
    }
    if (!draft.parsedItems.length) {
      return 'No offer products found in the selected worksheet(s).';
    }
    if (!String(draft.campaignName || '').trim()) {
      return 'Please enter a Campaign Name.';
    }
    const dateCheck = validateCampaignDates(draft.startDate, draft.endDate);
    if (!dateCheck.ok) {
      return dateCheck.error;
    }
    if (!draft.datesConfirmed) {
      return 'Please tick the confirmation box confirming the Start and End dates are correct.';
    }
    return '';
  }

  async function commitCampaignSave({ mode = 'new', targetCampaignId = '' } = {}) {
    const err = validateDraftForSave();
    if (err) {
      draft.pendingSaveError = err;
      render();
      return;
    }

    const existing = mode === 'update'
      ? campaigns.find(c => c.id === targetCampaignId) || null
      : null;

    if (mode === 'new' && !targetCampaignId) {
      const matches = detectDuplicateCampaigns(campaigns, {
        name: draft.campaignName,
        type: draft.campaignType,
        sourceFile: draft.sourceFile,
        startDate: draft.startDate,
        endDate: draft.endDate,
        items: draft.parsedItems
      });
      if (matches.length && !draft.duplicateMatches.length) {
        draft.duplicateMatches = matches;
        draft.pendingSaveError = '';
        draft.pendingStatusNote = 'Possible matching campaign found. Choose to create a separate campaign or update an existing one.';
        render();
        return;
      }
    }

    try {
      const nowIso = new Date().toISOString();
      const built = buildCampaignAndTasks({
        existingCampaign: existing,
        existingTasks: tasks,
        mode: existing ? 'update' : 'new',
        name: draft.campaignName,
        type: draft.campaignType,
        startDate: draft.startDate,
        endDate: draft.endDate,
        sourceFile: draft.sourceFile,
        sheets: Array.from(draft.selectedSheets),
        items: draft.parsedItems,
        nowIso
      });

      const nextCampaigns = existing
        ? campaigns.map(c => (c.id === existing.id ? built.campaign : c))
        : [built.campaign, ...campaigns];
      const nextTasks = replaceCampaignTasks(tasks, built.campaign.id, built.tasks);
      const nextImports = [built.importRecord, ...importHistory];

      await queueSave({ campaigns: nextCampaigns, tasks: nextTasks, imports: nextImports });
      campaigns = nextCampaigns;
      tasks = nextTasks;
      importHistory = nextImports;

      const msg = existing
        ? `Updated "${built.campaign.name}" (Revision ${built.campaign.revisionCount}). Previous completions preserved.`
        : `Saved "${built.campaign.name}" with ${built.campaign.itemCount} offer product(s).`;
      draft = createEmptyDraft();
      draft.pendingStatusNote = msg;
      activeSubTab = 'summary';
      summaryFilter = 'actionable';
      notify(msg);
      render();
    } catch (saveErr) {
      draft.pendingSaveError = saveErr?.message || 'Failed to save campaign to IndexedDB.';
      notify(`Save failed: ${draft.pendingSaveError}`, true);
      render();
    }
  }

  async function handleToggleTask(taskId) {
    const idx = tasks.findIndex(t => t.id === taskId);
    if (idx < 0) return;
    const updated = toggleTaskStatus(tasks[idx], new Date().toISOString());
    const nextTasks = tasks.map((t, i) => (i === idx ? updated : t));
    try {
      await queueSave({ tasks: nextTasks });
      tasks = nextTasks;
      notify(updated.status === 'completed'
        ? `Marked ${updated.action === 'start' ? 'Start' : 'Expiry'} action completed.`
        : 'Marked task back to Pending.');
      render();
    } catch (err) {
      notify(`Could not update task: ${err?.message || 'Storage error'}`, true);
    }
  }

  async function handleDeleteCampaign(campaignId) {
    const camp = campaigns.find(c => c.id === campaignId);
    if (!camp) return;
    if (!confirm(`Delete campaign "${camp.name}" and its tracked tasks?\n\nThis cannot be undone.`)) return;
    const nextCampaigns = campaigns.filter(c => c.id !== campaignId);
    const nextTasks = tasks.filter(t => t.campaignId !== campaignId);
    try {
      await queueSave({ campaigns: nextCampaigns, tasks: nextTasks });
      campaigns = nextCampaigns;
      tasks = nextTasks;
      if (activeDetailCampaignId === campaignId) activeDetailCampaignId = null;
      notify(`Deleted campaign "${camp.name}".`);
      render();
    } catch (err) {
      notify(`Could not delete campaign: ${err?.message || 'Storage error'}`, true);
    }
  }

  function renderSummaryHtml(todayIso) {
    const summary = computeTodaySummary(campaigns, tasks, todayIso);
    const m = summary.metrics;

    const filterLabelMap = {
      actionable: `Actionable (${summary.actionableTasks.length})`,
      overdue: `Overdue (${m.overdueIncompleteTasks})`,
      due_today: `Due Today (${summary.tasks.filter(t => t.isDueToday).length})`,
      start: 'Start Actions',
      expiry: 'Expiry Actions',
      completed: 'Completed',
      all: `All (${summary.tasks.length})`
    };

    const q = summarySearch.trim().toUpperCase();
    const visibleTasks = summary.tasks.filter(t => {
      if (q) {
        const hay = `${t.productCode || ''} ${t.productName || ''} ${t.campaignName || ''} ${t.offer || ''}`.toUpperCase();
        if (!hay.includes(q)) return false;
      }
      if (summaryFilter === 'actionable') return t.operationalStatus === 'overdue' || t.isDueToday;
      if (summaryFilter === 'overdue') return t.operationalStatus === 'overdue';
      if (summaryFilter === 'due_today') return t.isDueToday;
      if (summaryFilter === 'start') return t.action === 'start';
      if (summaryFilter === 'expiry') return t.action === 'expiry';
      if (summaryFilter === 'completed') return t.status === 'completed';
      return true;
    });

    const cappedTasks = visibleTasks.slice(0, 120);
    const hasMore = visibleTasks.length > cappedTasks.length;

    const taskCardsHtml = cappedTasks.length
      ? cappedTasks.map(t => {
        const opClass = t.operationalStatus === 'completed'
          ? 'task-completed'
          : (t.operationalStatus === 'overdue' ? 'task-overdue' : 'task-pending');
        const opLabel = t.operationalStatus === 'completed'
          ? 'Completed'
          : (t.operationalStatus === 'overdue' ? 'Overdue' : 'Pending');
        const actionClass = t.action === 'expiry' ? 'action-expiry' : 'action-start';
        const actionLabel = t.action === 'expiry' ? 'Expiry Action' : 'Start Action';
        const validityLabel = getValidityBadgeLabel(t.validityStatus);
        const isDone = t.status === 'completed';

        return `
          <article class="om-task-card status-${escapeHtml(t.operationalStatus)}" data-om-task-card="${escapeHtml(t.id)}">
            <div class="om-card-top">
              <div>
                <div class="om-product-title">${escapeHtml(t.productName || t.productCode)}</div>
                <div class="om-meta-line">
                  ${t.productCode ? `<span>Code: <strong>${escapeHtml(t.productCode)}</strong></span>` : ''}
                  ${t.offer ? `<span>Offer: <strong>${escapeHtml(t.offer)}</strong></span>` : ''}
                  ${t.mrp ? `<span>MRP: ₹${escapeHtml(t.mrp)}</span>` : ''}
                  ${t.retail ? `<span>Retail: ₹${escapeHtml(t.retail)}</span>` : ''}
                </div>
              </div>
            </div>
            <div class="om-badge-row">
              <span class="om-badge ${actionClass}">${actionLabel}</span>
              <span class="om-badge ${opClass}">Task: ${opLabel}</span>
              <span class="om-badge validity-${escapeHtml(t.validityStatus)}">Offer: ${validityLabel}</span>
            </div>
            <div class="om-task-kv">
              <div>
                <small>Campaign</small>
                <span>${escapeHtml(t.campaignName)}</span>
              </div>
              <div>
                <small>Due Date</small>
                <span>${escapeHtml(formatDisplayDate(t.dueDate))}</span>
              </div>
            </div>
            ${isDone && t.completedAt ? `<div class="mini">Completed: ${escapeHtml(formatDateTimeShort(t.completedAt))}</div>` : ''}
            <button type="button" class="om-task-toggle-btn ${isDone ? 'is-done' : ''}" data-om-toggle-task="${escapeHtml(t.id)}">
              ${isDone ? '✓ Completed — Tap to mark Pending' : 'Mark Complete'}
            </button>
          </article>`;
      }).join('')
      : `<div class="om-empty">${
        !campaigns.length
          ? 'No offer campaigns saved yet. Open Import Offers to upload an Excel or CSV offer sheet.'
          : 'No tasks match this filter right now.'
      }</div>`;

    const upcomingHtml = summary.upcomingCampaigns.length
      ? summary.upcomingCampaigns.slice(0, 6).map(c => `
        <div class="om-rev-item">
          <div class="om-card-top">
            <strong>${escapeHtml(c.name)}</strong>
            <span class="om-badge validity-upcoming">In ${c.daysUntilStart}d</span>
          </div>
          <div class="om-meta-line">
            <span>${escapeHtml(getCampaignTypeLabel(c.type))}</span>
            <span>${escapeHtml(formatDisplayDate(c.startDate))} → ${escapeHtml(formatDisplayDate(c.endDate))}</span>
            <span>${Number(c.itemCount || c.items?.length || 0)} item(s)</span>
          </div>
        </div>`).join('')
      : '<div class="om-empty">No upcoming campaigns scheduled.</div>';

    return `
      <section class="card">
        <div class="section-title">
          <h2>Today's Action Queue</h2>
          <button type="button" class="action primary compact-action" id="omQuickImportBtn">+ Import Offers</button>
        </div>
        <div class="om-legend">
          <span><strong>Offer Validity:</strong> Active / Upcoming / Expiring / Expired</span>
          <span><strong>Task Status:</strong> Pending / Completed / Overdue</span>
        </div>
        <label class="field">Search tasks (product, code, campaign)
          <input id="omSummarySearch" type="search" value="${escapeHtml(summarySearch)}" placeholder="Search product, code, or campaign…" autocomplete="off">
        </label>
        <div class="om-filter-pills" role="group" aria-label="Filter offer tasks">
          ${Object.entries(filterLabelMap).map(([key, label]) => `
            <button type="button" class="om-pill-btn ${summaryFilter === key ? 'active' : ''}" data-om-sum-filter="${key}">${escapeHtml(label)}</button>
          `).join('')}
        </div>
        <div class="om-task-list" id="omTaskList">
          ${taskCardsHtml}
          ${hasMore ? `<p class="mini">Showing first ${cappedTasks.length} of ${visibleTasks.length} matching tasks. Use search to narrow down.</p>` : ''}
        </div>
      </section>

      <section class="card">
        <div class="section-title"><h2>Today's Summary</h2><span class="tag">${escapeHtml(formatDisplayDate(todayIso))}</span></div>
        <div class="om-metrics-grid">
          <button type="button" class="om-metric-tile is-clickable ${m.overdueIncompleteTasks > 0 ? 'tone-bad' : ''}" data-om-metric-filter="overdue">
            <b>${m.overdueIncompleteTasks}</b><span>Overdue Tasks</span>
          </button>
          <button type="button" class="om-metric-tile is-clickable ${m.pendingTasksToday > 0 ? 'tone-warn' : ''}" data-om-metric-filter="due_today">
            <b>${m.pendingTasksToday}</b><span>Pending Today</span>
          </button>
          <button type="button" class="om-metric-tile is-clickable tone-accent" data-om-metric-filter="start">
            <b>${m.startActionsDueToday}</b><span>Start Actions Today</span>
          </button>
          <button type="button" class="om-metric-tile is-clickable ${m.expiryActionsDueToday > 0 ? 'tone-bad' : ''}" data-om-metric-filter="expiry">
            <b>${m.expiryActionsDueToday}</b><span>Expiry Actions Today</span>
          </button>
          <button type="button" class="om-metric-tile is-clickable tone-good" data-om-metric-filter="completed">
            <b>${m.completedTasksToday}</b><span>Completed Today</span>
          </button>
          <div class="om-metric-tile">
            <b>${m.activeCampaigns}</b><span>Active Campaigns</span>
          </div>
          <div class="om-metric-tile">
            <b>${m.activeOfferItems}</b><span>Active Offer Items</span>
          </div>
          <div class="om-metric-tile">
            <b>${m.campaignsStartingToday}</b><span>Starting Today</span>
          </div>
          <div class="om-metric-tile">
            <b>${m.campaignsEndingToday}</b><span>Ending Today</span>
          </div>
          <div class="om-metric-tile">
            <b>${m.upcomingCampaigns}</b><span>Upcoming Campaigns</span>
          </div>
        </div>
      </section>

      <section class="card">
        <div class="section-title"><h2>Upcoming Campaigns</h2><span class="tag">${summary.upcomingCampaigns.length}</span></div>
        <div class="om-camp-list">${upcomingHtml}</div>
      </section>
    `;
  }

  function renderImportHtml() {
    const isFocus = isFocusCampaignType(draft.campaignType);
    const expiryPreview = draft.endDate && validateCampaignDates(draft.startDate || draft.endDate, draft.endDate).ok
      ? addDaysIso(draft.endDate, 1)
      : '';

    const sheetsHtml = draft.sheetAnalyses.length
      ? draft.sheetAnalyses.map(a => {
        const isCombined = draft.combinedSheetNames.includes(a.name);
        const checked = draft.selectedSheets.has(a.name);
        return `
          <label class="om-sheet-item ${isCombined ? 'is-combined' : ''}">
            <input type="checkbox" data-om-sheet-check="${escapeHtml(a.name)}" ${checked ? 'checked' : ''} ${!a.parsed.hasHeader ? 'disabled' : ''}>
            <div class="om-sheet-meta">
              <strong>${escapeHtml(a.name)} ${isCombined ? '<span class="om-badge task-pending">Combined Sheet</span>' : ''}</strong>
              <span>${a.parsed.hasHeader ? `${a.itemCount} item(s) · Header row ${a.parsed.headerRowIndex + 1} (${escapeHtml(a.parsed.matchedFields.join(', '))})` : 'No offer header detected'}</span>
            </div>
          </label>`;
      }).join('')
      : '';

    const combinedWarningsHtml = draft.combinedWarnings.length
      ? draft.combinedWarnings.map(w => `<div class="notice warn">${escapeHtml(w.message)}</div>`).join('')
      : '';

    const parseWarningsHtml = draft.parseWarnings.length
      ? `<div class="notice">${draft.parseWarnings.map(escapeHtml).join(' • ')}</div>`
      : '';

    const previewRowsHtml = draft.parsedItems.slice(0, 6).map(it => `
      <div class="om-preview-row">
        <strong>${escapeHtml(it.name)}</strong>
        <div class="om-meta-line">
          ${it.code ? `<span>Code: <strong>${escapeHtml(it.code)}</strong></span>` : '<span>No Code</span>'}
          ${it.category ? `<span>${escapeHtml(it.category)}</span>` : ''}
          ${it.mrp ? `<span>MRP: ₹${escapeHtml(it.mrp)}</span>` : ''}
          ${it.retail ? `<span>Retail: ₹${escapeHtml(it.retail)}</span>` : ''}
          ${it.offer ? `<span>Offer: <strong>${escapeHtml(it.offer)}</strong></span>` : ''}
        </div>
      </div>`).join('');

    const dupHtml = draft.duplicateMatches.length
      ? `
        <div class="om-dup-panel" id="omDuplicatePanel">
          <strong>Possible Existing Campaign Detected</strong>
          <p class="mini">Existing campaigns will never be silently overwritten. Choose whether to update an existing campaign (keeping revisions &amp; completion records) or create a separate campaign.</p>
          ${draft.duplicateMatches.map(m => `
            <div class="om-dup-match">
              <div>
                <strong>${escapeHtml(m.name)}</strong>
                <div class="om-meta-line">
                  <span>${escapeHtml(getCampaignTypeLabel(m.type))}</span>
                  <span>${escapeHtml(formatDisplayDate(m.startDate))} → ${escapeHtml(formatDisplayDate(m.endDate))}</span>
                  <span>${m.itemCount} item(s)</span>
                </div>
                <div class="mini">${escapeHtml(m.reasons.join(' · '))}</div>
              </div>
              <button type="button" class="action primary compact-action" data-om-update-existing="${escapeHtml(m.campaignId)}">Update Existing (Keep History)</button>
            </div>`).join('')}
          <div class="om-btn-row">
            <button type="button" class="action ghost" id="omCreateSeparateBtn">Create Separate Campaign</button>
            <button type="button" class="action ghost" id="omCancelDupBtn">Cancel</button>
          </div>
        </div>`
      : '';

    return `
      <section class="card">
        <div class="section-title"><h2>Import Offers</h2><span class="tag">.xlsx / .csv / .tsv / .txt</span></div>
        <label class="upload">
          <strong>Choose Offer File</strong>
          <span>Supports multiple sheets, title rows above headers, leading-zero codes &amp; flexible columns.</span>
          <input id="omOfferFile" type="file" accept=".xlsx,.csv,.tsv,.txt">
          <span class="file-name">${draft.sourceFile ? escapeHtml(draft.sourceFile) : 'No file selected'}</span>
        </label>
        ${draft.pendingStatusNote ? `<div class="notice compact-pill">${escapeHtml(draft.pendingStatusNote)}</div>` : ''}
        ${draft.pendingSaveError ? `<div class="notice warn">${escapeHtml(draft.pendingSaveError)}</div>` : ''}
      </section>

      ${draft.sheetAnalyses.length ? `
        <section class="card">
          <div class="section-title"><h2>Worksheets</h2><span class="tag">${draft.selectedSheets.size} / ${draft.sheetAnalyses.length} selected</span></div>
          ${combinedWarningsHtml}
          <div class="om-sheet-list">${sheetsHtml}</div>
          ${parseWarningsHtml}
          <div class="om-meta-line">
            <span>Ready to import: <strong>${draft.parsedItems.length} unique offer item(s)</strong></span>
            ${draft.duplicateRowsRemoved > 0 ? `<span>(${draft.duplicateRowsRemoved} duplicate row(s) removed)</span>` : ''}
          </div>
          ${previewRowsHtml ? `<div class="om-preview-list">${previewRowsHtml}</div>` : ''}
        </section>` : ''}

      <section class="card">
        <div class="section-title"><h2>Campaign Details &amp; Dates</h2></div>
        <label class="field">Campaign Name
          <input id="omCampaignName" type="text" value="${escapeHtml(draft.campaignName)}" placeholder="e.g. Christmas Offers Dec 2026" autocomplete="off">
        </label>
        <label class="field">Campaign Type
          <select id="omCampaignType">
            ${CAMPAIGN_TYPES.map(t => `<option value="${escapeHtml(t.id)}" ${draft.campaignType === t.id ? 'selected' : ''}>${escapeHtml(t.label)}</option>`).join('')}
          </select>
        </label>

        ${isFocus ? `
          <div class="om-btn-row" style="align-items:flex-end">
            <label class="field" style="flex:1 1 160px;margin:0">FOCUS Month (proposes 1st → last day)
              <input id="omFocusMonth" type="month" value="${escapeHtml(draft.focusMonth)}">
            </label>
            <button type="button" class="action ghost" id="omProposeFocusDatesBtn">Propose Month Dates</button>
          </div>` : ''}

        <div class="input-grid">
          <label class="field">Start Date (inclusive)
            <input id="omStartDate" type="date" value="${escapeHtml(draft.startDate)}">
          </label>
          <label class="field">End Date (inclusive)
            <input id="omEndDate" type="date" value="${escapeHtml(draft.endDate)}">
          </label>
        </div>

        ${expiryPreview ? `<div class="notice compact-pill">Inclusive validity: ${escapeHtml(formatDisplayDate(draft.startDate || draft.endDate))} – ${escapeHtml(formatDisplayDate(draft.endDate))} · <strong>Expiry action due: ${escapeHtml(formatDisplayDate(expiryPreview))}</strong> (day after End Date)</div>` : '<div class="notice compact-pill">Dates are never assumed automatically from filenames or sheet names.</div>'}

        <label class="om-confirm-check">
          <input type="checkbox" id="omConfirmDates" ${draft.datesConfirmed ? 'checked' : ''}>
          <span>I confirm the Campaign Start Date (${escapeHtml(draft.startDate ? formatDisplayDate(draft.startDate) : 'not set')}) and End Date (${escapeHtml(draft.endDate ? formatDisplayDate(draft.endDate) : 'not set')}) are correct.</span>
        </label>

        ${dupHtml}

        <div class="om-btn-row">
          <button type="button" class="action primary" id="omSaveCampaignBtn">Save Campaign</button>
          <button type="button" class="action ghost" id="omResetImportBtn">Reset Form</button>
        </div>
      </section>
    `;
  }

  function renderCampaignDetailHtml(camp, todayIso) {
    const validity = getCampaignValidityStatus(camp, todayIso);
    const campTasks = tasks.filter(t => t.campaignId === camp.id);
    const taskByKey = new Map(campTasks.map(t => [`${t.itemKey}::${t.action}`, t]));
    const revisions = Array.isArray(camp.revisions) ? camp.revisions : [];

    return `
      <section class="card" id="omCampaignDetail">
        <div class="section-title">
          <h2>${escapeHtml(camp.name)}</h2>
          <button type="button" class="action ghost compact-action" id="omBackToHistoryBtn">← Back</button>
        </div>
        <div class="om-badge-row">
          <span class="om-badge validity-${escapeHtml(validity)}">Offer: ${getValidityBadgeLabel(validity)}</span>
          <span class="om-badge">${escapeHtml(getCampaignTypeLabel(camp.type))}</span>
          <span class="om-badge">Rev ${Number(camp.revisionCount || 1)}</span>
        </div>
        <div class="om-task-kv">
          <div><small>Validity (Inclusive)</small><span>${escapeHtml(formatDisplayDate(camp.startDate))} → ${escapeHtml(formatDisplayDate(camp.endDate))}</span></div>
          <div><small>Expiry Action Due</small><span>${escapeHtml(formatDisplayDate(camp.expiryActionDate || addDaysIso(camp.endDate, 1)))}</span></div>
          <div><small>Source File</small><span>${escapeHtml(camp.sourceFile || '—')}</span></div>
          <div><small>Imported / Updated</small><span>${escapeHtml(formatDateTimeShort(camp.updatedAt || camp.importedAt))}</span></div>
        </div>
        ${Array.isArray(camp.sheets) && camp.sheets.length ? `<div class="mini">Worksheet(s): ${escapeHtml(camp.sheets.join(', '))}</div>` : ''}

        ${revisions.length ? `
          <details class="correction">
            <summary>Previous Revisions (${revisions.length})</summary>
            <div class="om-camp-list" style="margin-top:8px">
              ${revisions.map(r => `
                <div class="om-rev-item">
                  <strong>Rev ${Number(r.revisionNumber || 1)}</strong> · replaced ${escapeHtml(formatDateTimeShort(r.savedAt))}
                  <div class="mini">${escapeHtml(r.previousName || '')} · ${escapeHtml(formatDisplayDate(r.previousStartDate))} → ${escapeHtml(formatDisplayDate(r.previousEndDate))} · ${Number(r.previousItemCount || 0)} item(s) · ${escapeHtml(r.previousSourceFile || '')}</div>
                </div>`).join('')}
            </div>
          </details>` : ''}

        <div class="section-title" style="margin-top:6px"><h3>Products (${(camp.items || []).length})</h3></div>
        <div class="om-detail-items">
          ${(camp.items || []).map(it => {
            const st = taskByKey.get(`${it.itemKey}::start`);
            const ex = taskByKey.get(`${it.itemKey}::expiry`);
            const stDone = st?.status === 'completed';
            const exDone = ex?.status === 'completed';
            const stOp = st ? getTaskOperationalStatus(st, todayIso) : 'pending';
            const exOp = ex ? getTaskOperationalStatus(ex, todayIso) : 'pending';
            return `
              <div class="om-item-row">
                <div class="om-product-title">${escapeHtml(it.name || it.code)}</div>
                <div class="om-meta-line">
                  ${it.code ? `<span>Code: <strong>${escapeHtml(it.code)}</strong></span>` : ''}
                  ${it.category ? `<span>${escapeHtml(it.category)}</span>` : ''}
                  ${it.mrp ? `<span>MRP: ₹${escapeHtml(it.mrp)}</span>` : ''}
                  ${it.retail ? `<span>Retail: ₹${escapeHtml(it.retail)}</span>` : ''}
                  ${it.offer ? `<span>Offer: <strong>${escapeHtml(it.offer)}</strong></span>` : ''}
                </div>
                <div class="om-btn-row">
                  ${st ? `<button type="button" class="om-compact-toggle ${stDone ? 'is-done' : ''}" data-om-toggle-task="${escapeHtml(st.id)}">Start: ${stDone ? '✓ Done' : (stOp === 'overdue' ? 'Overdue' : 'Pending')}</button>` : ''}
                  ${ex ? `<button type="button" class="om-compact-toggle ${exDone ? 'is-done' : ''}" data-om-toggle-task="${escapeHtml(ex.id)}">Expiry: ${exDone ? '✓ Done' : (exOp === 'overdue' ? 'Overdue' : 'Pending')}</button>` : ''}
                </div>
              </div>`;
          }).join('')}
        </div>

        <button type="button" class="action ghost danger-text" data-om-delete-campaign="${escapeHtml(camp.id)}">Delete Campaign</button>
      </section>
    `;
  }

  function renderHistoryHtml(todayIso) {
    if (activeDetailCampaignId) {
      const found = campaigns.find(c => c.id === activeDetailCampaignId);
      if (found) return renderCampaignDetailHtml(found, todayIso);
      activeDetailCampaignId = null;
    }

    const filtered = filterCampaignHistory(campaigns, {
      search: historySearch,
      type: historyTypeFilter,
      status: historyStatusFilter
    }, todayIso);

    const listHtml = filtered.length
      ? filtered.map(c => {
        const cTasks = tasks.filter(t => t.campaignId === c.id);
        const doneCount = cTasks.filter(t => t.status === 'completed').length;
        const overdueCount = cTasks.filter(t => getTaskOperationalStatus(t, todayIso) === 'overdue').length;
        return `
          <article class="om-camp-card" data-om-campaign-card="${escapeHtml(c.id)}">
            <div class="om-card-top">
              <div>
                <div class="om-product-title">${escapeHtml(c.name)}</div>
                <div class="om-meta-line">
                  <span>${escapeHtml(getCampaignTypeLabel(c.type))}</span>
                  <span>${Number(c.itemCount || c.items?.length || 0)} item(s)</span>
                </div>
              </div>
              <span class="om-badge validity-${escapeHtml(c.validityStatus)}">${getValidityBadgeLabel(c.validityStatus)}</span>
            </div>
            <div class="om-meta-line">
              <span>Valid: <strong>${escapeHtml(formatDisplayDate(c.startDate))} → ${escapeHtml(formatDisplayDate(c.endDate))}</strong></span>
              <span>Tasks: ${doneCount}/${cTasks.length} done${overdueCount ? ` · ${overdueCount} overdue` : ''}</span>
            </div>
            <div class="mini">File: ${escapeHtml(c.sourceFile || '—')} · Imported: ${escapeHtml(formatDateTimeShort(c.updatedAt || c.importedAt))}${c.revisions?.length ? ` · Rev ${c.revisionCount}` : ''}</div>
            <div class="om-btn-row">
              <button type="button" class="action primary compact-action" data-om-open-campaign="${escapeHtml(c.id)}">Open Campaign</button>
              <button type="button" class="action ghost compact-action danger-text" data-om-delete-campaign="${escapeHtml(c.id)}">Delete</button>
            </div>
          </article>`;
      }).join('')
      : `<div class="om-empty">${campaigns.length ? 'No campaigns match these filters.' : 'No saved campaigns yet.'}</div>`;

    return `
      <section class="card">
        <div class="section-title"><h2>Campaign History</h2><span class="tag">${filtered.length} / ${campaigns.length}</span></div>
        <div class="om-filter-grid">
          <label class="field">Search campaign name
            <input id="omHistorySearch" type="search" value="${escapeHtml(historySearch)}" placeholder="Search name…" autocomplete="off">
          </label>
          <label class="field">Campaign type
            <select id="omHistoryType">
              <option value="all" ${historyTypeFilter === 'all' ? 'selected' : ''}>All Types</option>
              ${CAMPAIGN_TYPES.map(t => `<option value="${escapeHtml(t.id)}" ${historyTypeFilter === t.id ? 'selected' : ''}>${escapeHtml(t.label)}</option>`).join('')}
            </select>
          </label>
          <label class="field">Offer status
            <select id="omHistoryStatus">
              <option value="all" ${historyStatusFilter === 'all' ? 'selected' : ''}>All Statuses</option>
              <option value="active" ${historyStatusFilter === 'active' ? 'selected' : ''}>Active (incl. Expiring)</option>
              <option value="upcoming" ${historyStatusFilter === 'upcoming' ? 'selected' : ''}>Upcoming</option>
              <option value="expired" ${historyStatusFilter === 'expired' ? 'selected' : ''}>Expired</option>
            </select>
          </label>
        </div>
        <div class="om-camp-list">${listHtml}</div>
      </section>
    `;
  }

  function bindEvents() {
    mount.querySelectorAll('[data-om-subtab]').forEach(btn => {
      btn.addEventListener('click', () => {
        activeSubTab = btn.dataset.omSubtab;
        if (activeSubTab !== 'history') activeDetailCampaignId = null;
        render();
      });
    });

    document.getElementById('omQuickImportBtn')?.addEventListener('click', () => {
      activeSubTab = 'import';
      render();
    });

    document.getElementById('omSummarySearch')?.addEventListener('input', e => {
      summarySearch = e.target.value;
      const caret = e.target.selectionStart;
      render();
      const el = document.getElementById('omSummarySearch');
      if (el) { el.focus(); try { el.setSelectionRange(caret, caret); } catch {} }
    });

    mount.querySelectorAll('[data-om-sum-filter]').forEach(btn => {
      btn.addEventListener('click', () => {
        summaryFilter = btn.dataset.omSumFilter;
        render();
      });
    });

    mount.querySelectorAll('[data-om-metric-filter]').forEach(btn => {
      btn.addEventListener('click', () => {
        summaryFilter = btn.dataset.omMetricFilter;
        render();
        document.getElementById('omTaskList')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });

    mount.querySelectorAll('[data-om-toggle-task]').forEach(btn => {
      btn.addEventListener('click', () => handleToggleTask(btn.dataset.omToggleTask));
    });

    document.getElementById('omOfferFile')?.addEventListener('change', e => {
      const f = e.target.files?.[0];
      if (f) handleFileSelected(f);
    });

    mount.querySelectorAll('[data-om-sheet-check]').forEach(chk => {
      chk.addEventListener('change', () => {
        const name = chk.dataset.omSheetCheck;
        if (chk.checked) draft.selectedSheets.add(name);
        else draft.selectedSheets.delete(name);
        recomputeDraftItems();
        render();
      });
    });

    document.getElementById('omCampaignName')?.addEventListener('input', e => {
      draft.campaignName = e.target.value;
      draft.duplicateMatches = [];
    });

    document.getElementById('omCampaignType')?.addEventListener('change', e => {
      draft.campaignType = e.target.value;
      draft.duplicateMatches = [];
      render();
    });

    document.getElementById('omFocusMonth')?.addEventListener('change', e => {
      draft.focusMonth = e.target.value;
    });

    document.getElementById('omProposeFocusDatesBtn')?.addEventListener('click', applyFocusMonthProposal);

    document.getElementById('omStartDate')?.addEventListener('change', e => {
      draft.startDate = e.target.value;
      draft.datesConfirmed = false;
      draft.duplicateMatches = [];
      draft.pendingSaveError = '';
      render();
    });

    document.getElementById('omEndDate')?.addEventListener('change', e => {
      draft.endDate = e.target.value;
      draft.datesConfirmed = false;
      draft.duplicateMatches = [];
      draft.pendingSaveError = '';
      render();
    });

    document.getElementById('omConfirmDates')?.addEventListener('change', e => {
      draft.datesConfirmed = !!e.target.checked;
      draft.pendingSaveError = '';
    });

    document.getElementById('omSaveCampaignBtn')?.addEventListener('click', () => commitCampaignSave({ mode: 'new' }));
    document.getElementById('omResetImportBtn')?.addEventListener('click', () => {
      draft = createEmptyDraft();
      render();
    });

    mount.querySelectorAll('[data-om-update-existing]').forEach(btn => {
      btn.addEventListener('click', () => commitCampaignSave({
        mode: 'update',
        targetCampaignId: btn.dataset.omUpdateExisting
      }));
    });

    document.getElementById('omCreateSeparateBtn')?.addEventListener('click', () => commitCampaignSave({
      mode: 'new',
      targetCampaignId: '__force_new__'
    }));

    document.getElementById('omCancelDupBtn')?.addEventListener('click', () => {
      draft.duplicateMatches = [];
      render();
    });

    document.getElementById('omHistorySearch')?.addEventListener('input', e => {
      historySearch = e.target.value;
      const caret = e.target.selectionStart;
      render();
      const el = document.getElementById('omHistorySearch');
      if (el) { el.focus(); try { el.setSelectionRange(caret, caret); } catch {} }
    });

    document.getElementById('omHistoryType')?.addEventListener('change', e => {
      historyTypeFilter = e.target.value;
      render();
    });

    document.getElementById('omHistoryStatus')?.addEventListener('change', e => {
      historyStatusFilter = e.target.value;
      render();
    });

    mount.querySelectorAll('[data-om-open-campaign]').forEach(btn => {
      btn.addEventListener('click', () => {
        activeDetailCampaignId = btn.dataset.omOpenCampaign;
        render();
      });
    });

    document.getElementById('omBackToHistoryBtn')?.addEventListener('click', () => {
      activeDetailCampaignId = null;
      render();
    });

    mount.querySelectorAll('[data-om-delete-campaign]').forEach(btn => {
      btn.addEventListener('click', () => handleDeleteCampaign(btn.dataset.omDeleteCampaign));
    });
  }

  function render() {
    const todayIso = getLocalTodayIso();
    let bodyHtml = '';
    if (loadError) {
      bodyHtml = `<div class="card"><div class="notice warn">Offline storage unavailable: ${escapeHtml(loadError)}</div></div>`;
    } else if (activeSubTab === 'import') {
      bodyHtml = renderImportHtml();
    } else if (activeSubTab === 'history') {
      bodyHtml = renderHistoryHtml(todayIso);
    } else {
      bodyHtml = renderSummaryHtml(todayIso);
    }

    mount.innerHTML = `
      <div class="om-shell" id="offerManagerShell">
        <section class="card om-header-card">
          <div>
            <div class="eyebrow">AUREM / OFFER MANAGER</div>
            <h1>Offer Date Manager</h1>
          </div>
          <span class="om-today-pill">Today: ${escapeHtml(formatDisplayDate(todayIso))}</span>
        </section>
        <div id="omGlobalNotice" class="notice hidden" role="status"></div>
        <nav class="om-subtabs" aria-label="Offer Manager sections">
          <button type="button" id="omTabSummary" class="om-subtab-btn ${activeSubTab === 'summary' ? 'active' : ''}" data-om-subtab="summary">Today's Summary</button>
          <button type="button" id="omTabImport" class="om-subtab-btn ${activeSubTab === 'import' ? 'active' : ''}" data-om-subtab="import">Import Offers</button>
          <button type="button" id="omTabHistory" class="om-subtab-btn ${activeSubTab === 'history' ? 'active' : ''}" data-om-subtab="history">Campaign History</button>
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

  window.auremRenderOfferManager = show;
  window.auremOfferManagerRefresh = refresh;
  window.auremSetOfferSubTab = sub => {
    if (sub === 'summary' || sub === 'import' || sub === 'history') {
      activeSubTab = sub;
      if (sub !== 'history') activeDetailCampaignId = null;
      show();
    }
  };

  return { show, refresh };
}
