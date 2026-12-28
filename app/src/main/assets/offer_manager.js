/* ============================================================================
 * AUREM Phase 1 — Offer Date Manager Module (Streamlined Productivity UI)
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
  filterCampaignHistory,
  extractFocusItemsFromContext,
  compareOfferItems,
  parseOfferOcrText,
  classifyCompactOfferGroup,
  isLegacyBinaryXls,
  parseHtmlTableRows
} from './offer_manager_helpers.js';
import {
  DEFAULT_REMINDER_TIME,
  hasNativeReminders,
  getReminderPermissionStatus,
  requestReminderPermission,
  buildReminderTimestampMs,
  formatReminderLabel,
  scheduleSharedReminder,
  cancelSharedReminder
} from './reminders.js';

const DB_NAME = 'AUREM_Offline_Data';
const STORE_NAME = 'data';
const DAILY_REMINDER_KEY = 'auremOfferDailyReminderV1';

const DOUBLE_TICK_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.5 12.5 5.5 16.5 14 7"/><path d="M8 12.5 12 16.5 22.5 6"/></svg>';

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

function loadDailyReminderPref() {
  try {
    const raw = localStorage.getItem(DAILY_REMINDER_KEY);
    if (!raw) return { enabled: false, time: DEFAULT_REMINDER_TIME, date: '' };
    const parsed = JSON.parse(raw);
    return {
      enabled: !!parsed.enabled,
      time: /^\d{2}:\d{2}$/.test(parsed.time || '') ? parsed.time : DEFAULT_REMINDER_TIME,
      date: String(parsed.date || '')
    };
  } catch {
    return { enabled: false, time: DEFAULT_REMINDER_TIME, date: '' };
  }
}

function saveDailyReminderPref(pref) {
  try { localStorage.setItem(DAILY_REMINDER_KEY, JSON.stringify(pref)); } catch {}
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

  let activeSubTab = 'summary'; // 'summary' | 'import' | 'history'
  let campaigns = [];
  let tasks = [];
  let importHistory = [];
  let loaded = false;
  let loadError = '';
  let writeChain = Promise.resolve();

  // Summary UI state
  let summaryFilter = 'to_start'; // 'to_start' | 'running' | 'to_close' | 'all'
  let summarySearch = '';
  let activeDetailTaskId = null;
  let dailyPref = loadDailyReminderPref();
  let dailyPanelOpen = false;
  let dailyStatusMsg = '';

  // History UI state
  let historySearch = '';
  let historyTypeFilter = 'all';
  let historyStatusFilter = 'all';
  let activeDetailCampaignId = null;

  const createEmptyDraft = () => ({
    sourceFile: '',
    sheets: [],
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
    datesOpen: false,
    startDate: '',
    endDate: '',
    reminderOpen: false,
    reminderEnabled: false,
    reminderDate: '',
    reminderTime: DEFAULT_REMINDER_TIME,
    comparison: null,
    comparisonFilter: 'all',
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

  function safeContext() {
    try { return getContext() || {}; } catch { return {}; }
  }

  function getLiveSnapshotsIfVerified() {
    try {
      const live = window.auremGetRsoftLiveSnapshots?.();
      return live && typeof live === 'object' ? live : null;
    } catch {
      return null;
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
    draft.parsedItems = dedup.items;
    draft.duplicateRowsRemoved = dedup.duplicateCount;
    draft.parseWarnings = warnings;
    draft.duplicateMatches = [];
    draft.comparison = null;
  }

  function runComparison() {
    if (!draft.parsedItems.length) {
      draft.pendingSaveError = 'Load a file, photo, or FOCUS list first to compare.';
      render();
      return;
    }
    draft.comparison = compareOfferItems(draft.parsedItems, safeContext(), {
      liveSnapshots: getLiveSnapshotsIfVerified()
    });
    draft.comparisonFilter = 'all';
    draft.pendingSaveError = '';
    const c = draft.comparison.counts;
    draft.pendingStatusNote = `Compare Only result (not saved): ${c.matched} matched, ${c.need_update} need update, ${c.not_found} not found, ${c.needs_review} need review.`;
    render();
  }

  async function handleFileSelected(file) {
    if (!file) return;
    draft = createEmptyDraft();
    draft.sourceFile = file.name || 'offers_file';
    draft.pendingStatusNote = 'Reading file…';
    render();

    try {
      const lower = String(file.name || '').toLowerCase();
      const isImage = /^image\//i.test(file.type || '') || /\.(png|jpe?g|webp|bmp|heic)$/i.test(lower);
      let sheets = [];

      if (isImage) {
        draft.pendingStatusNote = 'Scanning photo with on-device OCR…';
        render();
        const rawB64 = await fileToRawBase64(file);
        const ocrText = await runOfferOcr(rawB64);
        const parsedOcr = parseOfferOcrText(ocrText);
        if (!parsedOcr.items.length) {
          throw Error('No readable offer lines detected in this image. Try a clearer crop or import Excel/CSV.');
        }
        draft.parsedItems = parsedOcr.items;
        draft.campaignName = String(file.name || 'Photo Offer').replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim();
        draft.parseWarnings = ['OCR rows were extracted automatically — review flagged items carefully before acting or saving.'];
        if (parsedOcr.detectedDate) {
          draft.parseWarnings.push(`Date text seen in photo: ${formatDisplayDate(parsedOcr.detectedDate)} (not applied automatically).`);
        }
        draft.comparison = compareOfferItems(draft.parsedItems, safeContext(), {
          liveSnapshots: getLiveSnapshotsIfVerified()
        });
        draft.pendingStatusNote = `OCR extracted ${parsedOcr.items.length} line(s) — Compare Only (not saved yet).`;
        draft.pendingSaveError = '';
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
          throw Error('Legacy binary .xls (Excel 97–2003 OLE2) cannot be parsed offline. Save/export as .xlsx or .csv and re-import.');
        }
        const encoding = detectTextEncoding(bytes);
        const text = new TextDecoder(encoding).decode(bytes);
        let rows = [];
        if (/<tr[\s>]/i.test(text)) {
          rows = parseHtmlTableRows(text);
        } else {
          const delim = text.split(/\r?\n/, 3)[0]?.includes('\t') ? '\t' : ',';
          rows = parseDelimited(text, delim);
        }
        sheets = [{ name: file.name.replace(/\.[^.]+$/, '') || 'Sheet 1', rows }];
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
      if (nonCombinedValid.length) {
        nonCombinedValid.forEach(a => draft.selectedSheets.add(a.name));
      } else {
        analysis.sheetAnalyses
          .filter(a => a.parsed.hasHeader && a.itemCount > 0)
          .forEach(a => draft.selectedSheets.add(a.name));
      }

      draft.campaignName = String(file.name || '').replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim();
      recomputeDraftItems();
      if (draft.parsedItems.length) {
        draft.comparison = compareOfferItems(draft.parsedItems, safeContext(), {
          liveSnapshots: getLiveSnapshotsIfVerified()
        });
        draft.pendingStatusNote = `Loaded ${draft.parsedItems.length} item(s) — Compare Only (not saved yet). Tap Save Offer only if you want to keep it.`;
      } else {
        draft.pendingStatusNote = 'No valid offer rows detected in selected sheet(s).';
      }
      draft.pendingSaveError = '';
    } catch (err) {
      draft.pendingSaveError = err?.message || 'Could not parse offer file.';
      draft.pendingStatusNote = '';
      notify(`Import failed: ${draft.pendingSaveError}`, true);
    }
    render();
  }

  async function handleSyncFocusFromContext() {
    const ctx = safeContext();
    const { core, noncore } = extractFocusItemsFromContext(ctx);
    if (!core.length && !noncore.length) {
      notify('No imported CORE or NON-CORE FOCUS list found yet.', true);
      return;
    }

    const nowIso = new Date().toISOString();
    let nextCampaigns = [...campaigns];
    let nextTasks = [...tasks];
    let nextImports = [...importHistory];
    let syncedGroups = 0;

    for (const group of [
      { type: 'core_focus', name: 'CORE FOCUS', items: core },
      { type: 'noncore_focus', name: 'NON-CORE FOCUS', items: noncore }
    ]) {
      if (!group.items.length) continue;
      const existing = nextCampaigns.find(c => c.type === group.type && c.sourceFile === 'AUREM_IMPORTED_FOCUS') || null;
      const built = buildCampaignAndTasks({
        existingCampaign: existing,
        existingTasks: nextTasks,
        mode: existing ? 'update' : 'new',
        name: existing ? existing.name : group.name,
        type: group.type,
        startDate: existing?.startDate || '',
        endDate: existing?.endDate || '',
        optionalDates: true,
        reminderEnabled: !!existing?.reminderEnabled,
        reminderDate: existing?.reminderDate || '',
        reminderTime: existing?.reminderTime || DEFAULT_REMINDER_TIME,
        reminderId: existing?.reminderId || '',
        sourceFile: 'AUREM_IMPORTED_FOCUS',
        sheets: [group.name],
        items: group.items,
        nowIso
      });
      nextCampaigns = existing
        ? nextCampaigns.map(c => (c.id === existing.id ? built.campaign : c))
        : [built.campaign, ...nextCampaigns];
      nextTasks = replaceCampaignTasks(nextTasks, built.campaign.id, built.tasks);
      nextImports = [built.importRecord, ...nextImports];
      syncedGroups++;
    }

    try {
      await queueSave({ campaigns: nextCampaigns, tasks: nextTasks, imports: nextImports });
      campaigns = nextCampaigns;
      tasks = nextTasks;
      importHistory = nextImports;
      notify(`Synced ${syncedGroups} FOCUS group(s) from existing imports. Previous confirmations preserved.`);
      render();
    } catch (err) {
      notify(`Could not sync FOCUS: ${err?.message || 'Storage error'}`, true);
    }
  }

  function applyFocusMonthProposal() {
    const range = getMonthDateRange(draft.focusMonth);
    if (!range) {
      draft.pendingSaveError = 'Choose a valid month (YYYY-MM).';
      render();
      return;
    }
    draft.datesOpen = true;
    draft.startDate = range.startDate;
    draft.endDate = range.endDate;
    draft.pendingSaveError = '';
    draft.pendingStatusNote = `Applied ${formatDisplayDate(range.startDate)} → ${formatDisplayDate(range.endDate)} (optional dates).`;
    render();
  }

  function validateDraftForSave() {
    if (!draft.parsedItems.length) return 'No offer products loaded to save.';
    if (draft.sheetAnalyses.length && !draft.selectedSheets.size) return 'Select at least one worksheet to save.';
    if (!String(draft.campaignName || '').trim()) return 'Please enter a Campaign Name.';
    if (draft.startDate || draft.endDate) {
      const dc = validateCampaignDates(draft.startDate, draft.endDate, { optional: true });
      if (!dc.ok) return dc.error;
    }
    if (draft.reminderEnabled) {
      const rDate = draft.reminderDate || draft.endDate || nextFutureDateForTime(draft.reminderTime);
      const ts = buildReminderTimestampMs(rDate, draft.reminderTime);
      if (!ts || ts <= Date.now()) return 'Choose a future reminder date & time, or turn off Reminder.';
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
        draft.pendingStatusNote = 'Matching campaign exists. Update it or create a separate campaign.';
        render();
        return;
      }
    }

    try {
      const nowIso = new Date().toISOString();
      const effectiveReminderDate = draft.reminderEnabled
        ? (draft.reminderDate || draft.endDate || nextFutureDateForTime(draft.reminderTime))
        : '';
      const built = buildCampaignAndTasks({
        existingCampaign: existing,
        existingTasks: tasks,
        mode: existing ? 'update' : 'new',
        name: draft.campaignName,
        type: draft.campaignType,
        startDate: draft.startDate,
        endDate: draft.endDate,
        optionalDates: true,
        reminderEnabled: draft.reminderEnabled,
        reminderDate: effectiveReminderDate,
        reminderTime: draft.reminderTime || DEFAULT_REMINDER_TIME,
        reminderId: existing?.reminderId || '',
        sourceFile: draft.sourceFile || 'Manual / Photo Offer',
        sheets: draft.selectedSheets.size ? Array.from(draft.selectedSheets) : ['Offer List'],
        items: draft.parsedItems,
        nowIso
      });

      let reminderNote = '';
      if (built.campaign.reminderEnabled && built.campaign.reminderDate) {
        const ts = buildReminderTimestampMs(built.campaign.reminderDate, built.campaign.reminderTime);
        if (ts && ts > Date.now()) {
          const rRes = scheduleSharedReminder({
            id: built.campaign.reminderId,
            module: 'offers',
            refId: built.campaign.id,
            title: `Offer Reminder: ${built.campaign.name}`,
            body: `Check ${built.campaign.itemCount} item(s) in R-SOFT.`,
            triggerAtMs: ts
          });
          if (rRes.mode === 'inexact') reminderNote = ' (Inexact alarm mode)';
          else if (rRes.mode === 'saved_only') reminderNote = ' (Saved in app; OS alerts require Android)';
          else if (rRes.notificationsEnabled === false) reminderNote = ' (Enable notifications in Android Settings)';
        }
      }

      const nextCampaigns = existing
        ? campaigns.map(c => (c.id === existing.id ? built.campaign : c))
        : [built.campaign, ...campaigns];
      const nextTasks = replaceCampaignTasks(tasks, built.campaign.id, built.tasks);
      const nextImports = [built.importRecord, ...importHistory];

      await queueSave({ campaigns: nextCampaigns, tasks: nextTasks, imports: nextImports });
      campaigns = nextCampaigns;
      tasks = nextTasks;
      importHistory = nextImports;

      const msg = `${existing ? 'Updated' : 'Saved'} "${built.campaign.name}" (${built.campaign.itemCount} item(s))${reminderNote}.`;
      draft = createEmptyDraft();
      activeSubTab = 'summary';
      summaryFilter = 'to_start';
      notify(msg);
      render();
    } catch (saveErr) {
      draft.pendingSaveError = saveErr?.message || 'Failed to save campaign.';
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
        ? `Confirmed ${updated.action === 'expiry' ? 'closing' : 'R-SOFT update'} for ${updated.productName || updated.productCode}.`
        : 'Marked back to pending.');
      if (activeDetailTaskId === taskId) render();
      else updateSummaryListDom();
    } catch (err) {
      notify(`Could not update task: ${err?.message || 'Storage error'}`, true);
    }
  }

  async function handleDeleteCampaign(campaignId) {
    const camp = campaigns.find(c => c.id === campaignId);
    if (!camp) return;
    if (!confirm(`Delete campaign "${camp.name}" and its tracked tasks?\n\nThis cannot be undone.`)) return;
    if (camp.reminderId) cancelSharedReminder(camp.reminderId);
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

  function handleSaveDailyReminder() {
    const timeVal = document.getElementById('omDailyTime')?.value || dailyPref.time || DEFAULT_REMINDER_TIME;
    const enabled = !!document.getElementById('omDailyEnabled')?.checked;
    dailyPref = { enabled, time: timeVal, date: enabled ? nextFutureDateForTime(timeVal) : '' };
    saveDailyReminderPref(dailyPref);

    if (!enabled) {
      cancelSharedReminder('offer_daily_summary');
      dailyStatusMsg = 'Daily summary reminder turned off.';
      notify(dailyStatusMsg);
      render();
      return;
    }

    const ts = buildReminderTimestampMs(dailyPref.date, dailyPref.time);
    const counts = getCompactCounts(getLocalTodayIso());
    const res = scheduleSharedReminder({
      id: 'offer_daily_summary',
      module: 'offers',
      refId: 'summary',
      title: 'AUREM Daily Offer Summary',
      body: `${counts.to_start} to start · ${counts.to_close} to close · ${counts.running} running`,
      triggerAtMs: ts
    });
    if (!res.ok) {
      dailyStatusMsg = res.error || 'Could not schedule reminder.';
    } else if (res.mode === 'saved_only') {
      dailyStatusMsg = `Reminder saved for ${formatReminderLabel(dailyPref.date, dailyPref.time)}. OS alerts require the Android app.`;
    } else {
      const modeNote = res.mode === 'inexact' ? ' (inexact alarm — exact permission disabled)' : '';
      const permNote = res.notificationsEnabled === false ? ' Notification permission is currently off.' : '';
      dailyStatusMsg = `Scheduled for ${formatReminderLabel(dailyPref.date, dailyPref.time)}${modeNote}.${permNote}`;
    }
    render();
  }

  function getCompactCounts(todayIso) {
    const campMap = new Map(campaigns.map(c => [c.id, c]));
    const counts = { to_start: 0, running: 0, to_close: 0, all: 0 };
    for (const t of tasks) {
      if (!t || !t.id) continue;
      counts.all++;
      const g = classifyCompactOfferGroup(t, campMap.get(t.campaignId), todayIso);
      if (g in counts) counts[g]++;
    }
    return counts;
  }

  function buildSummaryListHtml(todayIso) {
    const campMap = new Map(campaigns.map(c => [c.id, c]));
    const q = summarySearch.trim().toUpperCase();
    const grouped = new Map();
    let totalShown = 0;

    for (const t of tasks) {
      if (!t || !t.id) continue;
      const camp = campMap.get(t.campaignId);
      const groupKey = classifyCompactOfferGroup(t, camp, todayIso);
      if (summaryFilter !== 'all' && groupKey !== summaryFilter) continue;
      if (q) {
        const hay = `${t.productCode || ''} ${t.productName || ''} ${t.campaignName || ''} ${t.offer || ''}`.toUpperCase();
        if (!hay.includes(q)) continue;
      }
      totalShown++;
      if (totalShown > 160) continue;
      const cId = t.campaignId || 'other';
      if (!grouped.has(cId)) {
        grouped.set(cId, {
          name: camp?.name || t.campaignName || 'Offers',
          type: camp?.type || t.campaignType || 'other',
          items: []
        });
      }
      grouped.get(cId).items.push({ task: t, camp, groupKey });
    }

    if (!grouped.size) {
      return {
        totalShown: 0,
        html: `<div class="om-empty">${
          !campaigns.length
            ? 'No offers saved yet. Sync imported FOCUS or use Import / Compare.'
            : 'No items in this filter.'
        }</div>`
      };
    }

    const parts = [];
    for (const [cId, grp] of grouped.entries()) {
      const rows = grp.items.map(({ task: t, groupKey }) => {
        const isDone = t.status === 'completed';
        const priceBit = t.retail ? `₹${escapeHtml(t.retail)}` : (t.mrp ? `MRP ₹${escapeHtml(t.mrp)}` : '');
        const dateBit = t.dueDate ? escapeHtml(formatDisplayDate(t.dueDate)) : '';
        const metaParts = [
          t.productCode ? escapeHtml(t.productCode) : '',
          priceBit,
          t.offer && t.offer !== grp.name ? escapeHtml(t.offer) : '',
          dateBit ? `${t.action === 'expiry' ? 'Close ' : ''}${dateBit}` : ''
        ].filter(Boolean).join(' · ');

        return `
          <div class="om-compact-row ${isDone ? 'is-done' : ''} ${groupKey === 'to_close' && !isDone ? 'is-close' : ''}">
            <button type="button" class="om-row-main" data-om-open-task="${escapeHtml(t.id)}">
              <span class="om-row-name">${escapeHtml(t.productName || t.productCode || 'Item')}</span>
              <span class="om-row-sub">${metaParts || 'Tap for details'}</span>
            </button>
            <button type="button" class="om-tick-btn ${isDone ? 'is-done' : ''}" data-om-toggle-task="${escapeHtml(t.id)}" aria-label="${isDone ? 'Mark pending' : 'Confirm updated in R-SOFT'}" title="${isDone ? 'Confirmed' : 'Confirm R-SOFT update'}">${DOUBLE_TICK_SVG}</button>
          </div>`;
      }).join('');

      parts.push(`
        <div class="om-group-block" data-om-group="${escapeHtml(cId)}">
          <div class="om-group-head">
            <strong>${escapeHtml(grp.name)}</strong>
            <span>${grp.items.length}</span>
          </div>
          <div class="om-compact-list">${rows}</div>
        </div>`);
    }

    if (totalShown > 160) {
      parts.push(`<div class="mini">Showing first 160 of ${totalShown} items. Search to narrow down.</div>`);
    }
    return { totalShown, html: parts.join('') };
  }

  function updateSummaryListDom() {
    const todayIso = getLocalTodayIso();
    const listEl = document.getElementById('omCompactGroups');
    if (!listEl) return;
    const res = buildSummaryListHtml(todayIso);
    listEl.innerHTML = res.html;

    const counts = getCompactCounts(todayIso);
    const labelMap = {
      to_start: `To Start / Update (${counts.to_start})`,
      running: `Running (${counts.running})`,
      to_close: `To Close (${counts.to_close})`,
      all: `All (${counts.all})`
    };
    mount.querySelectorAll('[data-om-sum-filter]').forEach(btn => {
      const k = btn.dataset.omSumFilter;
      if (labelMap[k]) btn.textContent = labelMap[k];
      btn.classList.toggle('active', summaryFilter === k);
    });

    listEl.querySelectorAll('[data-om-toggle-task]').forEach(btn => {
      btn.addEventListener('click', () => handleToggleTask(btn.dataset.omToggleTask));
    });
    listEl.querySelectorAll('[data-om-open-task]').forEach(btn => {
      btn.addEventListener('click', () => {
        activeDetailTaskId = btn.dataset.omOpenTask;
        render();
      });
    });
  }

  function renderTaskDetailModal(todayIso) {
    if (!activeDetailTaskId) return '';
    const t = tasks.find(x => x.id === activeDetailTaskId);
    if (!t) { activeDetailTaskId = null; return ''; }
    const camp = campaigns.find(c => c.id === t.campaignId);
    const isDone = t.status === 'completed';
    const opStatus = getTaskOperationalStatus(t, todayIso);
    return `
      <div class="om-modal-backdrop" id="omTaskDetailBackdrop">
        <div class="om-modal-sheet" role="dialog" aria-modal="true" aria-label="Offer item details">
          <div class="section-title">
            <h3>${escapeHtml(t.productName || t.productCode || 'Offer Item')}</h3>
            <button type="button" class="action ghost compact-action" id="omCloseTaskDetailBtn">Close</button>
          </div>
          <div class="om-task-kv">
            <div><small>Code</small><span>${escapeHtml(t.productCode || '—')}</span></div>
            <div><small>Campaign</small><span>${escapeHtml(camp?.name || t.campaignName || '—')}</span></div>
            <div><small>MRP</small><span>${t.mrp ? `₹${escapeHtml(t.mrp)}` : '—'}</span></div>
            <div><small>Offer / SP</small><span>${t.retail ? `₹${escapeHtml(t.retail)}` : '—'}</span></div>
            <div><small>Offer Text</small><span>${escapeHtml(t.offer || '—')}</span></div>
            <div><small>Action</small><span>${t.action === 'expiry' ? 'To Close' : 'To Start / Update'} · ${escapeHtml(opStatus)}</span></div>
            <div><small>Due Date</small><span>${escapeHtml(t.dueDate ? formatDisplayDate(t.dueDate) : 'Not set')}</span></div>
            <div><small>Confirmed</small><span>${isDone && t.completedAt ? escapeHtml(formatDateTimeShort(t.completedAt)) : 'Pending'}</span></div>
          </div>
          <button type="button" class="action primary om-full-btn ${isDone ? 'is-done' : ''}" data-om-toggle-task="${escapeHtml(t.id)}">
            ${isDone ? '✓✓ Confirmed — Mark Pending' : '✓✓ Confirm Updated in R-SOFT'}
          </button>
        </div>
      </div>`;
  }

  function renderSummaryHtml(todayIso) {
    const counts = getCompactCounts(todayIso);
    const focusData = extractFocusItemsFromContext(safeContext());
    const focusTotal = focusData.core.length + focusData.noncore.length;
    const perm = getReminderPermissionStatus();
    const listBuilt = buildSummaryListHtml(todayIso);

    const filterButtons = [
      ['to_start', `To Start / Update (${counts.to_start})`],
      ['running', `Running (${counts.running})`],
      ['to_close', `To Close (${counts.to_close})`],
      ['all', `All (${counts.all})`]
    ];

    return `
      <section class="card om-compact-card">
        <div class="om-summary-bar">
          <input id="omSummarySearch" class="om-compact-search" type="search" value="${escapeHtml(summarySearch)}" placeholder="Search product, code, campaign…" autocomplete="off">
          <button type="button" class="action primary compact-action" id="omQuickImportBtn">+ Compare</button>
        </div>

        <div class="om-filter-pills" role="group" aria-label="Filter offer items">
          ${filterButtons.map(([key, label]) => `
            <button type="button" class="om-pill-btn ${summaryFilter === key ? 'active' : ''}" data-om-sum-filter="${key}">${escapeHtml(label)}</button>
          `).join('')}
        </div>

        ${focusTotal > 0 ? `
          <div class="om-focus-strip">
            <span>Imported FOCUS ready (${focusData.core.length} Core · ${focusData.noncore.length} Non-Core)</span>
            <button type="button" class="action ghost compact-action" id="omSyncFocusBtn">Sync FOCUS</button>
          </div>` : ''}

        <div class="om-daily-rem-bar">
          <button type="button" class="om-link-toggle" id="omToggleDailyRemBtn">
            ${dailyPref.enabled ? `Daily reminder: ${escapeHtml(dailyPref.time)}` : '+ Daily reminder (optional)'}
          </button>
          ${dailyPanelOpen ? `
            <div class="om-optional-box">
              <label class="om-inline-check">
                <input type="checkbox" id="omDailyEnabled" ${dailyPref.enabled ? 'checked' : ''}>
                <span>Enable daily closing summary notification</span>
              </label>
              <div class="om-btn-row" style="align-items:center">
                <input id="omDailyTime" type="time" value="${escapeHtml(dailyPref.time || DEFAULT_REMINDER_TIME)}" style="flex:0 0 130px;min-height:44px">
                <button type="button" class="action primary compact-action" id="omSaveDailyRemBtn">Save Reminder</button>
              </div>
              ${hasNativeReminders() && perm.needsRuntimePermission ? `<button type="button" class="action ghost compact-action" id="omReqNotifPermBtn">Enable Notifications</button>` : ''}
              ${!hasNativeReminders() ? `<div class="mini">OS notifications require the AUREM Android app.</div>` : ''}
              ${dailyStatusMsg ? `<div class="mini">${escapeHtml(dailyStatusMsg)}</div>` : ''}
            </div>` : ''}
        </div>

        <div id="omCompactGroups" class="om-groups-wrap">${listBuilt.html}</div>
      </section>
      ${renderTaskDetailModal(todayIso)}
    `;
  }

  function renderComparisonHtml() {
    const cmp = draft.comparison;
    if (!cmp) return '';
    const c = cmp.counts;
    const statusLabels = {
      all: `All (${cmp.total})`,
      need_update: `Need Update (${c.need_update})`,
      matched: `Matched (${c.matched})`,
      not_found: `Not Found (${c.not_found})`,
      needs_review: `Review (${c.needs_review})`
    };
    const visible = cmp.results.filter(r => draft.comparisonFilter === 'all' || r.status === draft.comparisonFilter);
    const snapText = cmp.snapshotAt ? formatDateTimeShort(cmp.snapshotAt) : 'Not recorded';

    return `
      <section class="card om-compact-card" id="omCompareSection">
        <div class="section-title">
          <h2>Compare Only Result</h2>
          <span class="tag">Not Saved</span>
        </div>
        <div class="mini">Baseline: REG-STAT snapshot (${escapeHtml(snapText)}) · verified R-SOFT LIVE used when cached.</div>
        <div class="om-filter-pills">
          ${Object.entries(statusLabels).map(([k, lbl]) => `
            <button type="button" class="om-pill-btn ${draft.comparisonFilter === k ? 'active' : ''}" data-om-cmp-filter="${k}">${escapeHtml(lbl)}</button>
          `).join('')}
        </div>
        <div class="om-compact-list">
          ${visible.slice(0, 120).map(r => `
            <div class="om-compact-row om-cmp-row cmp-${escapeHtml(r.status)}">
              <div class="om-row-main">
                <span class="om-row-name">${escapeHtml(r.item?.name || r.item?.code || 'Item')}</span>
                <span class="om-row-sub">
                  ${r.matchedCode || r.item?.code ? `${escapeHtml(r.matchedCode || r.item?.code)} · ` : ''}${escapeHtml(r.detail)}
                </span>
              </div>
              <span class="om-cmp-pill cmp-${escapeHtml(r.status)}">${escapeHtml(
                r.status === 'matched' ? 'Matched' :
                r.status === 'need_update' ? 'Update' :
                r.status === 'not_found' ? 'Missing' : 'Review'
              )}</span>
            </div>`).join('') || '<div class="om-empty">No items in this comparison filter.</div>'}
        </div>
      </section>`;
  }

  function renderImportHtml() {
    const isFocus = isFocusCampaignType(draft.campaignType);
    const sheetsHtml = draft.sheetAnalyses.length
      ? draft.sheetAnalyses.map(a => {
        const isCombined = draft.combinedSheetNames.includes(a.name);
        const checked = draft.selectedSheets.has(a.name);
        return `
          <label class="om-sheet-item ${isCombined ? 'is-combined' : ''}">
            <input type="checkbox" data-om-sheet-check="${escapeHtml(a.name)}" ${checked ? 'checked' : ''} ${!a.parsed.hasHeader ? 'disabled' : ''}>
            <div class="om-sheet-meta">
              <strong>${escapeHtml(a.name)} ${isCombined ? '<span class="om-badge task-pending">Combined</span>' : ''}</strong>
              <span>${a.parsed.hasHeader ? `${a.itemCount} item(s) · Row ${a.parsed.headerRowIndex + 1}` : 'No header'}</span>
            </div>
          </label>`;
      }).join('')
      : '';

    const dupHtml = draft.duplicateMatches.length
      ? `
        <div class="om-dup-panel" id="omDuplicatePanel">
          <strong>Existing Campaign Found</strong>
          ${draft.duplicateMatches.map(m => `
            <div class="om-dup-match">
              <div><strong>${escapeHtml(m.name)}</strong> (${m.itemCount} item(s))</div>
              <button type="button" class="action primary compact-action" data-om-update-existing="${escapeHtml(m.campaignId)}">Update Existing</button>
            </div>`).join('')}
          <div class="om-btn-row">
            <button type="button" class="action ghost" id="omCreateSeparateBtn">Create Separate</button>
            <button type="button" class="action ghost" id="omCancelDupBtn">Cancel</button>
          </div>
        </div>`
      : '';

    return `
      <section class="card om-compact-card">
        <div class="section-title"><h2>Import / Compare Offers</h2><span class="tag">.xlsx / .xls / .csv / Photo</span></div>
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
        ${draft.sourceFile ? `<div class="mini">Source: <strong>${escapeHtml(draft.sourceFile)}</strong> · ${draft.parsedItems.length} item(s)</div>` : ''}
        ${draft.pendingStatusNote ? `<div class="notice compact-pill">${escapeHtml(draft.pendingStatusNote)}</div>` : ''}
        ${draft.pendingSaveError ? `<div class="notice warn">${escapeHtml(draft.pendingSaveError)}</div>` : ''}
        ${draft.parseWarnings.length ? `<div class="mini">${draft.parseWarnings.map(escapeHtml).join(' • ')}</div>` : ''}
        ${draft.combinedWarnings.map(w => `<div class="notice warn">${escapeHtml(w.message)}</div>`).join('')}
        ${sheetsHtml ? `<div class="om-sheet-list">${sheetsHtml}</div>` : ''}
        ${draft.parsedItems.length ? `
          <div class="om-btn-row">
            <button type="button" class="action primary" id="omCompareOnlyBtn">Compare Only</button>
            <button type="button" class="action ghost" id="omResetImportBtn">Clear</button>
          </div>` : ''}
      </section>

      ${renderComparisonHtml()}

      ${draft.parsedItems.length ? `
        <section class="card om-compact-card">
          <div class="section-title"><h2>Optional: Save Offer</h2><span class="tag">Optional</span></div>
          <label class="field">Campaign Name
            <input id="omCampaignName" type="text" value="${escapeHtml(draft.campaignName)}" placeholder="Offer name" autocomplete="off">
          </label>
          <label class="field">Type
            <select id="omCampaignType">
              ${CAMPAIGN_TYPES.map(t => `<option value="${escapeHtml(t.id)}" ${draft.campaignType === t.id ? 'selected' : ''}>${escapeHtml(t.label)}</option>`).join('')}
            </select>
          </label>

          <div class="om-opt-toggles">
            <button type="button" class="om-opt-chip ${draft.datesOpen ? 'active' : ''}" id="omToggleDatesBtn">+ Dates</button>
            <button type="button" class="om-opt-chip ${draft.reminderOpen || draft.reminderEnabled ? 'active' : ''}" id="omToggleReminderBtn">+ Reminder</button>
          </div>

          ${draft.datesOpen ? `
            <div class="om-optional-box">
              ${isFocus ? `
                <div class="om-btn-row" style="align-items:flex-end">
                  <input id="omFocusMonth" type="month" value="${escapeHtml(draft.focusMonth)}" style="flex:1 1 140px;min-height:44px">
                  <button type="button" class="action ghost compact-action" id="omProposeFocusDatesBtn">Use Month</button>
                </div>` : ''}
              <div class="input-grid">
                <label class="field">Start Date
                  <input id="omStartDate" type="date" value="${escapeHtml(draft.startDate)}">
                </label>
                <label class="field">End Date
                  <input id="omEndDate" type="date" value="${escapeHtml(draft.endDate)}">
                </label>
              </div>
              <div class="mini">Dates are optional and never auto-invented or auto-connected to reminders.</div>
            </div>` : ''}

          ${draft.reminderOpen ? `
            <div class="om-optional-box">
              <label class="om-inline-check">
                <input type="checkbox" id="omReminderEnabled" ${draft.reminderEnabled ? 'checked' : ''}>
                <span>Schedule optional notification reminder</span>
              </label>
              <div class="input-grid">
                <label class="field">Date
                  <input id="omReminderDate" type="date" value="${escapeHtml(draft.reminderDate || draft.endDate || '')}">
                </label>
                <label class="field">Time (suggested 21:00)
                  <input id="omReminderTime" type="time" value="${escapeHtml(draft.reminderTime || DEFAULT_REMINDER_TIME)}">
                </label>
              </div>
            </div>` : ''}

          ${dupHtml}
          <button type="button" class="action primary om-full-btn" id="omSaveCampaignBtn">Save Offer</button>
        </section>` : ''}
    `;
  }

  function renderCampaignDetailHtml(camp, todayIso) {
    const validity = camp.startDate && camp.endDate ? getCampaignValidityStatus(camp, todayIso) : 'upcoming';
    const campTasks = tasks.filter(t => t.campaignId === camp.id);
    const taskByKey = new Map(campTasks.map(t => [`${t.itemKey}::${t.action}`, t]));

    return `
      <section class="card om-compact-card" id="omCampaignDetail">
        <div class="section-title">
          <h2>${escapeHtml(camp.name)}</h2>
          <button type="button" class="action ghost compact-action" id="omBackToHistoryBtn">← Back</button>
        </div>
        <div class="om-meta-line">
          <span>${escapeHtml(getCampaignTypeLabel(camp.type))}</span>
          <span>${camp.startDate ? escapeHtml(formatDisplayDate(camp.startDate)) : 'No start'} → ${camp.endDate ? escapeHtml(formatDisplayDate(camp.endDate)) : 'No end'}</span>
          ${camp.reminderEnabled && camp.reminderDate ? `<span>Reminder: ${escapeHtml(formatReminderLabel(camp.reminderDate, camp.reminderTime || DEFAULT_REMINDER_TIME))}</span>` : ''}
        </div>
        <div class="om-compact-list">
          ${(camp.items || []).map(it => {
            const st = taskByKey.get(`${it.itemKey}::start`);
            const ex = taskByKey.get(`${it.itemKey}::expiry`);
            const primary = ex && ex.dueDate && ex.dueDate <= todayIso && ex.status !== 'completed' ? ex : (st || ex);
            const isDone = primary?.status === 'completed';
            return `
              <div class="om-compact-row ${isDone ? 'is-done' : ''}">
                <div class="om-row-main">
                  <span class="om-row-name">${escapeHtml(it.name || it.code)}</span>
                  <span class="om-row-sub">${[it.code, it.retail ? `₹${it.retail}` : '', it.offer].filter(Boolean).map(escapeHtml).join(' · ')}</span>
                </div>
                ${primary ? `<button type="button" class="om-tick-btn ${isDone ? 'is-done' : ''}" data-om-toggle-task="${escapeHtml(primary.id)}" aria-label="Toggle confirmation">${DOUBLE_TICK_SVG}</button>` : ''}
              </div>`;
          }).join('')}
        </div>
        <button type="button" class="action ghost danger-text" data-om-delete-campaign="${escapeHtml(camp.id)}">Delete Campaign</button>
      </section>`;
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
        return `
          <button type="button" class="om-compact-row om-row-btn" data-om-open-campaign="${escapeHtml(c.id)}">
            <div class="om-row-main">
              <span class="om-row-name">${escapeHtml(c.name)}</span>
              <span class="om-row-sub">${escapeHtml(getCampaignTypeLabel(c.type))} · ${Number(c.itemCount || c.items?.length || 0)} item(s) · ${doneCount}/${cTasks.length} done</span>
            </div>
            <span class="om-badge validity-${escapeHtml(c.validityStatus)}">${c.startDate && c.endDate ? getValidityBadgeLabel(c.validityStatus) : 'Saved'}</span>
          </button>`;
      }).join('')
      : `<div class="om-empty">${campaigns.length ? 'No campaigns match these filters.' : 'No saved campaigns yet.'}</div>`;

    return `
      <section class="card om-compact-card">
        <div class="section-title"><h2>History</h2><span class="tag">${filtered.length}/${campaigns.length}</span></div>
        <div class="om-filter-grid">
          <input id="omHistorySearch" type="search" value="${escapeHtml(historySearch)}" placeholder="Search campaign…" autocomplete="off">
          <select id="omHistoryType">
            <option value="all" ${historyTypeFilter === 'all' ? 'selected' : ''}>All Types</option>
            ${CAMPAIGN_TYPES.map(t => `<option value="${escapeHtml(t.id)}" ${historyTypeFilter === t.id ? 'selected' : ''}>${escapeHtml(t.label)}</option>`).join('')}
          </select>
          <select id="omHistoryStatus">
            <option value="all" ${historyStatusFilter === 'all' ? 'selected' : ''}>All</option>
            <option value="active" ${historyStatusFilter === 'active' ? 'selected' : ''}>Active</option>
            <option value="upcoming" ${historyStatusFilter === 'upcoming' ? 'selected' : ''}>Upcoming</option>
            <option value="expired" ${historyStatusFilter === 'expired' ? 'selected' : ''}>Expired</option>
          </select>
        </div>
        <div class="om-compact-list">${listHtml}</div>
      </section>`;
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
      updateSummaryListDom();
    });

    mount.querySelectorAll('[data-om-sum-filter]').forEach(btn => {
      btn.addEventListener('click', () => {
        summaryFilter = btn.dataset.omSumFilter;
        updateSummaryListDom();
      });
    });

    document.getElementById('omSyncFocusBtn')?.addEventListener('click', handleSyncFocusFromContext);
    document.getElementById('omToggleDailyRemBtn')?.addEventListener('click', () => {
      dailyPanelOpen = !dailyPanelOpen;
      render();
    });
    document.getElementById('omSaveDailyRemBtn')?.addEventListener('click', handleSaveDailyReminder);
    document.getElementById('omReqNotifPermBtn')?.addEventListener('click', () => {
      requestReminderPermission();
      notify('Notification permission dialog requested.');
    });

    mount.querySelectorAll('[data-om-toggle-task]').forEach(btn => {
      btn.addEventListener('click', () => handleToggleTask(btn.dataset.omToggleTask));
    });
    mount.querySelectorAll('[data-om-open-task]').forEach(btn => {
      btn.addEventListener('click', () => {
        activeDetailTaskId = btn.dataset.omOpenTask;
        render();
      });
    });
    document.getElementById('omCloseTaskDetailBtn')?.addEventListener('click', () => {
      activeDetailTaskId = null;
      render();
    });
    document.getElementById('omTaskDetailBackdrop')?.addEventListener('click', e => {
      if (e.target.id === 'omTaskDetailBackdrop') {
        activeDetailTaskId = null;
        render();
      }
    });

    document.getElementById('omOfferFile')?.addEventListener('change', e => {
      const f = e.target.files?.[0];
      if (f) handleFileSelected(f);
    });
    document.getElementById('omOfferCamera')?.addEventListener('change', e => {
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

    document.getElementById('omCompareOnlyBtn')?.addEventListener('click', runComparison);
    mount.querySelectorAll('[data-om-cmp-filter]').forEach(btn => {
      btn.addEventListener('click', () => {
        draft.comparisonFilter = btn.dataset.omCmpFilter;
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
    document.getElementById('omToggleDatesBtn')?.addEventListener('click', () => {
      draft.datesOpen = !draft.datesOpen;
      render();
    });
    document.getElementById('omToggleReminderBtn')?.addEventListener('click', () => {
      draft.reminderOpen = !draft.reminderOpen;
      render();
    });
    document.getElementById('omFocusMonth')?.addEventListener('change', e => { draft.focusMonth = e.target.value; });
    document.getElementById('omProposeFocusDatesBtn')?.addEventListener('click', applyFocusMonthProposal);
    document.getElementById('omStartDate')?.addEventListener('change', e => { draft.startDate = e.target.value; draft.duplicateMatches = []; });
    document.getElementById('omEndDate')?.addEventListener('change', e => { draft.endDate = e.target.value; draft.duplicateMatches = []; });
    document.getElementById('omReminderEnabled')?.addEventListener('change', e => { draft.reminderEnabled = !!e.target.checked; });
    document.getElementById('omReminderDate')?.addEventListener('change', e => { draft.reminderDate = e.target.value; });
    document.getElementById('omReminderTime')?.addEventListener('change', e => { draft.reminderTime = e.target.value || DEFAULT_REMINDER_TIME; });

    document.getElementById('omSaveCampaignBtn')?.addEventListener('click', () => commitCampaignSave({ mode: 'new' }));
    document.getElementById('omResetImportBtn')?.addEventListener('click', () => {
      draft = createEmptyDraft();
      render();
    });
    mount.querySelectorAll('[data-om-update-existing]').forEach(btn => {
      btn.addEventListener('click', () => commitCampaignSave({ mode: 'update', targetCampaignId: btn.dataset.omUpdateExisting }));
    });
    document.getElementById('omCreateSeparateBtn')?.addEventListener('click', () => commitCampaignSave({ mode: 'new', targetCampaignId: '__force_new__' }));
    document.getElementById('omCancelDupBtn')?.addEventListener('click', () => { draft.duplicateMatches = []; render(); });

    document.getElementById('omHistorySearch')?.addEventListener('input', e => {
      historySearch = e.target.value;
      const caret = e.target.selectionStart;
      render();
      const el = document.getElementById('omHistorySearch');
      if (el) { el.focus(); try { el.setSelectionRange(caret, caret); } catch {} }
    });
    document.getElementById('omHistoryType')?.addEventListener('change', e => { historyTypeFilter = e.target.value; render(); });
    document.getElementById('omHistoryStatus')?.addEventListener('change', e => { historyStatusFilter = e.target.value; render(); });
    mount.querySelectorAll('[data-om-open-campaign]').forEach(btn => {
      btn.addEventListener('click', () => { activeDetailCampaignId = btn.dataset.omOpenCampaign; render(); });
    });
    document.getElementById('omBackToHistoryBtn')?.addEventListener('click', () => { activeDetailCampaignId = null; render(); });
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
            <h1>Offer Manager</h1>
          </div>
          <span class="om-today-pill">${escapeHtml(formatDisplayDate(todayIso))}</span>
        </section>
        <div id="omGlobalNotice" class="notice hidden" role="status"></div>
        <nav class="om-subtabs" aria-label="Offer Manager sections">
          <button type="button" id="omTabSummary" class="om-subtab-btn ${activeSubTab === 'summary' ? 'active' : ''}" data-om-subtab="summary">Summary</button>
          <button type="button" id="omTabImport" class="om-subtab-btn ${activeSubTab === 'import' ? 'active' : ''}" data-om-subtab="import">Import / Compare</button>
          <button type="button" id="omTabHistory" class="om-subtab-btn ${activeSubTab === 'history' ? 'active' : ''}" data-om-subtab="history">History</button>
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
